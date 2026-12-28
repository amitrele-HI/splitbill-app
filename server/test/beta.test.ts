// Beta launch settings: production mode with email only (no Twilio yet), and the limits on
// sign-in codes. Runs as production, with a stand-in for SendGrid so no real email is sent.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { randomBytes } from "node:crypto";

process.env.NODE_ENV = "production";
process.env.DB_PATH = ":memory:";
process.env.UPLOAD_DIR = "uploads-beta-test";
process.env.PII_ENCRYPTION_KEY = randomBytes(32).toString("base64");
process.env.PII_INDEX_KEY = randomBytes(32).toString("base64");
process.env.SENDGRID_API_KEY = "test-placeholder";
process.env.EMAIL_FROM = "beta@example.com";
process.env.TRUST_PROXY = "0";
delete process.env.TWILIO_ACCOUNT_SID;

// Capture outgoing emails instead of calling SendGrid.
const sent: { to: string; subject: string; body: string }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("https://api.sendgrid.com/")) {
    const m = JSON.parse(String(init?.body));
    sent.push({ to: m.personalizations[0].to[0].email, subject: m.subject, body: m.content[0].value });
    return new Response(null, { status: 202 });
  }
  if (url.startsWith("https://api.twilio.com/")) throw new Error("no texts in email-only mode");
  return realFetch(input, init);
}) as typeof fetch;

const { createApp } = await import("../src/app.ts");
let server: Server;
let base = "";
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
after(() => server.close());

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await realFetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}
const codeFor = (email: string) => {
  const m = [...sent].reverse().find((x) => x.to === email && x.subject.includes("code"));
  return m?.body.match(/\d{6}/)?.[0] ?? "";
};

test("email-only mode: sign in by email, invites need an email, everything arrives by email", async () => {
  // Texts aren't available: a phone sign-in is turned away with a clear message.
  const byPhone = await call("POST", "/auth/request-code", { contact: "4155552001" });
  assert.equal(byPhone.status, 400);
  assert.match(byPhone.json.error, /Use your email/);

  // By email it works, and production never hands the code back to the app.
  const r = await call("POST", "/auth/request-code", { contact: "ana.beta@example.com" });
  assert.deepEqual(r.json, { sent: true });
  const ana = (
    await call("POST", "/auth/verify", {
      contact: "ana.beta@example.com",
      code: codeFor("ana.beta@example.com"),
      name: "Ana",
      email: "ana.beta@example.com",
      phone: "4155552001",
    })
  ).json;
  assert.ok(ana.token);

  // A phone-only invite can't be delivered, so it's refused before anything is created.
  const phoneOnly = await call("POST", "/households", { title: "Flat", invite: [{ name: "Ben", phone: "4155552002" }] }, ana.token);
  assert.equal(phoneOnly.status, 400);
  assert.match(phoneOnly.json.error, /Add an email address for Ben/);
  assert.equal((await call("GET", "/households", undefined, ana.token)).json.length, 0);

  // With an email it goes through, and the invite says to sign up with that email.
  const home = await call("POST", "/households", { title: "Flat", invite: [{ name: "Ben", phone: "4155552002", email: "ben.beta@example.com" }] }, ana.token);
  assert.equal(home.status, 201);
  const invite = sent.find((m) => m.to === "ben.beta@example.com" && m.subject.includes("invited"));
  assert.ok(invite?.body.includes("sign up with this email"));

  // Someone already registered can be invited by phone alone: their email is on file.
  const trip = await call("POST", "/trips", { title: "Hike", invite: [{ phone: "4155552001" }] }, ana.token);
  assert.equal(trip.status, 201);
});

test("sign-in codes are limited per phone/email and per visitor", async () => {
  const ask = (contact: string) => call("POST", "/auth/request-code", { contact });
  assert.equal((await ask("limit@example.com")).status, 200);
  // A second code for the same email within 30 seconds is refused.
  const again = await ask("limit@example.com");
  assert.equal(again.status, 429);
  assert.match(again.json.error, /Too many codes/);
  // The answer is identical for an email nobody has used, so it reveals nothing.
  assert.equal((await ask("nobody@example.com")).status, 200);
  assert.equal((await ask("nobody@example.com")).status, 429);

  // One address can't fan out across many emails: 30 an hour by default (a few were used above).
  let refused = 0;
  for (let i = 0; i < 40; i++) if ((await ask(`spray${i}@example.com`)).status === 429) refused++;
  assert.ok(refused >= 10, `expected the address limit to refuse some, refused ${refused}`);
});
