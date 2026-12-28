/**
 * Pure bill-splitting math. All money is integer cents (USD) to avoid
 * floating-point drift. Every function here is deterministic and side-effect
 * free so it can be unit tested.
 */

export interface ItemInput {
  id: string;
  priceCents: number;
  /** Who is responsible for this item. `shares` lets one person take 2/3 of a shared dish, etc. */
  assignees: { userId: string; shares: number }[];
  /**
   * For an item ordered more than once (3 martinis), each assignee's `shares`
   * is how many they had, and the shares must add up to this number.
   */
  units?: number;
}

export interface Extras {
  taxCents: number;
  tipCents: number;
  /** Service charges, delivery fees, etc. Negative values model discounts. */
  feesCents: number;
}

export interface UserShare {
  userId: string;
  subtotalCents: number;
  taxCents: number;
  tipCents: number;
  feesCents: number;
  totalCents: number;
  /** subtotal / bill subtotal, 0..1 — the percentage used to allocate tax & tip. */
  percentage: number;
}

export interface Transfer {
  from: string;
  to: string;
  amountCents: number;
}

/**
 * Split `amount` into parts proportional to `weights`, guaranteeing the parts
 * sum exactly to `amount` (largest-remainder method). Ties are broken by
 * input order so results are stable.
 */
export function apportion(amount: number, weights: number[]): number[] {
  const total = weights.reduce((a, b) => a + b, 0);
  if (weights.length === 0) return [];
  if (total <= 0) {
    if (amount === 0) return weights.map(() => 0);
    throw new Error("Cannot apportion a non-zero amount across zero weight");
  }
  const sign = amount < 0 ? -1 : 1;
  const abs = Math.abs(amount);
  const exact = weights.map((w) => (abs * w) / total);
  const parts = exact.map(Math.floor);
  let leftover = abs - parts.reduce((a, b) => a + b, 0);
  const order = exact
    .map((x, i) => ({ i, rem: x - Math.floor(x) }))
    .sort((a, b) => b.rem - a.rem || a.i - b.i);
  for (let k = 0; leftover > 0; k++, leftover--) parts[order[k % order.length].i] += 1;
  return parts.map((p) => p * sign);
}

/**
 * Work out what each person consumed. Item prices are split among assignees
 * by shares; tax, tip and fees are then allocated in proportion to each
 * person's item subtotal.
 */
export function allocate(items: ItemInput[], extras: Extras): UserShare[] {
  const unassigned = items.filter((i) => i.assignees.length === 0);
  if (unassigned.length > 0) {
    throw new Error(`${unassigned.length} item(s) are not assigned yet`);
  }
  for (const i of items) {
    const claimed = i.assignees.reduce((a, x) => a + x.shares, 0);
    if (i.units && i.units > 1 && claimed !== i.units) {
      throw new Error(`Item ${i.id}: ${claimed} of ${i.units} claimed`);
    }
  }

  const subtotals = new Map<string, number>();
  for (const item of items) {
    const parts = apportion(
      item.priceCents,
      item.assignees.map((a) => a.shares),
    );
    item.assignees.forEach((a, idx) => {
      subtotals.set(a.userId, (subtotals.get(a.userId) ?? 0) + parts[idx]);
    });
  }

  const userIds = [...subtotals.keys()];
  const subs = userIds.map((u) => subtotals.get(u)!);
  const billSubtotal = subs.reduce((a, b) => a + b, 0);
  // If everything is free (subtotal 0) fall back to an even split of extras.
  const weights = billSubtotal > 0 ? subs.map((s) => Math.max(s, 0)) : subs.map(() => 1);

  const tax = apportion(extras.taxCents, weights);
  const tip = apportion(extras.tipCents, weights);
  const fees = apportion(extras.feesCents, weights);

  return userIds.map((userId, i) => ({
    userId,
    subtotalCents: subs[i],
    taxCents: tax[i],
    tipCents: tip[i],
    feesCents: fees[i],
    totalCents: subs[i] + tax[i] + tip[i] + fees[i],
    percentage: billSubtotal > 0 ? subs[i] / billSubtotal : 1 / userIds.length,
  }));
}

/** Net balance per user: positive = is owed money, negative = owes money. */
export function netBalances(
  shares: UserShare[],
  payments: { userId: string; amountCents: number }[],
): Map<string, number> {
  const owed = shares.reduce((a, s) => a + s.totalCents, 0);
  const paid = payments.reduce((a, p) => a + p.amountCents, 0);
  if (owed !== paid) {
    throw new Error(
      `Payments ($${(paid / 100).toFixed(2)}) must equal the bill total ($${(owed / 100).toFixed(2)})`,
    );
  }
  const net = new Map<string, number>();
  for (const s of shares) net.set(s.userId, (net.get(s.userId) ?? 0) - s.totalCents);
  for (const p of payments) net.set(p.userId, (net.get(p.userId) ?? 0) + p.amountCents);
  return net;
}

/** Greedy settle of a zero-sum group: biggest debtor pays biggest creditor. Uses <= n-1 transfers. */
function greedySettle(entries: [string, number][]): Transfer[] {
  const creditors = entries.filter(([, v]) => v > 0).map(([id, v]) => ({ id, v }));
  const debtors = entries.filter(([, v]) => v < 0).map(([id, v]) => ({ id, v: -v }));
  const transfers: Transfer[] = [];
  while (creditors.length && debtors.length) {
    creditors.sort((a, b) => b.v - a.v || a.id.localeCompare(b.id));
    debtors.sort((a, b) => b.v - a.v || a.id.localeCompare(b.id));
    const c = creditors[0];
    const d = debtors[0];
    const amt = Math.min(c.v, d.v);
    transfers.push({ from: d.id, to: c.id, amountCents: amt });
    c.v -= amt;
    d.v -= amt;
    if (c.v === 0) creditors.shift();
    if (d.v === 0) debtors.shift();
  }
  return transfers;
}

const EXACT_LIMIT = 18;

/**
 * Produce the minimum number of payments that settles all balances.
 *
 * Settling n non-zero balances never needs more than n-1 payments, and each
 * subset of people whose balances already sum to zero can be settled on its
 * own, saving one payment. So the optimum is n - (max number of disjoint
 * zero-sum groups). We find that exactly with a bitmask DP for up to 18
 * people with non-zero balances, and fall back to greedy beyond that.
 */
export function minimizeTransfers(net: Map<string, number>): Transfer[] {
  const entries = [...net.entries()].filter(([, v]) => v !== 0);
  const n = entries.length;
  if (n === 0) return [];
  if (n > EXACT_LIMIT) return greedySettle(entries);

  const size = 1 << n;
  const sum = new Int32Array(size);
  const dp = new Int8Array(size);
  for (let mask = 1; mask < size; mask++) {
    const low = mask & -mask;
    const i = 31 - Math.clz32(low);
    sum[mask] = sum[mask ^ low] + entries[i][1];
    let best = 0;
    for (let j = 0; j < n; j++) {
      if (mask & (1 << j)) best = Math.max(best, dp[mask ^ (1 << j)]);
    }
    dp[mask] = best + (sum[mask] === 0 ? 1 : 0);
  }

  // Walk back from the full set, cutting a group each time we pass a zero-sum mask.
  const groups: number[][] = [];
  let mask = size - 1;
  let current: number[] = [];
  while (mask) {
    const bonus = sum[mask] === 0 ? 1 : 0;
    if (bonus && current.length) {
      groups.push(current);
      current = [];
    }
    for (let j = 0; j < n; j++) {
      if (mask & (1 << j) && dp[mask ^ (1 << j)] + bonus === dp[mask]) {
        current.push(j);
        mask ^= 1 << j;
        break;
      }
    }
  }
  if (current.length) groups.push(current);

  return groups.flatMap((g) => greedySettle(g.map((idx) => entries[idx])));
}

/** Full pipeline from items + payments to the list of payments to make. */
export function settle(
  items: ItemInput[],
  extras: Extras,
  payments: { userId: string; amountCents: number }[],
): { shares: UserShare[]; balances: Record<string, number>; transfers: Transfer[] } {
  const shares = allocate(items, extras);
  const net = netBalances(shares, payments);
  return {
    shares,
    balances: Object.fromEntries(net),
    transfers: minimizeTransfers(net),
  };
}
