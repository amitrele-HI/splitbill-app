// Receipt photos: the itemized receipt names the bill "Place · date"; the card slip is turned away.
// Reading the photo is replaced by a stand-in so this runs without calling Claude.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";

process.env.DB_PATH = ":memory:";
process.env.CODE_RESEND_SECONDS = "0";
process.env.UPLOAD_DIR = (await import("node:os")).tmpdir() + "/sb-scan-test-" + process.pid;

const { createApp } = await import("../src/app.ts");
const { plausibleDate, receiptTitle } = await import("../src/receipt.ts");
type Parsed = Awaited<ReturnType<typeof import("../src/receipt.ts").parseReceiptImage>>;

const today = new Date().toISOString().slice(0, 10);
let next: Parsed;
const itemized = (over: Partial<Parsed> = {}): Parsed => ({
  kind: "itemized", merchant: "Rosie's Grill", date: today, taxCents: 640, tipCents: 0, feesCents: 0, printedTotalCents: 7840,
  items: [{ description: "Burger", priceCents: 1600, quantity: 1 }, { description: "Pitcher of beer", priceCents: 2400, quantity: 1 }],
  ...over,
});

let server: Server;
let base = "";
before(async () => {
  server = createApp({ readReceipt: async () => next }).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://localhost:${(server.address() as any).port}`;
});
after(() => server.close());

const call = async (method: string, p: string, body?: unknown, token?: string) => {
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json() };
};
let token = "";
let tripId = "";
const photo = { imageBase64: "A".repeat(200), mediaType: "image/jpeg" };
const newBill = async (title: string) => (await call("POST", `/trips/${tripId}/bills`, { title }, token)).json.id as string;

test("sign in", async () => {
  const c = await call("POST", "/auth/request-code", { contact: "4155550101" });
  const v = await call("POST", "/auth/verify", { contact: "4155550101", code: c.json.devCode, name: "Amy", email: "amy@example.com", phone: "4155550101" });
  token = v.json.token;
  assert.ok(token);
  tripId = (await call("POST", "/trips", { title: "Big Sur", invite: [] }, token)).json.id;
  assert.ok(tripId);
});

test("the itemized receipt names a camera-started bill after the place and date", async () => {
  next = itemized();
  const id = await newBill("Receipt");
  const r = await call("POST", `/bills/${id}/receipts`, photo, token);
  assert.equal(r.status, 201);
  assert.equal(r.json.title, receiptTitle("Rosie's Grill", today));
  assert.match(r.json.title, /^Rosie's Grill · [A-Z][a-z]{2} \d{1,2}$/);
  assert.equal(r.json.items.length, 2);
  assert.equal(r.json.totals.tipCents, 0); // no tip printed: the app suggests 18% and you confirm
});

test("a name you gave the bill is kept", async () => {
  next = itemized();
  const id = await newBill("Dinner with the team");
  assert.equal((await call("POST", `/bills/${id}/receipts`, photo, token)).json.title, "Dinner with the team");
});

test("the card slip is turned away, and nothing is saved", async () => {
  next = itemized({ kind: "card_slip", items: [], tipCents: 1500 });
  const id = await newBill("Receipt");
  const r = await call("POST", `/bills/${id}/receipts`, photo, token);
  assert.equal(r.status, 422);
  assert.match(r.json.error, /card slip.*itemized receipt/);
  const bill = (await call("GET", `/bills/${id}`, undefined, token)).json;
  assert.equal(bill.receipts.length, 0);
  assert.equal(bill.title, "Receipt");
});

test("a photo with no items is turned away too", async () => {
  next = itemized({ kind: "other", items: [] });
  const id = await newBill("Receipt");
  assert.equal((await call("POST", `/bills/${id}/receipts`, photo, token)).status, 422);
});

test("only plausible printed dates are used", () => {
  const now = new Date("2026-12-28T12:00:00Z");
  assert.equal(plausibleDate("2026-12-27", now), "2026-12-27");
  assert.equal(plausibleDate("2026-02-30", now), null); // not a real date
  assert.equal(plausibleDate("2027-03-01", now), null); // in the future
  assert.equal(plausibleDate("2019-05-01", now), null); // too old to be tonight's dinner
  assert.equal(plausibleDate("12/27/2026", now), null);
  assert.equal(receiptTitle("Rosie's Grill", "2026-12-27", now), "Rosie's Grill · Dec 27");
  assert.equal(receiptTitle("Rosie's Grill", "2026-01-03", new Date("2027-01-02T00:00:00Z")), "Rosie's Grill · Jan 3, 2026");
  assert.equal(receiptTitle("Rosie's Grill", null, now), "Rosie's Grill");
  assert.equal(receiptTitle(null, "2026-12-27", now), "Receipt · Dec 27");
  assert.equal(receiptTitle(null, null, now), null);
});
