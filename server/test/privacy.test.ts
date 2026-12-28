import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

// A real database file, so we can inspect exactly what lands on disk.
const dir = mkdtempSync(path.join(tmpdir(), "vs-privacy-"));
process.env.DB_PATH = path.join(dir, "test.db");
process.env.CODE_REQUESTS_PER_IP_HOUR = "100000";
process.env.CODE_CHECKS_PER_IP_10MIN = "100000";
process.env.CODE_RESEND_SECONDS = "0";
process.env.CODES_PER_CONTACT_HOUR = "100000";
process.env.PII_ENCRYPTION_KEY = randomBytes(32).toString("base64");
process.env.PII_INDEX_KEY = randomBytes(32).toString("base64");
const { createApp } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const pii = await import("../src/pii.ts");

let server: Server;
let base = "";
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: string, p: string, body?: unknown, token?: string) {
  const res = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}
async function signIn(contact: string, extra?: object) {
  const { json } = await call("POST", "/auth/request-code", { contact });
  return (await call("POST", "/auth/verify", { contact, code: json.devCode, ...extra })).json as { token: string; user: { id: string } };
}

// Distinctive values so a search of the raw bytes can't match by accident.
const SECRETS = {
  name: "Zebulon Quarterfield",
  email: "zebulon.q@privacy-test.example",
  phone: "+14155559876",
  venmo: "zeb-venmo-handle",
  paypal: "ZebPaypalHandle",
  inviteName: "Xanthe Invitee",
  invitePhone: "+14155558765",
};

test("names, emails, phones and payment usernames never reach the disk in readable form", async () => {
  const me = await signIn(SECRETS.email, { name: SECRETS.name, email: SECRETS.email, phone: "(415) 555-9876" });
  assert.ok(me.token);
  await call("PATCH", "/me", { venmoUsername: SECRETS.venmo, paypalUsername: SECRETS.paypal }, me.token);
  // An invitee who hasn't signed up yet is stored too.
  const trip = await call("POST", "/trips", { title: "Privacy trip", invite: [{ name: SECRETS.inviteName, phone: "415-555-8765" }] }, me.token);
  assert.equal(trip.status, 201);

  // The app still shows everything to the people who should see it.
  const view = trip.json;
  const self = view.members.find((m: { id: string }) => m.id === me.user.id);
  assert.equal(self.name, SECRETS.name);
  assert.equal(self.email, SECRETS.email);
  assert.equal(self.venmoUsername, SECRETS.venmo);
  assert.ok(view.members.some((m: { name: string; phone: string }) => m.name === SECRETS.inviteName && m.phone === SECRETS.invitePhone));

  // Settle a trip too: the saved settlement must not carry names.
  const t2 = (await call("POST", "/trips", { title: "Settled trip" }, me.token)).json;
  await call("POST", `/trips/${t2.id}/expenses`, { title: "Taxi", amountCents: 1000, paidBy: me.user.id }, me.token);
  const settled = await call("POST", `/trips/${t2.id}/settle`, undefined, me.token);
  assert.equal(settled.json.status, "settled");
  assert.equal(settled.json.people[0].name, SECRETS.name);

  // Force everything into the main file, then read every byte the database has on disk.
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const files = readdirSync(dir).map((f) => readFileSync(path.join(dir, f)));
  const raw = Buffer.concat(files).toString("latin1");
  for (const [what, value] of Object.entries(SECRETS)) {
    assert.ok(!raw.includes(value), `${what} found in plain text on disk`);
  }
  // Nor the sign-in token.
  assert.ok(!raw.includes(me.token), "session token stored in plain text");

  // What a database copy looks like: ciphertext and hashes only.
  const row = new DatabaseSync(process.env.DB_PATH!).prepare("SELECT * FROM users WHERE id = ?").get(me.user.id) as Record<string, string>;
  assert.match(row.name_enc, /^enc:v1:/);
  assert.match(row.email_enc, /^enc:v1:/);
  assert.notEqual(row.email_hash, SECRETS.email);
});

test("the same value encrypts differently each time, and can't be read with the wrong key", () => {
  const a = pii.encrypt("same@example.com", "email");
  const b = pii.encrypt("same@example.com", "email");
  assert.notEqual(a, b); // random IV: equal emails don't look equal in the database
  assert.equal(pii.decrypt(a, "email"), "same@example.com");
  // Bound to its column: an email ciphertext can't be passed off as a name.
  assert.throws(() => pii.decrypt(a, "name"));
  // Tampering is detected.
  const tampered = a.slice(0, -4) + (a.endsWith("AAAA") ? "BBBB" : "AAAA");
  assert.throws(() => pii.decrypt(tampered, "email"));
  // Lookups use a keyed hash: stable for the same input, different for different input.
  assert.equal(pii.blindIndex("+14155550100"), pii.blindIndex("+14155550100"));
  assert.notEqual(pii.blindIndex("+14155550100"), pii.blindIndex("+14155550101"));
  // Files (receipt photos) round-trip and are unreadable on disk.
  const photo = Buffer.from("JPEG...card ending 4242...");
  const enc = pii.encryptBytes(photo);
  assert.ok(!enc.toString("latin1").includes("4242"));
  assert.deepEqual(pii.decryptBytes(enc), photo);
});

test("sign-in, invites and sign-up merging still work with encrypted lookups", async () => {
  // The invited phone signs up and lands in the trip.
  const invitee = await signIn("4155558765", { name: SECRETS.inviteName, email: "xanthe@privacy-test.example", phone: "4155558765" });
  const trips = (await call("GET", "/trips", undefined, invitee.token)).json;
  assert.equal(trips.length, 1);
  // Signing in again by email finds the same account.
  const again = await signIn("xanthe@privacy-test.example");
  assert.equal(again.user.id, invitee.user.id);
  // Wrong code is refused.
  await call("POST", "/auth/request-code", { contact: "xanthe@privacy-test.example" });
  assert.equal((await call("POST", "/auth/verify", { contact: "xanthe@privacy-test.example", code: "000000" })).status, 400);
});
