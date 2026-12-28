import { test } from "node:test";
import assert from "node:assert/strict";
// The app's payment links are plain functions, so they are tested here with the server tests.
import { payLinks, unavailableReason } from "../../app/src/payLinks.ts";

const alice = { name: "Alice", phone: "+14155550101", email: "alice@example.com", venmoUsername: "alice-v", paypalUsername: "AliceP" };
const bare = { ...alice, venmoUsername: null, paypalUsername: null };
const req = (payee: typeof alice | typeof bare) => ({ payee, amountCents: 2237, note: "Friday dinner" });

test("Venmo opens with the username, amount and note filled in", () => {
  assert.equal(payLinks("venmo", req(alice)).app, "venmo://paycharge?txn=pay&recipients=alice-v&amount=22.37&note=Friday%20dinner");
  assert.match(payLinks("venmo", req(alice)).web!, /^https:\/\/account\.venmo\.com\/pay\?/);
  // Without a username it falls back to the phone number.
  assert.match(payLinks("venmo", req(bare)).app!, /recipients=%2B14155550101/);
});

test("PayPal uses a PayPal.me link with the amount", () => {
  assert.equal(payLinks("paypal", req(alice)).web, "https://paypal.me/AliceP/22.37USD");
  assert.match(payLinks("paypal", req(bare)).hint!, /alice@example\.com/);
});

test("Apple Cash opens Messages to the person, on iPhone only", () => {
  assert.match(payLinks("apple", req(alice)).app!, /^sms:\+14155550101&body=/);
  assert.equal(unavailableReason("apple", alice, "ios"), null);
  assert.match(unavailableReason("apple", alice, "android")!, /only work on iPhone/);
});
