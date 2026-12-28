import { test } from "node:test";
import assert from "node:assert/strict";
import { allocate, apportion, minimizeTransfers, settle } from "../src/split.ts";
import { normalizeQuantity } from "../src/receipt.ts";

test("apportion always sums exactly", () => {
  assert.deepEqual(apportion(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(apportion(-100, [1, 1, 1]), [-34, -33, -33]);
  for (let amt = 0; amt < 500; amt += 7) {
    const parts = apportion(amt, [3, 5, 11, 2]);
    assert.equal(parts.reduce((a, b) => a + b, 0), amt);
  }
});

test("tax and tip follow each person's percentage of the subtotal", () => {
  const shares = allocate(
    [
      { id: "a", priceCents: 3000, assignees: [{ userId: "alice", shares: 1 }] },
      { id: "b", priceCents: 1000, assignees: [{ userId: "bob", shares: 1 }] },
    ],
    { taxCents: 400, tipCents: 800, feesCents: 0 },
  );
  const alice = shares.find((s) => s.userId === "alice")!;
  const bob = shares.find((s) => s.userId === "bob")!;
  assert.equal(alice.percentage, 0.75);
  assert.equal(alice.taxCents, 300);
  assert.equal(alice.tipCents, 600);
  assert.equal(alice.totalCents, 3900);
  assert.equal(bob.totalCents, 1300);
});

test("shared items split by shares", () => {
  const shares = allocate(
    [{ id: "pizza", priceCents: 2000, assignees: [{ userId: "a", shares: 1 }, { userId: "b", shares: 3 }] }],
    { taxCents: 0, tipCents: 0, feesCents: 0 },
  );
  assert.equal(shares.find((s) => s.userId === "a")!.totalCents, 500);
  assert.equal(shares.find((s) => s.userId === "b")!.totalCents, 1500);
});

test("unassigned items are rejected", () => {
  assert.throws(() =>
    allocate([{ id: "x", priceCents: 100, assignees: [] }], { taxCents: 0, tipCents: 0, feesCents: 0 }),
  );
});

test("payments must match total", () => {
  assert.throws(() =>
    settle(
      [{ id: "x", priceCents: 100, assignees: [{ userId: "a", shares: 1 }] }],
      { taxCents: 0, tipCents: 0, feesCents: 0 },
      [{ userId: "a", amountCents: 99 }],
    ),
  );
});

test("single payer: everyone pays the payer", () => {
  const r = settle(
    [
      { id: "1", priceCents: 2000, assignees: [{ userId: "a", shares: 1 }] },
      { id: "2", priceCents: 3000, assignees: [{ userId: "b", shares: 1 }] },
      { id: "3", priceCents: 5000, assignees: [{ userId: "c", shares: 1 }] },
    ],
    { taxCents: 1000, tipCents: 2000, feesCents: 0 },
    [{ userId: "a", amountCents: 13000 }],
  );
  assert.deepEqual(
    r.transfers.sort((x, y) => x.from.localeCompare(y.from)),
    [
      { from: "b", to: "a", amountCents: 3900 },
      { from: "c", to: "a", amountCents: 6500 },
    ],
  );
});

test("finds zero-sum subgroups that greedy would miss", () => {
  // Greedy (largest creditor <-> largest debtor) needs 4 payments here; the
  // optimum is 3 because {+5,-5} and {+3,+4,-7} settle independently (1 + 2).
  const net = new Map([
    ["a", 5], ["b", 3], ["c", 4],
    ["d", -5], ["e", -7],
  ]);
  const t = minimizeTransfers(net);
  assert.equal(t.length, 3);
  const after = new Map(net);
  for (const { from, to, amountCents } of t) {
    after.set(from, after.get(from)! + amountCents);
    after.set(to, after.get(to)! - amountCents);
  }
  for (const v of after.values()) assert.equal(v, 0);
});

test("randomised: settlement clears all balances in <= n-1 payments", () => {
  let seed = 42;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let trial = 0; trial < 200; trial++) {
    const n = 2 + Math.floor(rand() * 9);
    const vals = Array.from({ length: n - 1 }, () => Math.floor(rand() * 2000) - 1000);
    vals.push(-vals.reduce((a, b) => a + b, 0));
    const net = new Map(vals.map((v, i) => [`u${i}`, v]));
    const t = minimizeTransfers(net);
    const nonZero = vals.filter((v) => v !== 0).length;
    assert.ok(t.length <= Math.max(0, nonZero - 1));
    const after = new Map(net);
    for (const { from, to, amountCents } of t) {
      assert.ok(amountCents > 0);
      after.set(from, after.get(from)! + amountCents);
      after.set(to, after.get(to)! - amountCents);
    }
    for (const v of after.values()) assert.equal(v, 0);
  }
});

test("receipt lines keep their quantity so people can claim how many they had", () => {
  assert.equal(normalizeQuantity(3), 3);
  assert.equal(normalizeQuantity(1), 1);
  assert.equal(normalizeQuantity(1.5), 1); // 1.5 lb of something is one item
  assert.equal(normalizeQuantity(500), 1);
});

test("an item ordered several times splits by how many each person had", () => {
  // 3 martinis for $45: Bob had 2, Tim had 1.
  const martinis = { id: "m", priceCents: 4500, units: 3, assignees: [{ userId: "bob", shares: 2 }, { userId: "tim", shares: 1 }] };
  const shares = allocate([martinis], { taxCents: 0, tipCents: 0, feesCents: 0 });
  assert.equal(shares.find((s) => s.userId === "bob")!.subtotalCents, 3000);
  assert.equal(shares.find((s) => s.userId === "tim")!.subtotalCents, 1500);
  // Can't settle while one martini is unclaimed.
  assert.throws(
    () => allocate([{ ...martinis, assignees: [{ userId: "bob", shares: 2 }] }], { taxCents: 0, tipCents: 0, feesCents: 0 }),
    /2 of 3 claimed/,
  );
});
