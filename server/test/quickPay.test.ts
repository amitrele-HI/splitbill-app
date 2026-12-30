// Quick pay: the app picks how one friend pays another. The ranking is plain code in the app,
// tested here with the server tests, plus the profile and "paid by" parts of the API.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { noOptionReason, onePreferred, otherWays, preferredWay, quickPayOptions, type PayPerson, type PayPrefs } from "../../app/src/quickPay.ts";
import { payLinks, requestLinks } from "../../app/src/payLinks.ts";

const person = (name: string, prefs: PayPrefs | null, extra: Partial<PayPerson> = {}): PayPerson => ({
  name,
  email: `${name.toLowerCase()}@example.com`,
  phone: "+14155550100",
  venmoUsername: `${name.toLowerCase()}-v`,
  paypalUsername: `${name}P`,
  payPrefs: prefs,
  ...extra,
});
const prefs = (levels: PayPrefs["levels"], order: PayPrefs["order"] = [], more: Partial<PayPrefs> = {}): PayPrefs => ({ levels, order, ...more });
const methods = (payer: PayPerson, payee: PayPerson, os = "ios") => quickPayOptions(payer, payee, os).map((o) => `${o.tier}:${o.method}`);

test("1st: a method you both prefer", () => {
  const amy = person("Amy", prefs({ venmo: "ok", paypal: "preferred", apple: "preferred" }, ["paypal", "apple"]));
  const joe = person("Joe", prefs({ venmo: "ok", paypal: "ok", apple: "preferred" }));
  const [first] = quickPayOptions(amy, joe, "ios");
  assert.deepEqual(first, { method: "apple", tier: 1, reason: "You both prefer Apple Cash" });
});

test("2nd: the payer's favorites, cycling through what the payee accepts", () => {
  // Amy prefers PayPal, then Cash App. Joe prefers Apple Cash but takes PayPal and Venmo, not Cash App.
  const amy = person("Amy", prefs({ paypal: "preferred", cashapp: "preferred", venmo: "ok", apple: "ok" }, ["paypal", "cashapp"]));
  const joe = person("Joe", prefs({ apple: "preferred", paypal: "ok", venmo: "ok", cashapp: "no" }, ["apple"]));
  assert.deepEqual(methods(amy, joe).slice(0, 1), ["2:paypal"]);
  assert.equal(quickPayOptions(amy, joe, "ios")[0].reason, "Your favorite, and Joe takes it");
  assert.ok(!methods(amy, joe).some((m) => m.endsWith(":cashapp")), "Joe said Don't use");
});

test("3rd: anything you both accept, payee's favorites first, until something works", () => {
  const amy = person("Amy", prefs({ venmo: "ok", paypal: "ok", apple: "ok", cash: "ok" }));
  const joe = person("Joe", prefs({ apple: "preferred", venmo: "ok", paypal: "ok", cash: "ok" }, ["apple", "paypal", "venmo"]));
  assert.deepEqual(methods(amy, joe), ["3:apple", "3:paypal", "3:venmo", "3:cash"]);
  assert.equal(quickPayOptions(amy, joe, "ios")[0].reason, "Joe's favorite, and you take it");
  assert.equal(quickPayOptions(amy, joe, "ios")[1].reason, "You both take PayPal");
});

test("the full order: both prefer, then payer's favorites, then both accept", () => {
  const amy = person("Amy", prefs({ venmo: "preferred", paypal: "preferred", apple: "ok", cash: "ok" }, ["paypal", "venmo"]));
  const joe = person("Joe", prefs({ venmo: "preferred", paypal: "ok", apple: "preferred", cash: "ok" }, ["apple", "venmo"]));
  assert.deepEqual(methods(amy, joe), ["1:venmo", "2:paypal", "3:apple", "3:cash"]);
});

test("Don't use from either side is never offered", () => {
  const amy = person("Amy", prefs({ venmo: "no", paypal: "ok", cash: "ok" }));
  const joe = person("Joe", prefs({ venmo: "preferred", paypal: "no", cash: "ok" }));
  assert.deepEqual(methods(amy, joe), ["3:cash"]);
  const noCash = person("Joe", prefs({ venmo: "preferred", paypal: "no", cash: "no" }));
  assert.deepEqual(methods(amy, noCash), []);
  assert.equal(noOptionReason(amy, noCash, "ios"), "Joe takes Venmo, and you've marked it Don't use.");
});

test("skips what can't work: no username, Apple Cash off iPhone", () => {
  const amy = person("Amy", prefs({ cashapp: "preferred", apple: "preferred" }));
  const joe = person("Joe", prefs({ cashapp: "preferred", apple: "preferred", cash: "no" }, [], { cashtag: null }), { venmoUsername: null, paypalUsername: null });
  assert.deepEqual(methods(amy, joe, "ios"), ["1:apple"], "no $cashtag, so no Cash App");
  assert.deepEqual(methods(amy, joe, "android"), [], "Apple Cash is iPhone only");
});

test("people who haven't set anything: pay any way, get paid the ways they gave a username for, plus cash", () => {
  const amy = person("Amy", null);
  const joe = person("Joe", null, { paypalUsername: null });
  assert.deepEqual(methods(amy, joe), ["3:venmo", "3:cash"]);
  const nothing = person("Joe", null, { venmoUsername: null, paypalUsername: null });
  assert.deepEqual(methods(amy, nothing), ["3:cash"]);
});

test("links for the new ways: Cash App opens with the amount, cash is done by hand", () => {
  const joe = person("Joe", prefs({}, [], { cashtag: "joek" }));
  assert.equal(payLinks("cashapp", { payee: joe, amountCents: 4210, note: "Tahoe" }).web, "https://cash.app/$joek/42.10");
  assert.match(payLinks("cash", { payee: joe, amountCents: 4210, note: "Tahoe" }).manual!.text, /in cash/);
});

// ---- API: saving preferences, sharing them on the trip, and "paid by"
process.env.DB_PATH = ":memory:";
process.env.CODE_REQUESTS_PER_IP_HOUR = "100000";
process.env.CODE_CHECKS_PER_IP_10MIN = "100000";
process.env.CODE_RESEND_SECONDS = "0";
process.env.CODES_PER_CONTACT_HOUR = "100000";

let server: Server;
let base = "";
before(async () => {
  const { createApp } = await import("../src/app.ts");
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
after(() => server.close());

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: (await res.json()) as any };
}
async function signUp(name: string, email: string, phone: string) {
  const r1 = await call("POST", "/auth/request-code", { contact: phone });
  return (await call("POST", "/auth/verify", { contact: phone, code: r1.json.devCode, name, email, phone })).json as { token: string; user: { id: string } };
}

test("API: preferences are saved, checked, shown to the trip, stored encrypted, and payments say how they were made", async () => {
  const amy = await signUp("Amy", "amy.qp@example.com", "4155558001");
  const joe = await signUp("Joe", "joe.qp@example.com", "4155558002");

  const bad = await call("PATCH", "/me", { payPrefs: { levels: { bitcoin: "ok" }, order: [] } }, joe.token);
  assert.equal(bad.status, 400, "only known ways to pay");
  const dup = await call("PATCH", "/me", { payPrefs: { levels: {}, order: ["venmo", "venmo"] } }, joe.token);
  assert.equal(dup.status, 400);

  const saved = await call(
    "PATCH",
    "/me",
    { payPrefs: { levels: { cashapp: "preferred", apple: "ok", venmo: "no" }, order: ["cashapp", "apple"], cashtag: "$JoeK-tahoe" } },
    joe.token,
  );
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.payPrefs, { levels: { cashapp: "preferred", apple: "ok", venmo: "no" }, order: ["cashapp", "apple"], cashtag: "JoeK-tahoe" });

  // Joe's preferences reach Amy on a shared trip, so her phone can pick a way to pay him.
  const trip = (await call("POST", "/trips", { title: "Quick pay trip", invite: [{ name: "Joe", phone: "4155558002" }] }, amy.token)).json;
  const joeOnTrip = (await call("GET", `/trips/${trip.id}`, undefined, amy.token)).json.members.find((m: any) => m.name === "Joe");
  assert.equal(joeOnTrip.payPrefs.cashtag, "JoeK-tahoe");

  // Stored encrypted, like usernames.
  const { db } = await import("../src/db.ts");
  const raw = db.prepare("SELECT pay_prefs_enc FROM users WHERE pay_prefs_enc IS NOT NULL").all() as { pay_prefs_enc: string }[];
  assert.ok(raw.length && raw.every((r) => !r.pay_prefs_enc.includes("JoeK") && !r.pay_prefs_enc.includes("cashapp")));

  // Amy owes Joe after a bill; settle, then mark it paid by Cash App.
  await call("POST", `/trips/${trip.id}/expenses`, { title: "Gas", amountCents: 5000, paidBy: joe.user.id }, amy.token);
  const settled = (await call("POST", `/trips/${trip.id}/settle`, undefined, amy.token)).json;
  const x = settled.transfers[0];
  assert.equal((await call("POST", `/trips/${trip.id}/transfers/paid`, { from: x.from, to: x.to, method: "bitcoin" }, amy.token)).status, 400);
  const paid = (await call("POST", `/trips/${trip.id}/transfers/paid`, { from: x.from, to: x.to, method: "cashapp" }, amy.token)).json;
  assert.equal(paid.transfers[0].paid.method, "cashapp");

  // Clearing goes back to the defaults.
  assert.equal((await call("PATCH", "/me", { payPrefs: null }, joe.token)).json.payPrefs, null);
});

test("other ways: you can still choose Venmo or PayPal when the person only set up cash", () => {
  // Anjali hasn't set anything up and has no usernames: Quick pay can only offer cash.
  const anjali = person("Anjali", null, { venmoUsername: null, paypalUsername: null });
  const me = person("Me", null);
  assert.deepEqual(methods(me, anjali, "web"), ["3:cash"]);
  // Venmo reaches her by phone and PayPal by email, so both are offered to choose, with a warning.
  const more = otherWays(me, anjali, "web");
  assert.deepEqual(more.map((o) => `${o.tier}:${o.method}`), ["4:venmo", "4:paypal"]);
  assert.match(more[0].reason, /Anjali hasn't set up Venmo\. Check it's them/);
  // Never a way either of you said not to use.
  const noVenmo = person("Anjali", prefs({ venmo: "no" }), { venmoUsername: null, paypalUsername: null });
  assert.ok(!otherWays(me, noVenmo, "web").some((o) => o.method === "venmo"));
});

test("only one Preferred way: the highest in the person's order wins", () => {
  const p = onePreferred(prefs({ venmo: "preferred", paypal: "preferred", cash: "ok" }, ["paypal", "venmo"]));
  assert.deepEqual(p.levels, { venmo: "ok", paypal: "preferred", cash: "ok" });
});

test("requests: Venmo asks for the money in the app; other ways send a link that pays you", () => {
  const amy = person("Amy", prefs({ venmo: "preferred" }));
  const joe = person("Joe", null);
  assert.equal(preferredWay(amy), "venmo");
  const v = requestLinks("venmo", { me: amy, from: joe, amountCents: 3000, note: "Alaska" });
  assert.equal(v.app, "venmo://paycharge?txn=charge&recipients=joe-v&amount=30.00&note=Alaska");
  // Joe has no Venmo username: a message with Amy's Venmo link instead.
  const noV = requestLinks("venmo", { me: amy, from: { ...joe, venmoUsername: null }, amountCents: 3000, note: "Alaska" });
  assert.match(noV.message!, /^Hi Joe, you owe me \$30\.00 for Alaska\. Could you pay me on Venmo: https:\/\/account\.venmo\.com\/pay\?txn=pay&recipients=amy-v&amount=30\.00/);
  const pp = requestLinks("paypal", { me: person("Amy", prefs({ paypal: "preferred" })), from: joe, amountCents: 3000, note: "Alaska" });
  assert.match(pp.message!, /paypal\.me\/AmyP\/30\.00USD/);
  // Someone who hasn't set anything up still has a way: cash.
  assert.equal(preferredWay(person("Zed", null, { venmoUsername: null, paypalUsername: null })), "cash");
});
