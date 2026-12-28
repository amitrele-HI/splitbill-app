import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { rmSync } from "node:fs";

process.env.DB_PATH = ":memory:";
// Every test request comes from one address; the per-address limits are tested in beta.test.ts.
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
});
after(() => {
  server.close();
  rmSync("uploads", { recursive: true, force: true });
});

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  return { status: res.status, json };
}

async function signUp(name: string, email: string, phone: string) {
  const r1 = await call("POST", "/auth/request-code", { contact: phone });
  assert.equal(r1.status, 200);
  const r2 = await call("POST", "/auth/verify", { contact: phone, code: r1.json.devCode, name, email, phone });
  assert.equal(r2.status, 200, JSON.stringify(r2.json));
  return r2.json as { token: string; user: { id: string } };
}

test("a vacation: several bills, settled once at the end", async () => {
  const alice = await signUp("Alice", "alice@example.com", "4155550101");

  // Alice starts the trip and invites four friends.
  const created = await call(
    "POST",
    "/trips",
    {
      title: "Lake Tahoe",
      invite: [
        { name: "Bob", email: "bob@example.com" },
        { name: "Carol", phone: "4155550103" },
        { name: "Dan", phone: "4155550104" },
        { name: "Erin", phone: "4155550105" },
      ],
    },
    alice.token,
  );
  assert.equal(created.status, 201);
  const tripId = created.json.id;
  assert.equal(created.json.members.length, 5);
  assert.equal(created.json.step, "add_bills");
  assert.ok(devOutbox.some((m) => m.to === "+14155550105" && m.body.includes("Lake Tahoe")));

  const bob = await signUp("Bob", "bob@example.com", "4155550102");
  const carol = await signUp("Carol", "carol@example.com", "4155550103");
  const ids = Object.fromEntries(created.json.members.map((m: { id: string; name: string }) => [m.name, m.id]));
  ids.Bob = bob.user.id;

  // Bill 1: dinner for all five, from a receipt. Bob paid.
  let bill = await call("POST", `/trips/${tripId}/bills`, { title: "Dinner at Rosie's" }, bob.token);
  assert.equal(bill.status, 201);
  assert.equal(bill.json.members.length, 5);
  const dinnerId = bill.json.id;
  bill = await call(
    "POST",
    `/bills/${dinnerId}/receipts/manual`,
    {
      items: [
        { description: "Pasta", priceCents: 2000 },
        { description: "Steak", priceCents: 4000 },
        { description: "Salad", priceCents: 1000 },
        { description: "Pizza", priceCents: 2000 },
        { description: "Nachos", priceCents: 1000 },
      ],
      tipCents: 1000,
    },
    bob.token,
  );
  const [pasta, steak, salad, pizza, nachos] = bill.json.items;
  await call("POST", `/items/${pasta.id}/claim`, undefined, alice.token);
  await call("POST", `/items/${steak.id}/claim`, undefined, bob.token);
  await call("POST", `/items/${salad.id}/claim`, undefined, carol.token);
  await call("PUT", `/items/${pizza.id}/assignees`, { assignees: [{ userId: ids.Dan }] }, alice.token);
  await call("PUT", `/items/${nachos.id}/assignees`, { sharedByAll: true }, alice.token);

  // Not finished yet (no payer), so it doesn't count and the trip can't be settled.
  let trip = await call("GET", `/trips/${tripId}`, undefined, alice.token);
  assert.equal(trip.json.step, "in_progress");
  assert.equal(trip.json.incompleteCount, 1);
  assert.equal(trip.json.transfers, null);
  assert.equal((await call("POST", `/trips/${tripId}/settle`, undefined, alice.token)).status, 409);

  bill = await call("PUT", `/bills/${dinnerId}/payers`, { payers: [{ userId: bob.user.id, amountCents: 11000 }] }, bob.token);
  assert.equal(bill.json.step, "complete");
  const dinnerShares = Object.fromEntries(bill.json.split.shares.map((x: { name: string; totalCents: number }) => [x.name, x.totalCents]));
  // Items + 10% tip; everyone has a fifth of the nachos.
  assert.deepEqual(dinnerShares, { Alice: 2420, Bob: 4620, Carol: 1320, Dan: 2420, Erin: 220 });

  // Bill 2: the cabin, a quick expense. Alice paid for all five.
  const cabin = await call("POST", `/trips/${tripId}/expenses`, { title: "Cabin", amountCents: 150000, paidBy: alice.user.id }, alice.token);
  assert.equal(cabin.status, 201);
  assert.equal(cabin.json.step, "complete");

  // Bill 3: groceries for three of them. Carol paid.
  const groceries = await call(
    "POST",
    `/trips/${tripId}/expenses`,
    { title: "Groceries", amountCents: 9000, paidBy: carol.user.id, people: [alice.user.id, carol.user.id, ids.Dan] },
    carol.token,
  );
  assert.equal(groceries.json.members.length, 3);

  // Running totals across the trip.
  trip = await call("GET", `/trips/${tripId}`, undefined, bob.token);
  assert.equal(trip.json.step, "ready");
  assert.equal(trip.json.totalSpentCents, 11000 + 150000 + 9000);
  const bal = Object.fromEntries(trip.json.people.map((p: { name: string; balanceCents: number }) => [p.name, p.balanceCents]));
  assert.deepEqual(bal, { Alice: 114580, Bob: -23620, Carol: -25320, Dan: -35420, Erin: -30220 });
  const bobRow = trip.json.bills.find((b: { title: string }) => b.title === "Cabin");
  assert.equal(bobRow.myShareCents, 30000);

  // End of trip: everyone pays Alice, in 4 payments.
  const settled = await call("POST", `/trips/${tripId}/settle`, undefined, alice.token);
  assert.equal(settled.status, 200);
  assert.equal(settled.json.status, "settled");
  assert.equal(settled.json.transfers.length, 4);
  assert.ok(settled.json.transfers.every((t: { to: string }) => t.to === alice.user.id));
  assert.ok(devOutbox.some((m) => m.to === "+14155550105" && m.body.includes("You owe Alice $302.20")));
  assert.ok(devOutbox.some((m) => m.to === "+14155550101" && m.body.includes("3 bills, $1,700.00 in all")));

  // Locked once settled; only the organizer can reopen.
  assert.equal((await call("POST", `/trips/${tripId}/expenses`, { title: "Late fee", amountCents: 100, paidBy: alice.user.id }, alice.token)).status, 409);
  assert.equal((await call("POST", `/items/${pasta.id}/claim`, undefined, alice.token)).status, 409);
  assert.equal((await call("POST", `/trips/${tripId}/reopen`, undefined, bob.token)).status, 403);
  assert.equal((await call("POST", `/trips/${tripId}/reopen`, undefined, alice.token)).json.status, "open");
});

test("a bill only includes the people who were there", async () => {
  const a = await signUp("Kim", "kim@example.com", "4155550601");
  const trip = (
    await call("POST", "/trips", { title: "Cabo", invite: [{ phone: "4155550602" }, { phone: "4155550603" }] }, a.token)
  ).json;
  const [, b, c] = trip.members;
  // Kim and B went to lunch; C stayed at the hotel.
  const bill = (await call("POST", `/trips/${trip.id}/bills`, { title: "Lunch", people: [a.user.id, b.id] }, a.token)).json;
  assert.equal(bill.members.length, 2);
  assert.equal(bill.tripMembers.length, 3);
  const r = await call(
    "POST",
    `/bills/${bill.id}/receipts/manual`,
    { items: [{ description: "Tacos", priceCents: 1200 }, { description: "Guac", priceCents: 800 }] },
    a.token,
  );
  const [tacos, guac] = r.json.items;
  // Can't give C an item from a lunch they weren't at.
  assert.equal((await call("PUT", `/items/${tacos.id}/assignees`, { assignees: [{ userId: c.id }] }, a.token)).status, 400);
  // "Everyone" means everyone at the lunch.
  const shared = await call("PUT", `/items/${guac.id}/assignees`, { sharedByAll: true }, a.token);
  assert.equal(shared.json.items[1].assignees.length, 2);
  await call("PUT", `/items/${tacos.id}/assignees`, { assignees: [{ userId: b.id }] }, a.token);
  // Someone can pay even if they weren't there (C picked up the tab remotely).
  const paid = await call("PUT", `/bills/${bill.id}/payers`, { payers: [{ userId: c.id, amountCents: 2000 }] }, a.token);
  assert.equal(paid.json.step, "complete");
  // B has items, so can't be taken off the bill.
  assert.equal((await call("PUT", `/bills/${bill.id}/people`, { people: [a.user.id] }, a.token)).status, 409);
  // Adding C later puts them in the shared guac too.
  const added = await call("PUT", `/bills/${bill.id}/people`, { people: [a.user.id, b.id, c.id] }, a.token);
  assert.equal(added.json.items[1].assignees.length, 3);
});

test("invite by email and phone separately, then one sign-up merges both", async () => {
  const a = await signUp("Erin", "erin@example.com", "4155550201");
  const t1 = (await call("POST", "/trips", { title: "Ski week", invite: [{ email: "frank@example.com" }] }, a.token)).json.id;
  const t2 = (await call("POST", "/trips", { title: "Napa", invite: [{ phone: "4155550202" }] }, a.token)).json.id;
  const frank = await signUp("Frank", "frank@example.com", "4155550202");
  const list = (await call("GET", "/trips", undefined, frank.token)).json.map((t: { id: string }) => t.id).sort();
  assert.deepEqual(list, [t1, t2].sort());
});

test("people outside the trip cannot see it or its bills", async () => {
  const a = await signUp("Gina", "gina@example.com", "4155550301");
  const b = await signUp("Hank", "hank@example.com", "4155550302");
  const t = (await call("POST", "/trips", { title: "Private" }, a.token)).json.id;
  const bill = (await call("POST", `/trips/${t}/bills`, { title: "Dinner" }, a.token)).json.id;
  assert.equal((await call("GET", `/trips/${t}`, undefined, b.token)).status, 403);
  assert.equal((await call("GET", `/bills/${bill}`, undefined, b.token)).status, 403);
  assert.equal((await call("GET", `/trips/${t}`)).status, 401);
});

test("people can save the usernames others use to pay them", async () => {
  const a = await signUp("Ivy", "ivy@example.com", "4155550401");
  const b = await signUp("Jon", "jon@example.com", "4155550402");
  const me = await call("PATCH", "/me", { venmoUsername: "@ivy-v", paypalUsername: "https://paypal.me/IvyP/" }, a.token);
  assert.equal(me.json.venmoUsername, "ivy-v");
  assert.equal(me.json.paypalUsername, "IvyP");
  assert.equal((await call("PATCH", "/me", { venmoUsername: "bad name!" }, a.token)).status, 400);
  const t = (await call("POST", "/trips", { title: "Brunch trip", invite: [{ phone: "4155550402" }] }, a.token)).json.id;
  const ivy = (await call("GET", `/trips/${t}`, undefined, b.token)).json.members.find((m: { name: string }) => m.name === "Ivy");
  assert.equal(ivy.venmoUsername, "ivy-v");
});

test("several people claim how many of the same drink they had", async () => {
  const bob = await signUp("Bob M", "bobm@example.com", "4155550501");
  const timTok = (await signUp("Tim", "tim@example.com", "4155550502")).token;
  const trip = (await call("POST", "/trips", { title: "Vegas", invite: [{ phone: "4155550502" }] }, bob.token)).json;
  const bill = (await call("POST", `/trips/${trip.id}/bills`, { title: "Bar" }, bob.token)).json;
  const r = await call(
    "POST",
    `/bills/${bill.id}/receipts/manual`,
    { items: [{ description: "Martini", priceCents: 4500, quantity: 3 }], taxCents: 450 },
    bob.token,
  );
  const martini = r.json.items[0];
  let v = await call("POST", `/items/${martini.id}/claim`, { units: 2 }, bob.token);
  assert.equal(v.json.items[0].status, "partial");
  assert.equal((await call("POST", `/items/${martini.id}/claim`, { units: 2 }, timTok)).status, 409);
  v = await call("POST", `/items/${martini.id}/claim`, undefined, timTok);
  assert.equal(v.json.items[0].status, "assigned");
  assert.equal((await call("PATCH", `/items/${martini.id}`, { quantity: 2 }, bob.token)).status, 409);
  v = await call("PUT", `/bills/${bill.id}/payers`, { payers: [{ userId: bob.user.id, amountCents: 4950 }] }, bob.token);
  const totals = Object.fromEntries(v.json.split.shares.map((x: { name: string; totalCents: number }) => [x.name, x.totalCents]));
  assert.deepEqual(totals, { "Bob M": 3300, Tim: 1650 });
});

test("transport and lodging: one payer, split evenly, or by nights for a shorter stay", async () => {
  const a = await signUp("Lena", "lena@example.com", "4155550701");
  const trip = (
    await call(
      "POST",
      "/trips",
      { title: "Road trip", invite: [{ phone: "4155550702" }, { phone: "4155550703" }, { phone: "4155550704" }] },
      a.token,
    )
  ).json;
  const [lena, mo, nia, ollie] = trip.members.map((m: { id: string }) => m.id);
  const shareOf = (bill: { split: { shares: { userId: string; totalCents: number }[] } }, id: string) =>
    bill.split.shares.find((x) => x.userId === id)?.totalCents ?? 0;

  // Car rental and gas: Lena pays, split four ways. $250.01 shows rounding never loses a cent.
  const car = (await call("POST", `/trips/${trip.id}/expenses`, { title: "Car rental", amountCents: 25001, paidBy: lena }, a.token)).json;
  assert.equal(car.step, "complete");
  assert.deepEqual(
    [lena, mo, nia, ollie].map((id) => shareOf(car, id)),
    [6251, 6250, 6250, 6250],
  );
  const gas = (await call("POST", `/trips/${trip.id}/expenses`, { title: "Gas", amountCents: 12000, paidBy: mo }, a.token)).json;
  assert.equal(shareOf(gas, ollie), 3000);

  // Airbnb, 4 nights at $1,400, paid by Nia. Ollie only stayed 2 nights, so pays half as much.
  const airbnb = await call(
    "POST",
    `/trips/${trip.id}/expenses`,
    {
      title: "Airbnb",
      amountCents: 140000,
      paidBy: nia,
      counts: [
        { userId: lena, count: 4 },
        { userId: mo, count: 4 },
        { userId: nia, count: 4 },
        { userId: ollie, count: 2 },
      ],
    },
    a.token,
  );
  assert.equal(airbnb.status, 201);
  assert.deepEqual(
    [lena, mo, nia, ollie].map((id) => shareOf(airbnb.json, id)),
    [40000, 40000, 40000, 20000],
  );
  // A count of 0 leaves that person off the bill entirely.
  const hotel = (
    await call(
      "POST",
      `/trips/${trip.id}/expenses`,
      { title: "Hotel night", amountCents: 20000, paidBy: lena, counts: [{ userId: lena, count: 1 }, { userId: mo, count: 1 }, { userId: ollie, count: 0 }] },
      a.token,
    )
  ).json;
  assert.equal(hotel.members.length, 2);
  assert.equal(shareOf(hotel, mo), 10000);

  // Bad input.
  const bad = (body: object) => call("POST", `/trips/${trip.id}/expenses`, { title: "X", amountCents: 100, paidBy: lena, ...body }, a.token);
  assert.equal((await bad({ counts: [{ userId: lena, count: 0 }] })).status, 400);
  assert.equal((await bad({ paidBy: "someone-else" })).status, 400);

  // Trip totals: everyone's balance nets to zero.
  const view = (await call("GET", `/trips/${trip.id}`, undefined, a.token)).json;
  assert.equal(view.currency, "USD");
  assert.equal(view.totalSpentCents, 25001 + 12000 + 140000 + 20000);
  assert.equal(view.people.reduce((s: number, p: { balanceCents: number }) => s + p.balanceCents, 0), 0);
});

test("only USD for now", async () => {
  const a = await signUp("Pia", "pia@example.com", "4155550801");
  assert.equal((await call("POST", "/trips", { title: "Paris", currency: "EUR" }, a.token)).status, 400);
  const trip = (await call("POST", "/trips", { title: "Paris" }, a.token)).json;
  assert.equal(trip.currency, "USD");
  const res = await call("POST", `/trips/${trip.id}/expenses`, { title: "Taxi", amountCents: 3000, paidBy: a.user.id, currency: "EUR" }, a.token);
  assert.equal(res.status, 400);
  assert.match(res.json.error, /Only USD/);
});

test("asking for a sign-in code reveals nothing about the account", async () => {
  await signUp("Grace", "grace@example.com", "4155550301");
  const host = await signUp("Heidi", "heidi@example.com", "4155550302");
  await call("POST", "/trips", { title: "Dinner", invite: [{ name: "Ivan", phone: "4155550303" }] }, host.token);

  // Registered, invited-only and unknown contacts all get the same answer, with no details.
  let devCode = "";
  for (const contact of ["4155550301", "grace@example.com", "4155550303", "4155550399"]) {
    const r = await call("POST", "/auth/request-code", { contact });
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json).sort(), ["devCode", "sent"]);
    if (contact === "4155550303") devCode = r.json.devCode;
  }

  // A wrong code gets nothing back about Ivan.
  const wrong = await call("POST", "/auth/verify", { contact: "4155550303", code: "000000" });
  assert.equal(wrong.status, 400);
  assert.ok(!JSON.stringify(wrong.json).includes("Ivan"));

  // With the right code, Ivan sees what his invite said, then finishes signing up with the same code.
  const first = await call("POST", "/auth/verify", { contact: "4155550303", code: devCode });
  assert.equal(first.status, 422);
  assert.equal(first.json.needsProfile, true);
  assert.deepEqual(first.json.prefill, { name: "Ivan", email: null, phone: "+14155550303" });
  const done = await call("POST", "/auth/verify", {
    contact: "4155550303",
    code: devCode,
    name: "Ivan",
    email: "ivan@example.com",
    phone: "4155550303",
  });
  assert.equal(done.status, 200, JSON.stringify(done.json));
});

test("paying friends back: partway through the trip, and marking settle-up payments as paid", async () => {
  const alice = await signUp("Alice", "alice.p@example.com", "4155550901");
  const bob = await signUp("Bob", "bob.p@example.com", "4155550902");
  const carol = await signUp("Carol", "carol.p@example.com", "4155550903");
  const dan = await signUp("Dan", "dan.p@example.com", "4155550904");
  const trip = (
    await call("POST", "/trips", { title: "Beach week", invite: [{ phone: "4155550902" }, { phone: "4155550903" }] }, alice.token)
  ).json;
  const A = alice.user.id, B = bob.user.id, C = carol.user.id;
  const bal = (t: { people: { userId: string; balanceCents: number }[] }) =>
    Object.fromEntries(t.people.map((p) => [p.userId, p.balanceCents]));

  // Alice pays $300 for the house, split three ways.
  await call("POST", `/trips/${trip.id}/expenses`, { title: "Beach house", amountCents: 30000, paidBy: A }, alice.token);

  // Midweek, Bob pays Alice $60 back. Only Bob, Alice or the organizer can record that.
  assert.equal((await call("POST", `/trips/${trip.id}/payments`, { from: B, to: A, amountCents: 6000 }, carol.token)).status, 403);
  assert.equal((await call("POST", `/trips/${trip.id}/payments`, { from: B, to: A, amountCents: 6000 }, dan.token)).status, 403);
  assert.equal((await call("POST", `/trips/${trip.id}/payments`, { from: B, to: B, amountCents: 6000 }, bob.token)).status, 400);
  const mid = await call("POST", `/trips/${trip.id}/payments`, { from: B, to: A, amountCents: 6000 }, bob.token);
  assert.equal(mid.status, 201);
  assert.deepEqual(bal(mid.json), { [A]: 14000, [B]: -4000, [C]: -10000 });
  assert.equal(mid.json.people.find((p: { userId: string }) => p.userId === B).sentCents, 6000);
  assert.equal(mid.json.payments.length, 1);
  assert.ok(devOutbox.some((m) => m.to === "+14155550901" && m.body.includes('Bob recorded a payment on "Beach week": Bob paid you $60.00.')));

  // Settle: the $60 is already counted, so Bob only owes the rest.
  const settled = (await call("POST", `/trips/${trip.id}/settle`, undefined, alice.token)).json;
  const owed = Object.fromEntries(settled.transfers.map((x: { from: string; amountCents: number }) => [x.from, x.amountCents]));
  assert.deepEqual(owed, { [B]: 4000, [C]: 10000 });
  assert.equal(settled.allPaid, false);
  const unpaid = async () =>
    (await call("GET", "/trips", undefined, alice.token)).json.find((t: { id: string }) => t.id === trip.id).unpaidCount;
  assert.equal(await unpaid(), 2);

  // Carol marks her payment done; Alice hears about it. Bob can't mark or undo Carol's.
  assert.equal((await call("POST", `/trips/${trip.id}/transfers/paid`, { from: C, to: A }, bob.token)).status, 403);
  const c1 = (await call("POST", `/trips/${trip.id}/transfers/paid`, { from: C, to: A }, carol.token)).json;
  const carolsPayment = c1.transfers.find((x: { from: string }) => x.from === C).paid;
  assert.equal(carolsPayment.markedBy, C);
  assert.ok(devOutbox.some((m) => m.to === "+14155550901" && m.body.includes("Carol marked a payment as paid") && m.body.includes("Carol paid you $100.00")));
  assert.equal((await call("DELETE", `/payments/${carolsPayment.paymentId}`, undefined, bob.token)).status, 403);
  assert.equal(await unpaid(), 1);

  // Alice confirms Bob's: everyone's paid up.
  const all = (await call("POST", `/trips/${trip.id}/transfers/paid`, { from: B, to: A }, alice.token)).json;
  assert.equal(all.allPaid, true);
  assert.equal(await unpaid(), 0);
  // The midweek payment is part of the settled numbers, so it can't be removed now.
  assert.equal((await call("DELETE", `/payments/${mid.json.payments[0].id}`, undefined, bob.token)).status, 409);
  // A settle-up payment marked too soon can be undone.
  const bobsPayment = all.transfers.find((x: { from: string }) => x.from === B).paid;
  const undone = (await call("DELETE", `/payments/${bobsPayment.paymentId}`, undefined, bob.token)).json;
  assert.equal(undone.allPaid, false);

  // Reopen and add one more bill: what Carol already paid counts, and the new settle-up starts unpaid.
  await call("POST", `/trips/${trip.id}/reopen`, undefined, alice.token);
  await call("POST", `/trips/${trip.id}/expenses`, { title: "Ice cream", amountCents: 1500, paidBy: C }, carol.token);
  const again = (await call("POST", `/trips/${trip.id}/settle`, undefined, alice.token)).json;
  // Bob: -40 - 5 = -45. Carol: 0 + 15 - 5 = +10. Alice: +40 - 5 = +35.
  assert.deepEqual(bal(again), { [A]: 3500, [B]: -4500, [C]: 1000 });
  assert.ok(again.transfers.every((x: { paid: unknown }) => x.paid === null));
  assert.equal(again.payments.length, 2); // the midweek $60 and Carol's $100, both counted
});

test("roommates: monthly recurring bills, one-off expenses, and a settle-up each month", async () => {
  const ana = await signUp("Ana", "ana.h@example.com", "4155551101");
  const home = (
    await call(
      "POST",
      "/households",
      { title: "Apartment 4B", invite: [{ name: "Ben", phone: "4155551102" }, { name: "Cal", phone: "4155551103" }] },
      ana.token,
    )
  ).json;
  const ben = await signUp("Ben", "ben.h@example.com", "4155551102");
  const cal = await signUp("Cal", "cal.h@example.com", "4155551103");
  const outsider = await signUp("Oz", "oz.h@example.com", "4155551109");
  const A = ana.user.id, B = ben.user.id, C = cal.user.id;
  assert.equal(home.members.length, 3);
  assert.equal((await call("GET", `/households/${home.id}`, undefined, outsider.token)).status, 403);

  // Each roommate picks up a bill. Rent is split by room size (4:3:3); electricity changes every month.
  const add = (body: object, tok = ana.token) => call("POST", `/households/${home.id}/recurring`, body, tok);
  assert.equal((await add({ title: "Rent", amountCents: 300000, paidBy: A, shares: [{ userId: A, count: 4 }, { userId: B, count: 3 }, { userId: C, count: 3 }] })).status, 201);
  await add({ title: "Electricity", amountCents: null, paidBy: B }, ben.token);
  const withAll = (await add({ title: "Internet", amountCents: 6000, paidBy: C }, cal.token)).json;
  assert.deepEqual(withAll.recurring.map((r: { title: string; amountCents: number | null }) => [r.title, r.amountCents]), [
    ["Rent", 300000],
    ["Electricity", null],
    ["Internet", 6000],
  ]);
  assert.equal((await add({ title: "Bad", amountCents: 100, paidBy: outsider.user.id })).status, 400);

  // January: rent and internet are already there; electricity waits for its amount.
  const jan = (await call("POST", `/households/${home.id}/months`, { period: "2027-01" }, ana.token)).json;
  assert.equal(jan.kind, "month");
  assert.equal(jan.title, "Apartment 4B: January 2027");
  assert.deepEqual(jan.bills.map((b: { title: string; recurring: boolean }) => [b.title, b.recurring]), [["Rent", true], ["Internet", true]]);
  assert.deepEqual(jan.recurringDue.map((d: { title: string; paidByName: string }) => [d.title, d.paidByName]), [["Electricity", "Ben"]]);
  assert.equal(jan.step, "in_progress");
  const early = await call("POST", `/trips/${jan.id}/settle`, undefined, ana.token);
  assert.equal(early.status, 409);
  assert.match(early.json.error, /Electricity/);

  // The electricity bill comes in; Cal buys groceries (one-off).
  const elecId = jan.recurringDue[0].recurringId;
  await call("POST", `/trips/${jan.id}/recurring/${elecId}`, { amountCents: 9030 }, ben.token);
  await call("POST", `/trips/${jan.id}/expenses`, { title: "Groceries", amountCents: 15000, paidBy: C }, cal.token);
  const janReady = (await call("GET", `/trips/${jan.id}`, undefined, ana.token)).json;
  assert.equal(janReady.step, "ready");
  const bal = (t: { people: { userId: string; balanceCents: number }[] }) => Object.fromEntries(t.people.map((p) => [p.userId, p.balanceCents]));
  // Ana: paid 3000, share 1200 + 20 + 30.10 + 50. Ben: paid 90.30, share 900 + 20 + 30.10 + 50. Cal: paid 210, same share as Ben.
  assert.deepEqual(bal(janReady), { [A]: 169990, [B]: -90980, [C]: -79010 });
  const janSettled = (await call("POST", `/trips/${jan.id}/settle`, undefined, ana.token)).json;
  assert.equal(janSettled.transfers.length, 2);
  assert.ok(devOutbox.some((m) => m.to === "+14155551102" && m.body.includes('"Apartment 4B: January 2027" is settled') && m.body.includes("You owe Ana $909.80")));

  // February: no electricity bill this cycle, so it's skipped.
  const feb = (await call("POST", `/households/${home.id}/months`, { period: "2027-02" }, ben.token)).json;
  const fRec = feb.recurringDue[0].recurringId;
  assert.equal((await call("POST", `/trips/${feb.id}/recurring/${fRec}/skip`, undefined, ben.token)).json.step, "ready");
  assert.equal((await call("POST", `/trips/${feb.id}/settle`, undefined, ben.token)).status, 200);

  // Months live under the home, not the trips list; you invite to the home, not a month.
  assert.ok(!(await call("GET", "/trips", undefined, ana.token)).json.some((t: { id: string }) => t.id === jan.id));
  assert.equal((await call("POST", `/trips/${jan.id}/members`, { contacts: [{ phone: "4155551104" }] }, ana.token)).status, 400);
  const view = (await call("GET", `/households/${home.id}`, undefined, cal.token)).json;
  const janRow = view.months.find((m: { period: string }) => m.period === "2027-01");
  assert.equal(janRow.unpaidCount, 2);
  assert.equal(janRow.myBalanceCents, -79010);
  assert.ok(view.currentMonthId);

  // Rent goes up from next month; this month's bills don't change.
  const rentId = view.recurring.find((r: { title: string }) => r.title === "Rent").id;
  await call("PATCH", `/recurring/${rentId}`, { amountCents: 310000 }, ana.token);
  const mar = (await call("POST", `/households/${home.id}/months`, { period: "2027-03" }, ana.token)).json;
  const rentBill = (await call("GET", `/bills/${mar.bills.find((b: { title: string }) => b.title === "Rent").id}`, undefined, ana.token)).json;
  assert.equal(rentBill.totals.totalCents, 310000);
  assert.equal(janSettled.bills.find((b: { title: string }) => b.title === "Rent").totalCents, 300000);

  // Stopping electricity clears March's wait for it.
  assert.equal(mar.recurringDue.length, 1);
  await call("DELETE", `/recurring/${elecId}`, undefined, ana.token);
  assert.equal((await call("GET", `/trips/${mar.id}`, undefined, ana.token)).json.recurringDue.length, 0);

  // A new roommate joins open months only, and sees only those.
  const after = (await call("POST", `/households/${home.id}/members`, { contacts: [{ name: "Dee", phone: "4155551104" }] }, ana.token)).json;
  assert.equal(after.members.length, 4);
  const dee = await signUp("Dee", "dee.h@example.com", "4155551104");
  const deeView = (await call("GET", `/households/${home.id}`, undefined, dee.token)).json;
  const periods = deeView.months.map((m: { period: string }) => m.period);
  assert.ok(periods.includes("2027-03") && !periods.includes("2027-01"));
  assert.equal((await call("GET", `/trips/${jan.id}`, undefined, dee.token)).status, 403);
});
