// One app: a standalone bill (dinner, no trip around it), and the pay page its settle-up text links to.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";

process.env.DB_PATH = ":memory:";
process.env.CODE_REQUESTS_PER_IP_HOUR = "100000";
process.env.CODE_CHECKS_PER_IP_10MIN = "100000";
process.env.CODE_RESEND_SECONDS = "0";
process.env.CODES_PER_CONTACT_HOUR = "100000";
const { createApp } = await import("../src/app.ts");
const { devOutbox } = await import("../src/notify.ts");

let server: Server;
let base = "";
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  process.env.PUBLIC_URL = base;
});
after(() => server.close());

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}
async function signUp(name: string, email: string, phone: string) {
  const r1 = await call("POST", "/auth/request-code", { contact: phone });
  const r2 = await call("POST", "/auth/verify", { contact: phone, code: r1.json.devCode, name, email, phone });
  assert.equal(r2.status, 200, JSON.stringify(r2.json));
  return r2.json as { token: string; user: { id: string } };
}
const lastTo = (to: string) => [...devOutbox].reverse().find((m) => m.to.includes(to))!;

let amy: { token: string; user: { id: string } };
let bill: any;
let joeId = "";
let sarahId = "";

test("a standalone bill: start it with friends, and it lists beside trips", async () => {
  amy = await signUp("Amy", "amy@example.com", "4155550101");
  await call("PATCH", "/me", { venmoUsername: "amy-r", payPrefs: { levels: { venmo: "preferred", cash: "ok" }, order: ["venmo", "cash"] } }, amy.token);
  const r = await call(
    "POST",
    "/bills",
    { title: "Dinner at Rosie's", invite: [{ name: "Joe", phone: "4155550142" }, { name: "Sarah", email: "sarah@example.com" }] },
    amy.token,
  );
  assert.equal(r.status, 201, JSON.stringify(r.json));
  bill = r.json;
  assert.equal(bill.tripKind, "bill");
  // Everyone invited is on the bill.
  assert.equal(bill.members.length, 3);
  joeId = bill.members.find((m: any) => m.name === "Joe").id;
  sarahId = bill.members.find((m: any) => m.name === "Sarah").id;
  assert.match(lastTo("4155550142").body, /invited you to split the bill "Dinner at Rosie's" on SplitBill/);

  await call("POST", "/trips", { title: "Big Sur" }, amy.token);
  const list = (await call("GET", "/trips", undefined, amy.token)).json;
  assert.deepEqual(list.map((t: any) => [t.kind, t.title]).sort(), [["bill", "Dinner at Rosie's"], ["trip", "Big Sur"]]);
  assert.equal(list.find((t: any) => t.kind === "bill").billId, bill.id);
});

test("a standalone bill holds just one bill, and renaming it renames it everywhere", async () => {
  assert.equal((await call("POST", `/trips/${bill.tripId}/bills`, { title: "Dessert" }, amy.token)).status, 400);
  await call("PATCH", `/bills/${bill.id}`, { title: "Rosie's Grill" }, amy.token);
  const list = (await call("GET", "/trips", undefined, amy.token)).json;
  assert.equal(list.find((t: any) => t.kind === "bill").title, "Rosie's Grill");
  // With friends on it, it can't be deleted out from under them.
  assert.equal((await call("DELETE", `/bills/${bill.id}`, undefined, amy.token)).status, 409);
});

let joeLink = "";
test("settling texts each person a link to their own pay page", async () => {
  let b = (
    await call(
      "POST",
      `/bills/${bill.id}/receipts/manual`,
      { merchant: "Rosie's Grill", taxCents: 0, items: [{ description: "Pasta", priceCents: 3000, quantity: 1 }, { description: "Pizza", priceCents: 3000, quantity: 1 }] },
      amy.token,
    )
  ).json;
  await call("PUT", `/items/${b.items[0].id}/assignees`, { sharedByAll: false, assignees: [{ userId: joeId, shares: 1 }] }, amy.token);
  await call("PUT", `/items/${b.items[1].id}/assignees`, { sharedByAll: false, assignees: [{ userId: sarahId, shares: 1 }] }, amy.token);
  await call("PUT", `/bills/${bill.id}/payers`, { payers: [{ userId: amy.user.id, amountCents: 6000 }] }, amy.token);
  const s = await call("POST", `/trips/${bill.tripId}/settle`, undefined, amy.token);
  assert.equal(s.status, 200, JSON.stringify(s.json));

  const text = lastTo("4155550142").body;
  assert.match(text, /"Rosie's Grill" is settled: \$60\.00 in all/);
  assert.match(text, /You owe Amy \$30\.00/);
  joeLink = text.match(/Pay or see the details: (\S+)/)![1];
  assert.ok(joeLink.startsWith(`${base}/p/`));
});

test("the pay page shows only that person's share, with pay buttons and nothing private", async () => {
  const res = await fetch(joeLink);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  const html = await res.text();
  assert.match(html, /You owe Amy \$30\.00/);
  assert.match(html, /Pay \$30\.00 with Venmo/);
  assert.match(html, /recipients=amy-r&amp;amount=30\.00/);
  // Sarah's debt and everyone's contact details stay off Joe's page.
  assert.doesNotMatch(html, /Sarah/);
  for (const secret of ["4155550142", "4155550101", "amy@example.com", "sarah@example.com"]) assert.ok(!html.includes(secret), secret);
});

test("the holder can mark their own payment as made, and nothing else", async () => {
  const path = new URL(joeLink).pathname;
  // The page's form posts to this link's own address (a bare "paid" would go to /p/paid).
  const action = (await (await fetch(joeLink)).text()).match(/<form method="post" action="([^"]+)"/)![1];
  assert.equal(action, `${path}/paid`);
  // Trying to mark someone else's payment does nothing.
  let r = await fetch(`${base}${path}/paid`, { method: "POST", body: new URLSearchParams({ to: sarahId, method: "venmo" }), redirect: "manual" });
  assert.equal(r.status, 303);
  let trip = (await call("GET", `/trips/${bill.tripId}`, undefined, amy.token)).json;
  assert.ok(trip.transfers.every((x: any) => !x.paid));

  r = await fetch(`${base}${path}/paid`, { method: "POST", body: new URLSearchParams({ to: amy.user.id, method: "venmo" }), redirect: "manual" });
  assert.equal(r.status, 303);
  trip = (await call("GET", `/trips/${bill.tripId}`, undefined, amy.token)).json;
  const joes = trip.transfers.find((x: any) => x.from === joeId);
  assert.equal(joes.paid.method, "venmo");
  assert.ok(!trip.transfers.find((x: any) => x.from === sarahId).paid);
  // Amy hears about it.
  assert.match(lastTo("4155550101").body, /Joe/);
  const html = await (await fetch(`${joeLink}?done=1`)).text();
  assert.match(html, /You paid Amy \$30\.00 by Venmo/);
});

test("links stop working when the bill is reopened, and made-up links get nothing", async () => {
  assert.equal((await fetch(`${base}/p/${"x".repeat(43)}`)).status, 404);
  assert.equal((await fetch(`${base}/p/short`)).status, 404);
  await call("POST", `/trips/${bill.tripId}/reopen`, undefined, amy.token);
  const res = await fetch(joeLink);
  assert.equal(res.status, 404);
  assert.match(await res.text(), /This link has expired/);
});

test("people invited later, from the bill screen, land on the bill", async () => {
  const b = (await call("POST", "/bills", { title: "Receipt" }, amy.token)).json;
  assert.equal(b.members.length, 1);
  const r = await call("POST", `/trips/${b.tripId}/members`, { contacts: [{ name: "Pat", email: "pat@example.com" }] }, amy.token);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const after = (await call("GET", `/bills/${b.id}`, undefined, amy.token)).json;
  assert.deepEqual(after.members.map((m: any) => m.name).sort(), ["Amy", "Pat"]);
  assert.match(lastTo("pat@example.com").body, /the bill "Receipt"/);
});
