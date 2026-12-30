import express, { type NextFunction, type Request, type Response } from "express";
import { randomBytes, randomInt } from "node:crypto";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { db, findUserBy, getUser, insertUser, newId, readUser, tx, updateUser, type StoredUser, type UserRow } from "./db.ts";
import { blindIndex, decrypt, encryptBytes, hashToken } from "./pii.ts";
import { channelFor, isDevDelivery, notifyUser, sendEmail, sendSms, smsEnabled } from "./notify.ts";
import { RateLimiter } from "./rateLimit.ts";

/** Ways to pay. Same list as the app's quick pay (app/src/quickPay.ts). */
const PAY_METHODS = ["venmo", "paypal", "cashapp", "apple", "cash"] as const;
import { assistantErrors, registerAssistant, type AssistantOptions } from "./assistant.ts";
import { onePreferred, type Method } from "../../app/src/quickPay.ts";
import { createPayLink, expiredPage, lookupPayLink, PAGE_HEADERS, renderPayPage } from "./payPage.ts";
import { parseReceiptImage, receiptTitle } from "./receipt.ts";
import { allocate, minimizeTransfers, netBalances, type ItemInput, type Transfer } from "./split.ts";

// ---------------------------------------------------------------- helpers

export class HttpError extends Error {
  constructor(public status: number, message: string, public data?: Record<string, unknown>) {
    super(message);
  }
}

const APP_URL = () => process.env.APP_DOWNLOAD_URL ?? "https://example.com/splitbill";
const UPLOAD_DIR = process.env.UPLOAD_DIR ?? "uploads";
const money = (c: number) => `$${(c / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;

export function normalizeEmail(e: string): string {
  const v = e.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new HttpError(400, `Invalid email: ${e}`);
  return v;
}

/** US-centric E.164 normalisation: (415) 555-0100 -> +14155550100 */
export function normalizePhone(p: string): string {
  const digits = p.replace(/\D/g, "");
  if (p.trim().startsWith("+") && digits.length >= 8) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  throw new HttpError(400, `Invalid phone number: ${p}`);
}

const isEmail = (s: string) => s.includes("@");
const normalizeContact = (s: string) => (isEmail(s) ? normalizeEmail(s) : normalizePhone(s));

const findUserByContact = (contact: string) => findUserBy(isEmail(contact) ? "email" : "phone", contact);

const displayName = (u: UserRow) => u.name || u.email || u.phone || "Someone";

function publicUser(u: UserRow) {
  return {
    id: u.id,
    name: displayName(u),
    email: u.email,
    phone: u.phone,
    registered: !!u.registered,
    // So other people on the trip can pay this person.
    venmoUsername: u.venmo_username,
    paypalUsername: u.paypal_username,
    // How they like to pay and get paid, so the app can pick a way for each payment.
    payPrefs: u.pay_prefs,
  };
}

/** Was this person on this bill (one of the people who can be assigned items)? */
const isMember = (billId: string, userId: string) =>
  !!db.prepare("SELECT 1 FROM members WHERE transaction_id = ? AND user_id = ?").get(billId, userId);

const isTripMember = (tripId: string, userId: string) =>
  !!db.prepare("SELECT 1 FROM trip_members WHERE trip_id = ? AND user_id = ?").get(tripId, userId);

/** Move everything that belongs to `drop` onto `keep`, then delete `drop`. */
function mergeUsers(keepId: string, dropId: string) {
  const trips = db.prepare("SELECT trip_id FROM trip_members WHERE user_id = ?").all(dropId) as unknown as { trip_id: string }[];
  for (const { trip_id } of trips) {
    db.prepare("INSERT OR IGNORE INTO trip_members (trip_id, user_id, invited_by) VALUES (?, ?, NULL)").run(trip_id, keepId);
  }
  db.prepare("DELETE FROM trip_members WHERE user_id = ?").run(dropId);
  for (const col of ["from_id", "to_id", "created_by"]) {
    db.prepare(`UPDATE payments SET ${col} = ? WHERE ${col} = ?`).run(keepId, dropId);
  }
  db.prepare("UPDATE trip_members SET invited_by = ? WHERE invited_by = ?").run(keepId, dropId);
  db.prepare("UPDATE assistant_activity SET user_id = ? WHERE user_id = ?").run(keepId, dropId);
  db.prepare("UPDATE pay_links SET user_id = ? WHERE user_id = ?").run(keepId, dropId);
  // Shared homes: membership, who pays each monthly bill, and the user ids inside uneven splits.
  const homes = db.prepare("SELECT household_id FROM household_members WHERE user_id = ?").all(dropId) as unknown as {
    household_id: string;
  }[];
  for (const { household_id } of homes) {
    db.prepare("INSERT OR IGNORE INTO household_members (household_id, user_id, invited_by) VALUES (?, ?, NULL)").run(household_id, keepId);
  }
  db.prepare("DELETE FROM household_members WHERE user_id = ?").run(dropId);
  db.prepare("UPDATE household_members SET invited_by = ? WHERE invited_by = ?").run(keepId, dropId);
  db.prepare("UPDATE households SET coordinator_id = ? WHERE coordinator_id = ?").run(keepId, dropId);
  for (const col of ["paid_by", "created_by"]) {
    db.prepare(`UPDATE recurring_expenses SET ${col} = ? WHERE ${col} = ?`).run(keepId, dropId);
  }
  const split = db.prepare("SELECT id, shares_json FROM recurring_expenses WHERE shares_json LIKE ?").all(`%${dropId}%`) as unknown as {
    id: string;
    shares_json: string;
  }[];
  for (const r of split) {
    const merged = new Map<string, number>();
    for (const x of JSON.parse(r.shares_json) as { userId: string; count: number }[]) {
      const id = x.userId === dropId ? keepId : x.userId;
      merged.set(id, (merged.get(id) ?? 0) + x.count);
    }
    const next = [...merged].map(([userId, count]) => ({ userId, count }));
    db.prepare("UPDATE recurring_expenses SET shares_json = ? WHERE id = ?").run(JSON.stringify(next), r.id);
  }
  const memberships = db.prepare("SELECT transaction_id FROM members WHERE user_id = ?").all(dropId) as unknown as {
    transaction_id: string;
  }[];
  for (const { transaction_id } of memberships) {
    db.prepare("INSERT OR IGNORE INTO members (transaction_id, user_id, invited_by) VALUES (?, ?, NULL)").run(
      transaction_id,
      keepId,
    );
  }
  db.prepare("DELETE FROM members WHERE user_id = ?").run(dropId);
  db.prepare(
    `UPDATE item_assignments SET user_id = ? WHERE user_id = ?
     AND item_id NOT IN (SELECT item_id FROM item_assignments WHERE user_id = ?)`,
  ).run(keepId, dropId, keepId);
  db.prepare("DELETE FROM item_assignments WHERE user_id = ?").run(dropId);
  db.prepare(
    `UPDATE payers SET user_id = ? WHERE user_id = ?
     AND transaction_id NOT IN (SELECT transaction_id FROM payers WHERE user_id = ?)`,
  ).run(keepId, dropId, keepId);
  db.prepare("DELETE FROM payers WHERE user_id = ?").run(dropId);
  db.prepare("UPDATE members SET invited_by = ? WHERE invited_by = ?").run(keepId, dropId);
  db.prepare("UPDATE item_assignments SET assigned_by = ? WHERE assigned_by = ?").run(keepId, dropId);
  db.prepare("DELETE FROM users WHERE id = ?").run(dropId);
}

// ---------------------------------------------------------------- auth

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user: UserRow;
    }
  }
}

function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = req.header("authorization")?.replace(/^Bearer /, "");
  const row = token
    ? (db.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?").get(hashToken(token)) as unknown as
        | StoredUser
        | undefined)
    : undefined;
  if (!row) throw new HttpError(401, "Not signed in");
  req.user = readUser(row);
  next();
}

interface TripRow {
  id: string;
  title: string;
  currency: string;
  status: string;
  coordinator_id: string;
  created_at: string;
  settled_at: string | null;
  settlement_json: string | null;
  settle_round: number;
  /** 'trip', or 'month': one month of a shared home. */
  kind: string;
  household_id: string | null;
  period: string | null;
}

interface BillRow {
  id: string;
  trip_id: string;
  title: string;
  currency: string;
  coordinator_id: string;
  created_at: string;
  recurring_id: string | null;
}

function requireTripMember(tripId: string, userId: string) {
  const t = db.prepare("SELECT * FROM trips WHERE id = ?").get(tripId) as unknown as TripRow | undefined;
  if (!t) throw new HttpError(404, "Trip not found");
  if (!isTripMember(tripId, userId)) throw new HttpError(403, t.kind === "bill" ? "You are not on this bill" : "You are not on this trip");
  return t;
}

const settledMessage = (t: TripRow) =>
  t.kind === "bill" ? "This bill is settled. Reopen it to make changes." : "This trip is settled. Reopen it to make changes.";

function requireOpenTrip(tripId: string, userId: string) {
  const t = requireTripMember(tripId, userId);
  if (t.status !== "open") throw new HttpError(409, settledMessage(t));
  return t;
}

/** Receipt photos are removed from disk along with their bill. */
function deleteReceiptFiles(billId: string) {
  const rows = db.prepare("SELECT image_path FROM receipts WHERE transaction_id = ? AND image_path IS NOT NULL").all(billId) as unknown as {
    image_path: string;
  }[];
  for (const r of rows) rmSync(r.image_path, { force: true });
}

/** A standalone bill is a trip of kind 'bill' that holds exactly that one bill. */
function requireTripForMoreBills(tripId: string, userId: string) {
  const t = requireOpenTrip(tripId, userId);
  if (t.kind === "bill") throw new HttpError(400, "This is a single bill. Start a trip to keep several bills together.");
  return t;
}

/** A standalone bill's name is also its trip's name (shown in lists and settle-up messages). */
function syncSingleBillTitle(billId: string) {
  db.prepare(
    `UPDATE trips SET title = (SELECT title FROM transactions WHERE id = ?)
     WHERE kind = 'bill' AND id = (SELECT trip_id FROM transactions WHERE id = ?)`,
  ).run(billId, billId);
}

/** Anyone on the trip can see (and help fill in) any of its bills. */
function requireMember(billId: string, userId: string) {
  const b = db.prepare("SELECT * FROM transactions WHERE id = ?").get(billId) as unknown as BillRow | undefined;
  if (!b) throw new HttpError(404, "Bill not found");
  const trip = requireTripMember(b.trip_id, userId);
  return { ...b, trip };
}

function requireOpen(billId: string, userId: string) {
  const b = requireMember(billId, userId);
  if (b.trip.status !== "open") throw new HttpError(409, settledMessage(b.trip));
  return b;
}

function itemTransaction(itemId: string): string {
  const row = db.prepare("SELECT transaction_id FROM items WHERE id = ?").get(itemId) as unknown as
    | { transaction_id: string }
    | undefined;
  if (!row) throw new HttpError(404, "Item not found");
  return row.transaction_id;
}

function getItem(itemId: string) {
  const row = db.prepare("SELECT id, quantity, shared_by_all FROM items WHERE id = ?").get(itemId) as unknown as
    | { id: string; quantity: number; shared_by_all: number }
    | undefined;
  if (!row) throw new HttpError(404, "Item not found");
  return row;
}

function claimedUnits(itemId: string): number {
  return (
    db.prepare("SELECT COALESCE(SUM(shares), 0) AS n FROM item_assignments WHERE item_id = ?").get(itemId) as unknown as {
      n: number;
    }
  ).n;
}

const Quantity = z.number().int().min(1).max(99).default(1);

function receiptTransaction(receiptId: string): string {
  const row = db.prepare("SELECT transaction_id FROM receipts WHERE id = ?").get(receiptId) as unknown as
    | { transaction_id: string }
    | undefined;
  if (!row) throw new HttpError(404, "Receipt not found");
  return row.transaction_id;
}

// ---------------------------------------------------------------- transaction view

type ItemStatus = "assigned" | "partial" | "unassigned";
type BillStep = "add_receipt" | "assign_items" | "enter_payers" | "complete";

const memberRows = (sql: string, id: string) =>
  (db.prepare(sql).all(id) as unknown as (StoredUser & { invited_by: string | null })[]).map(readUser);

/** Everything about one bill, with its split worked out once it is complete. No access check. */
function billData(billId: string) {
  const bill = db.prepare("SELECT * FROM transactions WHERE id = ?").get(billId) as unknown as BillRow;
  const members = memberRows(
    `SELECT u.*, m.invited_by FROM members m JOIN users u ON u.id = m.user_id
     WHERE m.transaction_id = ? ORDER BY m.joined_at, m.rowid`,
    billId,
  ).map((u) => ({ ...publicUser(u), invitedBy: u.invited_by, isCoordinator: u.id === bill.coordinator_id }));
  // Payers can be anyone on the trip, so names come from the trip.
  const nameOf = new Map(
    memberRows(`SELECT u.*, NULL AS invited_by FROM trip_members tm JOIN users u ON u.id = tm.user_id WHERE tm.trip_id = ?`, bill.trip_id).map(
      (u) => [u.id, displayName(u)],
    ),
  );

  const receipts = db
    .prepare(
      `SELECT id, merchant, uploaded_by AS uploadedBy, tax_cents AS taxCents, tip_cents AS tipCents,
              fees_cents AS feesCents, printed_total_cents AS printedTotalCents, created_at AS createdAt
       FROM receipts WHERE transaction_id = ? ORDER BY created_at, rowid`,
    )
    .all(billId) as unknown as { id: string; merchant: string | null; taxCents: number; tipCents: number; feesCents: number }[];

  const itemRows = db
    .prepare(
      `SELECT id, receipt_id AS receiptId, description, price_cents AS priceCents, quantity, shared_by_all AS sharedByAll
       FROM items WHERE transaction_id = ? ORDER BY position, rowid`,
    )
    .all(billId) as unknown as {
    id: string;
    receiptId: string | null;
    description: string;
    priceCents: number;
    quantity: number;
    sharedByAll: number;
  }[];
  const assignRows = db
    .prepare(
      `SELECT a.item_id, a.user_id, a.shares FROM item_assignments a
       JOIN items i ON i.id = a.item_id WHERE i.transaction_id = ? ORDER BY a.rowid`,
    )
    .all(billId) as unknown as { item_id: string; user_id: string; shares: number }[];

  const items = itemRows.map((it) => {
    const sharedByAll = !!it.sharedByAll;
    // "Shared by everyone" means everyone on this bill, including people added to it later.
    const assignees = sharedByAll
      ? members.map((m) => ({ userId: m.id, name: m.name, shares: 1 }))
      : assignRows
          .filter((a) => a.item_id === it.id)
          .map((a) => ({ userId: a.user_id, name: nameOf.get(a.user_id) ?? "?", shares: a.shares }));
    const claimedUnits = sharedByAll ? it.quantity : assignees.reduce((a, x) => a + x.shares, 0);
    const status: ItemStatus =
      assignees.length === 0 ? "unassigned" : it.quantity > 1 && claimedUnits < it.quantity ? "partial" : "assigned";
    return { ...it, sharedByAll, claimedUnits, assignees, status };
  });

  const payers = (
    db
      .prepare("SELECT user_id AS userId, amount_cents AS amountCents FROM payers WHERE transaction_id = ?")
      .all(billId) as unknown as { userId: string; amountCents: number }[]
  ).map((p) => ({ ...p, name: nameOf.get(p.userId) ?? "?" }));

  const extras = receipts.reduce(
    (acc, r) => ({ taxCents: acc.taxCents + r.taxCents, tipCents: acc.tipCents + r.tipCents, feesCents: acc.feesCents + r.feesCents }),
    { taxCents: 0, tipCents: 0, feesCents: 0 },
  );
  const subtotalCents = items.reduce((a, i) => a + i.priceCents, 0);
  const totalCents = subtotalCents + extras.taxCents + extras.tipCents + extras.feesCents;
  const paidCents = payers.reduce((a, p) => a + p.amountCents, 0);
  const unassignedCount = items.filter((i) => i.status !== "assigned").length;

  let step: BillStep;
  if (items.length === 0) step = "add_receipt";
  else if (unassignedCount > 0) step = "assign_items";
  else if (payers.length === 0 || paidCents !== totalCents) step = "enter_payers";
  else step = "complete";

  // Each person's share of this bill and how far up/down it leaves them. Nobody pays
  // anybody per bill: these balances are added up across the trip and settled at the end.
  let split: {
    shares: (ReturnType<typeof allocate>[number] & { name: string })[];
    balances: { userId: string; name: string; cents: number }[];
  } | null = null;
  if (step === "complete") {
    const input: ItemInput[] = items.map((i) => ({
      id: i.id,
      priceCents: i.priceCents,
      assignees: i.assignees,
      units: i.sharedByAll ? undefined : i.quantity,
    }));
    const shares = allocate(input, extras);
    const net = netBalances(shares, payers);
    split = {
      shares: shares.map((x) => ({ ...x, name: nameOf.get(x.userId) ?? "?" })),
      balances: [...net].map(([userId, cents]) => ({ userId, name: nameOf.get(userId) ?? "?", cents })),
    };
  }

  return {
    bill,
    members,
    receipts,
    items,
    payers,
    step,
    split,
    net: split ? new Map(split.balances.map((b) => [b.userId, b.cents])) : null,
    totals: { subtotalCents, ...extras, totalCents, paidCents, unassignedCount },
  };
}

export function billView(billId: string, viewerId: string) {
  const { trip } = requireMember(billId, viewerId);
  const d = billData(billId);
  return {
    id: d.bill.id,
    tripId: trip.id,
    tripTitle: trip.title,
    tripStatus: trip.status,
    /** 'bill' for a standalone bill (no trip around it), else 'trip' or 'month'. */
    tripKind: trip.kind,
    title: d.bill.title,
    currency: d.bill.currency,
    addedBy: d.bill.coordinator_id,
    createdAt: d.bill.created_at,
    step: d.step,
    members: d.members,
    // Everyone on the trip, for choosing who was there and who paid.
    tripMembers: tripMembers(trip.id),
    receipts: d.receipts,
    items: d.items,
    payers: d.payers,
    totals: d.totals,
    split: d.split,
  };
}

function tripMembers(tripId: string) {
  const t = db.prepare("SELECT coordinator_id FROM trips WHERE id = ?").get(tripId) as unknown as { coordinator_id: string };
  return memberRows(
    `SELECT u.*, tm.invited_by FROM trip_members tm JOIN users u ON u.id = tm.user_id
     WHERE tm.trip_id = ? ORDER BY tm.joined_at, tm.rowid`,
    tripId,
  ).map((u) => ({ ...publicUser(u), invitedBy: u.invited_by, isCoordinator: u.id === t.coordinator_id }));
}

type TripTransfer = Transfer & { fromName: string; toName: string };
type TripPerson = {
  userId: string;
  name: string;
  spentCents: number;
  paidCents: number;
  /** Paid to or received from friends directly (outside the bills). */
  sentCents: number;
  receivedCents: number;
  balanceCents: number;
};

interface PaymentRow {
  id: string;
  from_id: string;
  to_id: string;
  amount_cents: number;
  settle_round: number | null;
  created_by: string;
  created_at: string;
  method?: string | null;
}
const tripPayments = (tripId: string) =>
  db.prepare("SELECT * FROM payments WHERE trip_id = ? ORDER BY created_at, rowid").all(tripId) as unknown as PaymentRow[];
type TripStep = "add_bills" | "in_progress" | "ready" | "settled";

/** Add up every complete bill on the trip: what each person spent, paid, and is up or down. */
function tripTally(tripId: string) {
  const members = tripMembers(tripId);
  const billIds = (
    db.prepare("SELECT id FROM transactions WHERE trip_id = ? ORDER BY created_at, rowid").all(tripId) as unknown as { id: string }[]
  ).map((r) => r.id);
  const bills = billIds.map(billData);

  const people = new Map<string, TripPerson>(
    members.map((m) => [m.id, { userId: m.id, name: m.name, spentCents: 0, paidCents: 0, sentCents: 0, receivedCents: 0, balanceCents: 0 }]),
  );
  for (const b of bills) {
    if (!b.split) continue;
    for (const sh of b.split.shares) people.get(sh.userId)!.spentCents += sh.totalCents;
    for (const p of b.payers) people.get(p.userId)!.paidCents += p.amountCents;
    for (const [userId, cents] of b.net!) people.get(userId)!.balanceCents += cents;
  }
  // Paying a friend back moves both of you toward even.
  const payments = tripPayments(tripId);
  for (const p of payments) {
    const from = people.get(p.from_id);
    const to = people.get(p.to_id);
    if (!from || !to) continue;
    from.sentCents += p.amount_cents;
    from.balanceCents += p.amount_cents;
    to.receivedCents += p.amount_cents;
    to.balanceCents -= p.amount_cents;
  }
  return { members, bills, payments, people: [...people.values()] };
}

function computeTripSettlement(people: TripPerson[]): TripTransfer[] {
  const name = new Map(people.map((p) => [p.userId, p.name]));
  const transfers = minimizeTransfers(new Map(people.map((p) => [p.userId, p.balanceCents])));
  return transfers.map((t) => ({ ...t, fromName: name.get(t.from) ?? "?", toName: name.get(t.to) ?? "?" }));
}

export function tripView(tripId: string, viewerId: string) {
  const trip = requireTripMember(tripId, viewerId);
  const { members, bills, payments, people } = tripTally(tripId);
  const incompleteCount = bills.filter((b) => b.step !== "complete").length;
  const due = trip.kind === "month" ? recurringDue(tripId) : [];

  let step: TripStep;
  if (trip.status === "settled") step = "settled";
  else if (bills.length === 0 && due.length === 0) step = "add_bills";
  else if (incompleteCount > 0 || due.length > 0) step = "in_progress";
  else step = "ready";

  // The saved settlement holds only ids and amounts (names are personal data); add names back here.
  const nameOf = new Map(members.map((m) => [m.id, m.name]));
  const saved = trip.settlement_json
    ? (JSON.parse(trip.settlement_json) as { people: Omit<TripPerson, "name">[]; transfers: Transfer[] })
    : null;
  const stored = saved && {
    people: saved.people.map((p) => ({ ...p, name: nameOf.get(p.userId) ?? "?" })),
    transfers: saved.transfers.map((t) => ({ ...t, fromName: nameOf.get(t.from) ?? "?", toName: nameOf.get(t.to) ?? "?" })),
  };
  // Older saved settlements predate direct payments.
  const finalPeople = (stored?.people ?? people).map((p) => ({ ...p, sentCents: p.sentCents ?? 0, receivedCents: p.receivedCents ?? 0 }));
  const settled = trip.status === "settled";
  // Payments marked against this settle-up, by who → whom.
  const markedNow = new Map(
    payments
      .filter((p) => settled && p.settle_round === trip.settle_round)
      .map((p) => [`${p.from_id}>${p.to_id}`, p] as const),
  );
  const transfers = (stored?.transfers ?? (step === "ready" ? computeTripSettlement(people) : null)) as TripTransfer[] | null;
  const withPaid = transfers?.map((x) => {
    const p = markedNow.get(`${x.from}>${x.to}`);
    return { ...x, paid: p ? { paymentId: p.id, markedBy: p.created_by, at: p.created_at, method: p.method ?? null } : null };
  });
  return {
    id: trip.id,
    title: trip.title,
    status: trip.status,
    currency: trip.currency,
    coordinatorId: trip.coordinator_id,
    createdAt: trip.created_at,
    settledAt: trip.settled_at,
    step,
    kind: trip.kind as "trip" | "month" | "bill",
    // For one month of a shared home.
    household: trip.household_id
      ? {
          id: trip.household_id,
          title: (db.prepare("SELECT title FROM households WHERE id = ?").get(trip.household_id) as unknown as { title: string }).title,
        }
      : null,
    period: trip.period,
    periodLabel: trip.period ? monthLabel(trip.period) : null,
    recurringDue: due,
    members,
    bills: bills.map((b) => ({
      id: b.bill.id,
      title: b.bill.title,
      createdAt: b.bill.created_at,
      addedBy: b.bill.coordinator_id,
      step: b.step,
      totalCents: b.totals.totalCents,
      peopleCount: b.members.length,
      itemCount: b.items.length,
      unassignedCount: b.totals.unassignedCount,
      payers: b.payers,
      recurring: !!b.bill.recurring_id,
      myShareCents: b.split?.shares.find((x) => x.userId === viewerId)?.totalCents ?? (b.split ? 0 : null),
    })),
    incompleteCount,
    // What was changed by voice (AI version), newest first, so everyone on the trip can see it.
    voiceActivity: (
      db
        .prepare("SELECT user_id, summary, created_at FROM assistant_activity WHERE trip_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 10")
        .all(tripId) as unknown as { user_id: string; summary: string; created_at: string }[]
    ).map((a) => ({
      userId: a.user_id,
      name: nameOf.get(a.user_id) ?? "Someone",
      summary: decrypt(a.summary, "assistant_activity.summary"),
      createdAt: a.created_at,
    })),
    // Running totals from the complete bills so far (frozen once the trip is settled).
    people: finalPeople,
    totalSpentCents: finalPeople.reduce((a, p) => a + p.spentCents, 0),
    // Payments to make: final once settled, a preview while every bill is complete.
    transfers: withPaid ?? null,
    allPaid: settled && !!withPaid && withPaid.every((x) => x.paid),
    // Money friends paid each other directly, counted in the balances above (not the settle-up ones).
    payments: payments
      .filter((p) => !(settled && p.settle_round === trip.settle_round))
      .map((p) => ({
        id: p.id,
        from: p.from_id,
        fromName: nameOf.get(p.from_id) ?? "?",
        to: p.to_id,
        toName: nameOf.get(p.to_id) ?? "?",
        amountCents: p.amount_cents,
        createdBy: p.created_by,
        createdAt: p.created_at,
      })),
  };
}

// ---------------------------------------------------------------- invites

/**
 * Currencies a trip or bill can use. Only USD for now. Placeholder for later: let a bill be
 * paid in another currency, store the exchange rate on the bill, and convert each bill's
 * balances into the trip's currency in tripTally() before netting.
 */
const CURRENCIES = ["USD"] as const;
const Currency = z
  .string()
  .default("USD")
  .refine((c) => (CURRENCIES as readonly string[]).includes(c), "Only USD is supported for now");

const ContactSchema = z
  .object({ name: z.string().trim().max(80).optional(), email: z.string().optional(), phone: z.string().optional() })
  .refine((c) => c.email || c.phone, "Each invitee needs an email or a phone number");

/**
 * While texts are off (email-only mode), someone invited by phone alone couldn't be told.
 * Checked before anything is saved, so a failed invite leaves nothing half-done.
 */
function requireReachable(contacts: z.infer<typeof ContactSchema>[]) {
  if (smsEnabled()) return;
  for (const c of contacts) {
    if (c.email) continue;
    const existing = c.phone ? findUserBy("phone", normalizePhone(c.phone)) : null;
    if (existing?.email) continue;
    throw new HttpError(
      400,
      `Invites by text aren't turned on yet. Add an email address for ${c.name?.trim() || c.phone || "this person"}.`,
    );
  }
}

/** The account for an invited email/phone: an existing one, or a pending invitee created now. */
function findOrCreateInvitee(c: z.infer<typeof ContactSchema>): UserRow {
  const email = c.email ? normalizeEmail(c.email) : null;
  const phone = c.phone ? normalizePhone(c.phone) : null;
  let user = findUserBy("email", email) ?? findUserBy("phone", phone);
  if (!user) {
    user = getUser(insertUser({ name: c.name ?? "", email, phone, registered: false }))!;
  } else if (!user.registered) {
    // Fill in anything we learned about a pending invitee (unless another account already has it).
    const uid = user.id;
    const free = (field: "email" | "phone", v: string | null) => !!v && !findUserBy(field, v);
    updateUser(uid, {
      name: user.name || c.name || undefined,
      email: user.email ? undefined : free("email", email) ? email : undefined,
      phone: user.phone ? undefined : free("phone", phone) ? phone : undefined,
    });
    user = getUser(uid)!;
  }
  return user;
}

async function inviteToTrip(tripId: string, inviter: UserRow, contacts: z.infer<typeof ContactSchema>[]) {
  requireReachable(contacts);
  if (requireTripMember(tripId, inviter.id).kind === "month") throw new HttpError(400, "Invite roommates to the home, not to one month");
  const t = requireOpenTrip(tripId, inviter.id);
  const toNotify: UserRow[] = [];

  tx(() => {
    for (const c of contacts) {
      const user = findOrCreateInvitee(c);
      const added = db
        .prepare("INSERT OR IGNORE INTO trip_members (trip_id, user_id, invited_by) VALUES (?, ?, ?)")
        .run(tripId, user.id, inviter.id);
      if (added.changes) toNotify.push(user);
      // A standalone bill's people are everyone on it.
      if (t.kind === "bill") {
        db.prepare(
          "INSERT OR IGNORE INTO members (transaction_id, user_id, invited_by) SELECT id, ?, ? FROM transactions WHERE trip_id = ?",
        ).run(user.id, inviter.id, tripId);
      }
    }
  });

  for (const u of toNotify) {
    const what = t.kind === "bill" ? `the bill "${t.title}"` : `the trip "${t.title}"`;
    const body = u.registered
      ? `${displayName(inviter)} added you to ${what} on SplitBill. Open the app to see ${t.kind === "bill" ? "it" : "the bills"}.`
      : `${displayName(inviter)} invited you to split ${what} on SplitBill. Download the app and sign up with this ${
          channelFor(u) === "sms" ? "phone number" : "email"
        } to join: ${APP_URL()}`;
    await notifyUser(u, `You're invited to "${t.title}"`, body);
  }
}

/** People on a bill must be on the trip. Defaults to everyone on the trip. */
function resolveBillPeople(tripId: string, userIds: string[] | undefined): string[] {
  const ids = userIds?.length ? [...new Set(userIds)] : tripMembers(tripId).map((m) => m.id);
  for (const id of ids) if (!isTripMember(tripId, id)) throw new HttpError(400, "Everyone on a bill must be on the trip");
  return ids;
}

function createBill(tripId: string, title: string, addedBy: string, people: string[]) {
  const id = newId();
  db.prepare("INSERT INTO transactions (id, trip_id, title, coordinator_id) VALUES (?, ?, ?, ?)").run(id, tripId, title, addedBy);
  for (const uid of people) {
    db.prepare("INSERT INTO members (transaction_id, user_id, invited_by) VALUES (?, ?, ?)").run(id, uid, addedBy);
  }
  return id;
}

function insertItems(
  transactionId: string,
  receiptId: string | null,
  items: { description: string; priceCents: number; quantity?: number }[],
) {
  const start =
    (db.prepare("SELECT COALESCE(MAX(position), -1) AS p FROM items WHERE transaction_id = ?").get(transactionId) as unknown as {
      p: number;
    }).p + 1;
  items.forEach((it, i) => {
    db.prepare(
      "INSERT INTO items (id, transaction_id, receipt_id, description, price_cents, quantity, position) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(newId(), transactionId, receiptId, it.description, it.priceCents, it.quantity ?? 1, start + i);
  });
}

/**
 * One amount, one payer, no itemised receipt. Split evenly among `people`, or by `counts`
 * (nights stayed, or rent shares). Returns the new bill's id. Call inside tx().
 */
function addQuickExpense(
  tripId: string,
  e: { title: string; amountCents: number; paidBy: string; people?: string[]; counts?: { userId: string; count: number }[] },
  addedBy: string,
  recurringId: string | null = null,
) {
  if (!isTripMember(tripId, e.paidBy)) throw new HttpError(400, "The payer must be in the group");
  const counts = e.counts?.filter((c) => c.count > 0);
  if (e.counts && !counts?.length) throw new HttpError(400, "At least one person needs a count above zero");
  const people = resolveBillPeople(tripId, counts ? counts.map((c) => c.userId) : e.people);
  const billId = createBill(tripId, e.title, addedBy, people);
  if (recurringId) db.prepare("UPDATE transactions SET recurring_id = ? WHERE id = ?").run(recurringId, billId);
  const receiptId = newId();
  db.prepare("INSERT INTO receipts (id, transaction_id, uploaded_by, merchant) VALUES (?, ?, ?, NULL)").run(receiptId, billId, addedBy);
  insertItems(billId, receiptId, [{ description: e.title, priceCents: e.amountCents }]);
  const itemId = (db.prepare("SELECT id FROM items WHERE transaction_id = ?").get(billId) as unknown as { id: string }).id;
  if (counts) {
    // Weighted split: each person's share of the item is their count (nights, days, rent shares...).
    for (const c of counts) {
      db.prepare("INSERT INTO item_assignments (item_id, user_id, shares, assigned_by) VALUES (?, ?, ?, ?)").run(
        itemId,
        c.userId,
        c.count,
        addedBy,
      );
    }
  } else {
    db.prepare("UPDATE items SET shared_by_all = 1 WHERE id = ?").run(itemId);
  }
  db.prepare("INSERT INTO payers (transaction_id, user_id, amount_cents) VALUES (?, ?, ?)").run(billId, e.paidBy, e.amountCents);
  return billId;
}

// ---------------------------------------------------------------- shared homes

interface HouseholdRow {
  id: string;
  title: string;
  coordinator_id: string;
  currency: string;
  created_at: string;
}
interface RecurringRow {
  id: string;
  household_id: string;
  title: string;
  amount_cents: number | null;
  paid_by: string;
  shares_json: string | null;
  active: number;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthLabel = (period: string) => `${MONTHS[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;
/** The current calendar month, YYYY-MM (UTC). */
const currentPeriod = () => new Date().toISOString().slice(0, 7);
const Period = z.string().regex(/^(20\d\d)-(0[1-9]|1[0-2])$/, "Month must look like 2026-12");

function requireHouseholdMember(householdId: string, userId: string) {
  const h = db.prepare("SELECT * FROM households WHERE id = ?").get(householdId) as unknown as HouseholdRow | undefined;
  if (!h) throw new HttpError(404, "Home not found");
  if (!db.prepare("SELECT 1 FROM household_members WHERE household_id = ? AND user_id = ?").get(householdId, userId)) {
    throw new HttpError(403, "You're not part of this home");
  }
  return h;
}

function householdMembers(householdId: string) {
  const h = db.prepare("SELECT coordinator_id FROM households WHERE id = ?").get(householdId) as unknown as { coordinator_id: string };
  return memberRows(
    `SELECT u.*, hm.invited_by FROM household_members hm JOIN users u ON u.id = hm.user_id
     WHERE hm.household_id = ? ORDER BY hm.joined_at, hm.rowid`,
    householdId,
  ).map((u) => ({ ...publicUser(u), invitedBy: u.invited_by, isCoordinator: u.id === h.coordinator_id }));
}

const recurringShares = (r: RecurringRow) => (r.shares_json ? (JSON.parse(r.shares_json) as { userId: string; count: number }[]) : null);

/** Put one recurring bill into one month: added now if the amount is fixed, otherwise waiting for this month's amount. */
function applyRecurring(tripId: string, r: RecurringRow, actorId: string) {
  if (db.prepare("SELECT 1 FROM recurring_instances WHERE trip_id = ? AND recurring_id = ?").get(tripId, r.id)) return;
  if (r.amount_cents === null) {
    db.prepare("INSERT INTO recurring_instances (trip_id, recurring_id, status) VALUES (?, ?, 'due')").run(tripId, r.id);
    return;
  }
  const billId = addRecurringBill(tripId, r, r.amount_cents, actorId);
  db.prepare("INSERT INTO recurring_instances (trip_id, recurring_id, status, bill_id) VALUES (?, ?, 'added', ?)").run(tripId, r.id, billId);
}

function addRecurringBill(tripId: string, r: RecurringRow, amountCents: number, actorId: string) {
  const shares = recurringShares(r)?.filter((x) => isTripMember(tripId, x.userId));
  return addQuickExpense(
    tripId,
    { title: r.title, amountCents, paidBy: r.paid_by, ...(shares?.length ? { counts: shares } : {}) },
    actorId,
    r.id,
  );
}

/** The month's trip for a home, created (with this home's roommates and recurring bills) if it doesn't exist yet. */
function ensureMonth(householdId: string, period: string, actorId: string): string {
  const existing = db.prepare("SELECT id FROM trips WHERE household_id = ? AND period = ?").get(householdId, period) as unknown as
    | { id: string }
    | undefined;
  if (existing) return existing.id;
  const h = db.prepare("SELECT * FROM households WHERE id = ?").get(householdId) as unknown as HouseholdRow;
  const id = newId();
  tx(() => {
    db.prepare(
      "INSERT INTO trips (id, title, coordinator_id, currency, kind, household_id, period) VALUES (?, ?, ?, ?, 'month', ?, ?)",
    ).run(id, `${h.title}: ${monthLabel(period)}`, h.coordinator_id, h.currency, householdId, period);
    db.prepare(
      "INSERT INTO trip_members (trip_id, user_id, invited_by) SELECT ?, user_id, invited_by FROM household_members WHERE household_id = ?",
    ).run(id, householdId);
    const recs = db.prepare("SELECT * FROM recurring_expenses WHERE household_id = ? AND active = 1 ORDER BY created_at, rowid").all(
      householdId,
    ) as unknown as RecurringRow[];
    for (const r of recs) applyRecurring(id, r, actorId);
  });
  return id;
}

/** Recurring bills still waiting for this month's amount. */
function recurringDue(tripId: string) {
  return (
    db
      .prepare(
        `SELECT r.* FROM recurring_instances i JOIN recurring_expenses r ON r.id = i.recurring_id
         WHERE i.trip_id = ? AND i.status = 'due' ORDER BY r.created_at, r.rowid`,
      )
      .all(tripId) as unknown as RecurringRow[]
  ).map((r) => ({ recurringId: r.id, title: r.title, paidBy: r.paid_by, paidByName: displayName(getUser(r.paid_by)!) }));
}

/** Settled trips/months: settle-up payments not yet marked as paid. */
function unpaidCount(tripId: string): number | null {
  const t = db.prepare("SELECT status, settlement_json, settle_round FROM trips WHERE id = ?").get(tripId) as unknown as {
    status: string;
    settlement_json: string | null;
    settle_round: number;
  };
  if (t.status !== "settled" || !t.settlement_json) return null;
  const transfers = (JSON.parse(t.settlement_json) as { transfers: Transfer[] }).transfers;
  const marked = new Set(
    (
      db.prepare("SELECT from_id, to_id FROM payments WHERE trip_id = ? AND settle_round = ?").all(tripId, t.settle_round) as unknown as {
        from_id: string;
        to_id: string;
      }[]
    ).map((p) => `${p.from_id}>${p.to_id}`),
  );
  return transfers.filter((x) => !marked.has(`${x.from}>${x.to}`)).length;
}

function householdView(householdId: string, viewerId: string) {
  const h = requireHouseholdMember(householdId, viewerId);
  const members = householdMembers(householdId);
  const nameOf = new Map(members.map((m) => [m.id, m.name]));
  const recurring = (
    db.prepare("SELECT * FROM recurring_expenses WHERE household_id = ? AND active = 1 ORDER BY created_at, rowid").all(
      householdId,
    ) as unknown as RecurringRow[]
  ).map((r) => ({
    id: r.id,
    title: r.title,
    amountCents: r.amount_cents,
    paidBy: r.paid_by,
    paidByName: nameOf.get(r.paid_by) ?? "?",
    shares: recurringShares(r)?.map((x) => ({ ...x, name: nameOf.get(x.userId) ?? "?" })) ?? null,
  }));
  const months = (
    db.prepare("SELECT id, period FROM trips WHERE household_id = ? ORDER BY period DESC").all(householdId) as unknown as {
      id: string;
      period: string;
    }[]
  )
    // Someone who moved in later isn't part of months settled before they joined.
    .filter((m) => isTripMember(m.id, viewerId))
    .map((m) => {
    const v = tripView(m.id, viewerId);
    return {
      id: m.id,
      period: m.period,
      label: monthLabel(m.period),
      status: v.status,
      step: v.step,
      totalSpentCents: v.totalSpentCents,
      billCount: v.bills.length,
      dueCount: v.recurringDue.length,
      myBalanceCents: v.people.find((p) => p.userId === viewerId)?.balanceCents ?? 0,
      unpaidCount: unpaidCount(m.id),
    };
  });
  const current = months.find((m) => m.period === currentPeriod());
  return {
    id: h.id,
    title: h.title,
    currency: h.currency,
    coordinatorId: h.coordinator_id,
    createdAt: h.created_at,
    members,
    recurring,
    months,
    currentMonthId: current?.id ?? null,
    currentPeriod: currentPeriod(),
  };
}

async function inviteToHousehold(householdId: string, inviter: UserRow, contacts: z.infer<typeof ContactSchema>[]) {
  const h = requireHouseholdMember(householdId, inviter.id);
  requireReachable(contacts);
  const toNotify: UserRow[] = [];
  tx(() => {
    for (const c of contacts) {
      const user = findOrCreateInvitee(c);
      const added = db
        .prepare("INSERT OR IGNORE INTO household_members (household_id, user_id, invited_by) VALUES (?, ?, ?)")
        .run(householdId, user.id, inviter.id);
      // New roommates join every month that's still open.
      db.prepare(
        `INSERT OR IGNORE INTO trip_members (trip_id, user_id, invited_by)
         SELECT id, ?, ? FROM trips WHERE household_id = ? AND status = 'open'`,
      ).run(user.id, inviter.id, householdId);
      if (added.changes) toNotify.push(user);
    }
  });
  for (const u of toNotify) {
    const body = u.registered
      ? `${displayName(inviter)} added you to "${h.title}" on SplitBill to share household bills. Open the app to see them.`
      : `${displayName(inviter)} invited you to share household bills for "${h.title}" on SplitBill. Download the app and sign up with this ${
          channelFor(u) === "sms" ? "phone number" : "email"
        } to join: ${APP_URL()}`;
    await notifyUser(u, `You're invited to "${h.title}"`, body);
  }
}

// ---------------------------------------------------------------- app

export function createApp(opts: { assistant?: AssistantOptions; readReceipt?: typeof parseReceiptImage } = {}) {
  // Tests pass a stand-in for reading photos, so they run without calling Claude.
  const readReceipt = opts.readReceipt ?? parseReceiptImage;
  const app = express();
  app.use(express.json({ limit: "20mb" }));
  // Behind a hosting proxy (Fly, Render, Railway), trust its one hop so req.ip is the visitor's address.
  app.set("trust proxy", Number(process.env.TRUST_PROXY ?? (process.env.NODE_ENV === "production" ? 1 : 0)));

  // Each code request can send a paid text, so cap them: per phone/email, and per visitor address.
  const codesPerContact = new RateLimiter([
    { ms: Number(process.env.CODE_RESEND_SECONDS ?? 30) * 1000, max: 1 },
    { ms: 60 * 60_000, max: Number(process.env.CODES_PER_CONTACT_HOUR ?? 5) },
  ]);
  const codesPerIp = new RateLimiter([{ ms: 60 * 60_000, max: Number(process.env.CODE_REQUESTS_PER_IP_HOUR ?? 30) }]);
  const verifiesPerIp = new RateLimiter([{ ms: 10 * 60_000, max: Number(process.env.CODE_CHECKS_PER_IP_10MIN ?? 60) }]);

  // CORS so a separately hosted web build of the app can call the API during development.
  app.use((req, res, next) => {
    res.header("Access-Control-Allow-Origin", process.env.CORS_ORIGIN ?? "*");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
    next();
  });

  // Optionally serve the web build of the app from the same address (handy for demos).
  if (process.env.WEB_DIR) app.use(express.static(process.env.WEB_DIR));

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  // ---- pay page (no sign-in): see payPage.ts. The link's code is the only key, so it's rate limited too.
  const payPagePerIp = new RateLimiter([{ ms: 10 * 60_000, max: Number(process.env.PAY_PAGE_PER_IP_10MIN ?? 120) }]);
  const payPage = (req: Request, res: Response) => {
    if (!payPagePerIp.take(req.ip ?? "?")) {
      res.status(429).set(PAGE_HEADERS).send(expiredPage());
      return null;
    }
    const link = lookupPayLink(String(req.params.token));
    if (!link) {
      res.status(404).set(PAGE_HEADERS).send(expiredPage());
      return null;
    }
    return link;
  };
  app.get("/p/:token", (req, res) => {
    const link = payPage(req, res);
    if (!link) return;
    const notice = req.query.done === "1" ? "Marked as paid. Thanks!" : undefined;
    const action = `/p/${encodeURIComponent(String(req.params.token))}/paid`;
    res.set(PAGE_HEADERS).send(renderPayPage(tripView(link.tripId, link.userId) as any, link.userId, APP_URL(), action, notice));
  });
  // The one change the page can make: mark a payment from the link's holder as made.
  app.post("/p/:token/paid", express.urlencoded({ extended: false, limit: "2kb" }), async (req, res) => {
    const link = payPage(req, res);
    if (!link) return;
    const b = z.object({ to: z.string().max(64), method: z.union([z.enum(PAY_METHODS), z.literal("")]).optional() }).parse(req.body);
    const t = db.prepare("SELECT * FROM trips WHERE id = ?").get(link.tripId) as unknown as TripRow;
    const x = tripView(t.id, link.userId).transfers?.find((y) => y.from === link.userId && y.to === b.to);
    if (x && !x.paid) {
      db.prepare(
        "INSERT INTO payments (id, trip_id, from_id, to_id, amount_cents, settle_round, created_by, method) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(newId(), t.id, x.from, x.to, x.amountCents, t.settle_round, link.userId, b.method || null);
      await notifyPayment(t.title, getUser(link.userId)!, x.from, x.to, x.amountCents, "marked as paid");
    }
    res.redirect(303, `/p/${encodeURIComponent(String(req.params.token))}?done=1`);
  });

  // ---- sign in / sign up with a one-time code sent by SMS or email
  app.post("/auth/request-code", async (req, res) => {
    const { contact } = z.object({ contact: z.string() }).parse(req.body);
    const normalized = normalizeContact(contact);
    if (!isEmail(normalized) && !smsEnabled()) {
      throw new HttpError(400, "Sign-in by text isn't turned on yet. Use your email address instead.");
    }
    // The same answer for every phone or email, so a limit reveals nothing about who has an account.
    if (!codesPerIp.take(req.ip ?? "?") || !codesPerContact.take(blindIndex(normalized))) {
      throw new HttpError(429, "Too many codes requested. Wait a few minutes and try again.");
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    db.prepare("INSERT OR REPLACE INTO login_codes (contact_hash, code_hash, expires_at, attempts) VALUES (?, ?, ?, 0)").run(
      blindIndex(normalized),
      hashToken(code),
      Date.now() + 10 * 60_000,
    );
    const msg = `Your SplitBill code is ${code}`;
    if (isEmail(normalized)) await sendEmail(normalized, "Your SplitBill code", msg);
    else await sendSms(normalized, msg);
    // Same answer whether or not an account exists, and no personal details: this is
    // before the person has proven they own the phone or email.
    res.json({
      sent: true,
      // Only when no SMS/email provider is configured, to make local testing possible.
      ...(isDevDelivery() && process.env.NODE_ENV !== "production" ? { devCode: code } : {}),
    });
  });

  app.post("/auth/verify", (req, res) => {
    const body = z
      .object({
        contact: z.string(),
        code: z.string(),
        name: z.string().trim().min(1).max(80).optional(),
        email: z.string().optional(),
        phone: z.string().optional(),
      })
      .parse(req.body);
    if (!verifiesPerIp.take(req.ip ?? "?")) throw new HttpError(429, "Too many tries. Wait a few minutes and try again.");
    const contact = normalizeContact(body.contact);
    const contactHash = blindIndex(contact);
    const row = db.prepare("SELECT * FROM login_codes WHERE contact_hash = ?").get(contactHash) as unknown as
      | { code_hash: string; expires_at: number; attempts: number }
      | undefined;
    if (!row || row.expires_at < Date.now() || row.attempts >= 5) throw new HttpError(400, "Code expired. Request a new one.");
    if (row.code_hash !== hashToken(body.code.trim())) {
      db.prepare("UPDATE login_codes SET attempts = attempts + 1 WHERE contact_hash = ?").run(contactHash);
      throw new HttpError(400, "Incorrect code");
    }

    const user = tx(() => {
      let user = findUserByContact(contact);
      if (!user?.registered) {
        // New sign-up: name, email and phone are all required.
        if (!body.name || !body.email || !body.phone) {
          // The code is verified, so it's safe to return what we know from their invite.
          throw new HttpError(422, "Name, email and phone number are required to finish signing up", {
            needsProfile: true,
            prefill: {
              name: user && user.name !== user.email && user.name !== user.phone ? user.name : "",
              email: user?.email ?? (isEmail(contact) ? contact : null),
              phone: user?.phone ?? (isEmail(contact) ? null : contact),
            },
          });
        }
        const email = normalizeEmail(body.email);
        const phone = normalizePhone(body.phone);
        if (contact !== email && contact !== phone) {
          throw new HttpError(400, "The verified contact must match your email or phone");
        }
        const byEmail = findUserBy("email", email);
        const byPhone = findUserBy("phone", phone);
        for (const u of [byEmail, byPhone]) {
          if (u?.registered) throw new HttpError(409, "That email or phone is already used by another account");
        }
        // Claim pending invites sent to either the email or the phone.
        let keep = byEmail ?? byPhone;
        if (byEmail && byPhone && byEmail.id !== byPhone.id) {
          mergeUsers(byEmail.id, byPhone.id);
          keep = byEmail;
        }
        if (keep) {
          updateUser(keep.id, { name: body.name, email, phone, registered: true });
          user = getUser(keep.id)!;
        } else {
          user = getUser(insertUser({ name: body.name, email, phone, registered: true }))!;
        }
      }
      db.prepare("DELETE FROM login_codes WHERE contact_hash = ?").run(contactHash);
      return user;
    });

    const token = randomBytes(32).toString("hex");
    db.prepare("INSERT INTO sessions (token_hash, user_id) VALUES (?, ?)").run(hashToken(token), user.id);
    res.json({ token, user: publicUser(user) });
  });

  app.use(requireAuth);

  app.get("/me", (req, res) => {
    res.json(publicUser(req.user));
  });

  // Update your name and the usernames others use to pay you. Empty string clears a username.
  const handle = z
    .string()
    .trim()
    .transform((v) => v.replace(/^@/, "").replace(/^(https?:\/\/)?(www\.)?paypal\.me\//i, "").replace(/\/+$/, ""))
    .refine((v) => v === "" || /^[A-Za-z0-9_.-]{1,40}$/.test(v), "Usernames can only contain letters, numbers, - _ and .");
  const cashtag = z
    .string()
    .trim()
    .transform((v) => v.replace(/^(https?:\/\/)?(www\.)?cash\.app\//i, "").replace(/^\$/, "").replace(/\/+$/, ""))
    .refine((v) => v === "" || /^[A-Za-z][A-Za-z0-9_-]{0,19}$/.test(v), "A $cashtag starts with a letter and has up to 20 letters, numbers, - or _");
  const Method = z.enum(PAY_METHODS);
  const PayPrefsBody = z.object({
    levels: z.object(Object.fromEntries(PAY_METHODS.map((m) => [m, z.enum(["preferred", "ok", "no"]).optional()]))).strict(),
    order: z.array(Method).max(PAY_METHODS.length).refine((o) => new Set(o).size === o.length, "Each method once"),
    cashtag: cashtag.nullable().optional(),
  });
  app.patch("/me", (req, res) => {
    const b = z
      .object({
        name: z.string().trim().min(1).max(80).optional(),
        venmoUsername: handle.optional(),
        paypalUsername: handle.optional(),
        payPrefs: PayPrefsBody.nullable().optional(),
      })
      .parse(req.body);
    const u = req.user;
    updateUser(u.id, {
      name: b.name,
      venmo: b.venmoUsername === undefined ? undefined : b.venmoUsername || null,
      paypal: b.paypalUsername === undefined ? undefined : b.paypalUsername || null,
      payPrefs:
        b.payPrefs === undefined
          ? undefined
          : b.payPrefs &&
            // At most one Preferred way (the highest in their order), whatever the app sent.
            {
              ...onePreferred({
                levels: Object.fromEntries(Object.entries(b.payPrefs.levels).filter(([, v]) => v)) as Record<string, "preferred" | "ok" | "no">,
                order: b.payPrefs.order as Method[],
              }),
              cashtag: b.payPrefs.cashtag || null,
            },
    });
    res.json(publicUser(getUser(u.id)!));
  });

  // ---- trips
  app.get("/trips", (req, res) => {
    const rows = db
      .prepare(
        `SELECT t.id, t.title, t.status, t.kind, t.created_at AS createdAt, t.coordinator_id AS coordinatorId,
                (SELECT COUNT(*) FROM trip_members m2 WHERE m2.trip_id = t.id) AS memberCount,
                (SELECT COUNT(*) FROM transactions b WHERE b.trip_id = t.id) AS billCount,
                CASE WHEN t.kind = 'bill' THEN (SELECT b.id FROM transactions b WHERE b.trip_id = t.id LIMIT 1) END AS billId
         FROM trips t JOIN trip_members m ON m.trip_id = t.id
         WHERE m.user_id = ? AND t.kind IN ('trip', 'bill') ORDER BY t.status = 'settled', t.created_at DESC, t.rowid DESC`,
      )
      .all(req.user.id) as unknown as { id: string; status: string }[];
    // For settled trips: how many settle-up payments haven't been marked as paid yet.
    res.json(rows.map((r) => ({ ...r, unpaidCount: unpaidCount(r.id) })));
  });

  app.post("/trips", async (req, res) => {
    const b = z
      .object({ title: z.string().trim().min(1).max(100), invite: z.array(ContactSchema).default([]), currency: Currency })
      .parse(req.body);
    requireReachable(b.invite);
    const id = newId();
    tx(() => {
      db.prepare("INSERT INTO trips (id, title, coordinator_id, currency) VALUES (?, ?, ?, ?)").run(id, b.title, req.user.id, b.currency);
      db.prepare("INSERT INTO trip_members (trip_id, user_id, invited_by) VALUES (?, ?, NULL)").run(id, req.user.id);
    });
    if (b.invite.length) await inviteToTrip(id, req.user, b.invite);
    res.status(201).json(tripView(id, req.user.id));
  });

  // A standalone bill: dinner with friends, no trip around it. Everyone invited is on the bill.
  app.post("/bills", async (req, res) => {
    const b = z
      .object({ title: z.string().trim().min(1).max(100), invite: z.array(ContactSchema).default([]), currency: Currency })
      .parse(req.body);
    requireReachable(b.invite);
    const tripId = newId();
    const billId = tx(() => {
      db.prepare("INSERT INTO trips (id, title, coordinator_id, currency, kind) VALUES (?, ?, ?, ?, 'bill')").run(
        tripId,
        b.title,
        req.user.id,
        b.currency,
      );
      db.prepare("INSERT INTO trip_members (trip_id, user_id, invited_by) VALUES (?, ?, NULL)").run(tripId, req.user.id);
      return createBill(tripId, b.title, req.user.id, [req.user.id]);
    });
    if (b.invite.length) await inviteToTrip(tripId, req.user, b.invite);
    res.status(201).json(billView(billId, req.user.id));
  });

  app.get("/trips/:id", (req, res) => {
    res.json(tripView(req.params.id, req.user.id));
  });

  // Anyone on the trip can invite more people.
  app.post("/trips/:id/members", async (req, res) => {
    const b = z.object({ contacts: z.array(ContactSchema).min(1) }).parse(req.body);
    await inviteToTrip(req.params.id, req.user, b.contacts);
    res.json(tripView(req.params.id, req.user.id));
  });

  // Start a bill (then scan its receipt or add items). `people` = who was there; default everyone.
  app.post("/trips/:id/bills", (req, res) => {
    const b = z
      .object({ title: z.string().trim().min(1).max(100), people: z.array(z.string()).optional(), currency: Currency })
      .parse(req.body);
    requireTripForMoreBills(req.params.id, req.user.id);
    const people = resolveBillPeople(req.params.id, b.people);
    const id = tx(() => createBill(req.params.id, b.title, req.user.id, people));
    res.status(201).json(billView(id, req.user.id));
  });

  // Quick expense with no itemised receipt (car rental, gas, the hotel or Airbnb):
  // one amount, usually one payer. Split evenly among `people`, or by `counts` when
  // people used it for different lengths of time (Dan stayed 2 of the 4 nights).
  app.post("/trips/:id/expenses", (req, res) => {
    const b = z
      .object({
        title: z.string().trim().min(1).max(100),
        amountCents: z.number().int().min(1),
        paidBy: z.string(),
        currency: Currency,
        people: z.array(z.string()).optional(),
        counts: z.array(z.object({ userId: z.string(), count: z.number().int().min(0).max(365) })).optional(),
      })
      .parse(req.body);
    requireTripForMoreBills(req.params.id, req.user.id);
    const id = tx(() => addQuickExpense(req.params.id, b, req.user.id));
    res.status(201).json(billView(id, req.user.id));
  });

  // ---- bills
  app.get("/bills/:id", (req, res) => {
    res.json(billView(req.params.id, req.user.id));
  });

  app.patch("/bills/:id", (req, res) => {
    const b = z.object({ title: z.string().trim().min(1).max(100) }).parse(req.body);
    requireOpen(req.params.id, req.user.id);
    db.prepare("UPDATE transactions SET title = ? WHERE id = ?").run(b.title, req.params.id);
    syncSingleBillTitle(req.params.id);
    res.json(billView(req.params.id, req.user.id));
  });

  app.delete("/bills/:id", (req, res) => {
    const bill = requireOpen(req.params.id, req.user.id);
    if (bill.trip.kind === "bill") {
      // Deleting a standalone bill deletes the whole thing, so only its starter can, and only before
      // anyone else is on it.
      if (bill.trip.coordinator_id !== req.user.id) throw new HttpError(403, "Only the person who started this bill can delete it");
      if (tripMembers(bill.trip_id).length > 1) throw new HttpError(409, "Other people are on this bill, so it can't be deleted");
      deleteReceiptFiles(req.params.id);
      db.prepare("DELETE FROM trips WHERE id = ?").run(bill.trip_id);
      res.json({ deleted: true });
      return;
    }
    deleteReceiptFiles(req.params.id);
    db.prepare("DELETE FROM transactions WHERE id = ?").run(req.params.id);
    res.json(tripView(bill.trip_id, req.user.id));
  });

  // Who was there. Someone with items on the bill can't be removed until those are reassigned.
  app.put("/bills/:id/people", (req, res) => {
    const b = z.object({ people: z.array(z.string()).min(1) }).parse(req.body);
    const bill = requireOpen(req.params.id, req.user.id);
    const people = resolveBillPeople(bill.trip_id, b.people);
    tx(() => {
      const current = (
        db.prepare("SELECT user_id FROM members WHERE transaction_id = ?").all(req.params.id) as unknown as { user_id: string }[]
      ).map((r) => r.user_id);
      for (const uid of current.filter((u) => !people.includes(u))) {
        const has = db
          .prepare("SELECT 1 FROM item_assignments a JOIN items i ON i.id = a.item_id WHERE i.transaction_id = ? AND a.user_id = ?")
          .get(req.params.id, uid);
        if (has) {
          throw new HttpError(409, `${displayName(getUser(uid)!)} has items on this bill. Reassign them first.`);
        }
        db.prepare("DELETE FROM members WHERE transaction_id = ? AND user_id = ?").run(req.params.id, uid);
      }
      for (const uid of people) {
        db.prepare("INSERT OR IGNORE INTO members (transaction_id, user_id, invited_by) VALUES (?, ?, ?)").run(
          req.params.id,
          uid,
          req.user.id,
        );
      }
    });
    res.json(billView(req.params.id, req.user.id));
  });

  // ---- receipts
  app.post("/bills/:id/receipts", async (req, res) => {
    const b = z
      .object({
        imageBase64: z.string().min(100),
        mediaType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]).default("image/jpeg"),
      })
      .parse(req.body);
    requireOpen(req.params.id, req.user.id);
    const parsed = await readReceipt(b.imageBase64, b.mediaType).catch((e: Error) => {
      console.error(e);
      throw new HttpError(502, `Could not read the receipt: ${e.message}`);
    });
    // Splitting needs the list of dishes. The card slip only has the total, so ask for the other one.
    // Nothing is saved, photo included.
    if (parsed.kind === "card_slip") {
      throw new HttpError(422, "That's the card slip, which doesn't list what everyone had. Take a picture of the itemized receipt instead.");
    }
    if (parsed.kind === "other" || parsed.items.length === 0) {
      throw new HttpError(422, "I couldn't find a list of items in that photo. Take a picture of the itemized receipt, the one that lists each dish.");
    }

    const receiptId = newId();
    mkdirSync(UPLOAD_DIR, { recursive: true });
    const ext = b.mediaType.split("/")[1];
    const imagePath = path.join(UPLOAD_DIR, `${receiptId}.${ext}`);
    // Receipt photos can show card digits and names, so they're encrypted on disk too.
    writeFileSync(`${imagePath}.enc`, encryptBytes(Buffer.from(b.imageBase64, "base64")));

    tx(() => {
      db.prepare(
        `INSERT INTO receipts (id, transaction_id, uploaded_by, merchant, image_path, tax_cents, tip_cents, fees_cents, printed_total_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        receiptId,
        req.params.id,
        req.user.id,
        parsed.merchant,
        `${imagePath}.enc`,
        parsed.taxCents,
        parsed.tipCents,
        parsed.feesCents,
        parsed.printedTotalCents,
      );
      insertItems(req.params.id, receiptId, parsed.items);
      // A bill started from the camera is called "Receipt" until we know where and when it was ("Rosie's Grill · Dec 28").
      // A name someone gave the bill is kept.
      const title = receiptTitle(parsed.merchant, parsed.date);
      if (title) db.prepare("UPDATE transactions SET title = ? WHERE id = ? AND title = 'Receipt'").run(title, req.params.id);
      syncSingleBillTitle(req.params.id);
    });
    res.status(201).json(billView(req.params.id, req.user.id));
  });

  // Manual receipt (no photo), e.g. when the scan missed things or there is no receipt.
  app.post("/bills/:id/receipts/manual", (req, res) => {
    const b = z
      .object({
        merchant: z.string().optional(),
        items: z.array(z.object({ description: z.string().min(1), priceCents: z.number().int(), quantity: Quantity })),
        taxCents: z.number().int().default(0),
        tipCents: z.number().int().default(0),
        feesCents: z.number().int().default(0),
      })
      .parse(req.body);
    requireOpen(req.params.id, req.user.id);
    const receiptId = newId();
    tx(() => {
      db.prepare(
        `INSERT INTO receipts (id, transaction_id, uploaded_by, merchant, tax_cents, tip_cents, fees_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(receiptId, req.params.id, req.user.id, b.merchant ?? null, b.taxCents, b.tipCents, b.feesCents);
      insertItems(req.params.id, receiptId, b.items);
    });
    res.status(201).json(billView(req.params.id, req.user.id));
  });

  app.patch("/receipts/:id", (req, res) => {
    const b = z
      .object({
        merchant: z.string().optional(),
        taxCents: z.number().int().optional(),
        tipCents: z.number().int().optional(),
        feesCents: z.number().int().optional(),
      })
      .parse(req.body);
    const tid = receiptTransaction(req.params.id);
    requireOpen(tid, req.user.id);
    db.prepare(
      `UPDATE receipts SET merchant = COALESCE(?, merchant), tax_cents = COALESCE(?, tax_cents),
       tip_cents = COALESCE(?, tip_cents), fees_cents = COALESCE(?, fees_cents) WHERE id = ?`,
    ).run(b.merchant ?? null, b.taxCents ?? null, b.tipCents ?? null, b.feesCents ?? null, req.params.id);
    res.json(billView(tid, req.user.id));
  });

  app.delete("/receipts/:id", (req, res) => {
    const tid = receiptTransaction(req.params.id);
    requireOpen(tid, req.user.id);
    db.prepare("DELETE FROM receipts WHERE id = ?").run(req.params.id);
    res.json(billView(tid, req.user.id));
  });

  // ---- items
  app.post("/bills/:id/items", (req, res) => {
    const b = z
      .object({
        description: z.string().min(1),
        priceCents: z.number().int(),
        quantity: Quantity,
        receiptId: z.string().optional(),
      })
      .parse(req.body);
    requireOpen(req.params.id, req.user.id);
    if (b.receiptId && receiptTransaction(b.receiptId) !== req.params.id) {
      throw new HttpError(400, "That receipt belongs to a different bill");
    }
    insertItems(req.params.id, b.receiptId ?? null, [b]);
    res.status(201).json(billView(req.params.id, req.user.id));
  });

  app.patch("/items/:id", (req, res) => {
    const b = z
      .object({
        description: z.string().min(1).optional(),
        priceCents: z.number().int().optional(),
        quantity: z.number().int().min(1).max(99).optional(),
      })
      .parse(req.body);
    const tid = itemTransaction(req.params.id);
    requireOpen(tid, req.user.id);
    if (b.quantity && b.quantity > 1) {
      const item = getItem(req.params.id);
      const claimed = claimedUnits(req.params.id);
      if (!item.shared_by_all && claimed > b.quantity) {
        throw new HttpError(409, `${claimed} are already claimed. Unclaim some before lowering the quantity.`);
      }
    }
    db.prepare(
      `UPDATE items SET description = COALESCE(?, description), price_cents = COALESCE(?, price_cents),
       quantity = COALESCE(?, quantity) WHERE id = ?`,
    ).run(b.description ?? null, b.priceCents ?? null, b.quantity ?? null, req.params.id);
    res.json(billView(tid, req.user.id));
  });

  app.delete("/items/:id", (req, res) => {
    const tid = itemTransaction(req.params.id);
    requireOpen(tid, req.user.id);
    db.prepare("DELETE FROM items WHERE id = ?").run(req.params.id);
    res.json(billView(tid, req.user.id));
  });

  // Claim (or un-claim) an item for yourself. For an item ordered more than once,
  // pass `units` to say how many you had (0 un-claims); without it, claims one.
  app.post("/items/:id/claim", (req, res) => {
    const b = z.object({ units: z.number().int().min(0).max(99).optional() }).parse(req.body ?? {});
    const tid = itemTransaction(req.params.id);
    requireOpen(tid, req.user.id);
    const item = getItem(req.params.id);
    if (item.shared_by_all) {
      throw new HttpError(409, "This item is shared by everyone. Use Assign to change that.");
    }
    const me = req.user.id;
    const mine = db.prepare("SELECT shares FROM item_assignments WHERE item_id = ? AND user_id = ?").get(req.params.id, me) as
      | { shares: number }
      | undefined;

    // With no `units`, a tap toggles: un-claim if you have some, else claim one.
    let units = b.units ?? (mine ? 0 : 1);
    if (item.quantity <= 1) units = Math.min(units, 1);
    else {
      const others = claimedUnits(req.params.id) - (mine?.shares ?? 0);
      const left = item.quantity - others;
      if (units > left) {
        throw new HttpError(
          409,
          left === 0 ? `All ${item.quantity} are already claimed.` : `Only ${left} of ${item.quantity} left to claim.`,
        );
      }
    }

    if (units === 0) db.prepare("DELETE FROM item_assignments WHERE item_id = ? AND user_id = ?").run(req.params.id, me);
    else
      db.prepare(
        `INSERT INTO item_assignments (item_id, user_id, shares, assigned_by) VALUES (?, ?, ?, ?)
         ON CONFLICT (item_id, user_id) DO UPDATE SET shares = excluded.shares, assigned_by = excluded.assigned_by`,
      ).run(req.params.id, me, units, me);
    res.json(billView(tid, me));
  });

  // Assign an item to anyone in the group (one or more people, with optional uneven shares).
  app.put("/items/:id/assignees", (req, res) => {
    const b = z
      .object({
        assignees: z.array(z.object({ userId: z.string(), shares: z.number().int().min(1).max(100).default(1) })).default([]),
        // Split evenly across everyone in the bill, including people who join later.
        sharedByAll: z.boolean().default(false),
      })
      .parse(req.body);
    const tid = itemTransaction(req.params.id);
    requireOpen(tid, req.user.id);
    const item = getItem(req.params.id);
    const units = b.assignees.reduce((a, x) => a + x.shares, 0);
    if (!b.sharedByAll && item.quantity > 1 && units > item.quantity) {
      throw new HttpError(400, `That's ${units}, but only ${item.quantity} were ordered.`);
    }
    tx(() => {
      for (const a of b.assignees) {
        if (!isMember(tid, a.userId)) throw new HttpError(400, "Items can only be assigned to people on this bill");
      }
      db.prepare("UPDATE items SET shared_by_all = ? WHERE id = ?").run(b.sharedByAll ? 1 : 0, req.params.id);
      db.prepare("DELETE FROM item_assignments WHERE item_id = ?").run(req.params.id);
      if (b.sharedByAll) return;
      for (const a of b.assignees) {
        db.prepare("INSERT INTO item_assignments (item_id, user_id, shares, assigned_by) VALUES (?, ?, ?, ?)").run(
          req.params.id,
          a.userId,
          a.shares,
          req.user.id,
        );
      }
    });
    res.json(billView(tid, req.user.id));
  });

  // ---- who paid. One or more payers; amounts are entered manually by any member.
  app.put("/bills/:id/payers", (req, res) => {
    const b = z
      .object({ payers: z.array(z.object({ userId: z.string(), amountCents: z.number().int().min(0) })) })
      .parse(req.body);
    const bill = requireOpen(req.params.id, req.user.id);
    tx(() => {
      db.prepare("DELETE FROM payers WHERE transaction_id = ?").run(req.params.id);
      for (const p of b.payers.filter((p) => p.amountCents > 0)) {
        if (!isTripMember(bill.trip_id, p.userId)) throw new HttpError(400, "Payers must be on the trip");
        db.prepare("INSERT INTO payers (transaction_id, user_id, amount_cents) VALUES (?, ?, ?)").run(
          req.params.id,
          p.userId,
          p.amountCents,
        );
      }
    });
    res.json(billView(req.params.id, req.user.id));
  });

  // ---- end of trip: settle every bill at once and tell everyone what to pay.
  app.post("/trips/:id/settle", async (req, res) => {
    const view = tripView(req.params.id, req.user.id);
    if (view.step !== "ready" || !view.transfers) {
      throw new HttpError(
        409,
        view.step === "add_bills"
          ? "Add at least one bill before settling"
          : view.recurringDue.length
            ? `Enter this month's amount for ${view.recurringDue.map((d) => d.title).join(", ")} (or skip it) before settling`
            : `${view.incompleteCount} bill(s) still need items claimed or who paid entered`,
      );
    }
    db.prepare("UPDATE trips SET status = 'settled', settled_at = datetime('now'), settle_round = settle_round + 1, settlement_json = ? WHERE id = ?").run(
      JSON.stringify({
        people: view.people.map(({ name: _n, ...p }) => p),
        transfers: view.transfers.map(({ fromName: _f, toName: _t, ...t }) => t),
      }),
      req.params.id,
    );
    const nBills = view.bills.length;
    const round = (db.prepare("SELECT settle_round FROM trips WHERE id = ?").get(req.params.id) as unknown as { settle_round: number }).settle_round;
    for (const m of view.members) {
      const p = view.people.find((x) => x.userId === m.id);
      const lines = [
        ...view.transfers.filter((t) => t.from === m.id).map((t) => `You owe ${t.toName} ${money(t.amountCents)}`),
        ...view.transfers.filter((t) => t.to === m.id).map((t) => `${t.fromName} owes you ${money(t.amountCents)}`),
      ];
      // Each person gets their own pay page: their share and one-tap pay buttons, no app needed.
      const link = lines.length ? createPayLink(req.params.id, m.id, round) : null;
      const body =
        (view.kind === "bill"
          ? `"${view.title}" is settled: ${money(view.totalSpentCents)} in all.\n`
          : `"${view.title}" is settled: ${nBills} bill${nBills === 1 ? "" : "s"}, ${money(view.totalSpentCents)} in all.\n`) +
        `Your share: ${money(p?.spentCents ?? 0)}. You paid: ${money(p?.paidCents ?? 0)}.\n` +
        (lines.length ? lines.join("\n") : "You're all square. Nothing to pay.") +
        (link ? `\nPay or see the details: ${link}` : "");
      const u = getUser(m.id);
      if (u) await notifyUser(u, `"${view.title}" is settled`, body);
    }
    res.json(tripView(req.params.id, req.user.id));
  });

  app.post("/trips/:id/reopen", (req, res) => {
    const t = requireTripMember(req.params.id, req.user.id);
    if (t.coordinator_id !== req.user.id) throw new HttpError(403, "Only the trip organizer can reopen it");
    db.prepare("UPDATE trips SET status = 'open', settled_at = NULL, settlement_json = NULL WHERE id = ?").run(req.params.id);
    res.json(tripView(req.params.id, req.user.id));
  });

  // ---- shared homes: roommates, monthly recurring bills, one settle-up per month

  app.get("/households", (req, res) => {
    const rows = db
      .prepare(
        `SELECT h.id, h.title, h.coordinator_id AS coordinatorId, h.created_at AS createdAt,
                (SELECT COUNT(*) FROM household_members m2 WHERE m2.household_id = h.id) AS memberCount,
                (SELECT COUNT(*) FROM recurring_expenses r WHERE r.household_id = h.id AND r.active = 1) AS recurringCount
         FROM households h JOIN household_members m ON m.household_id = h.id
         WHERE m.user_id = ? ORDER BY h.created_at DESC, h.rowid DESC`,
      )
      .all(req.user.id) as unknown as { id: string }[];
    res.json(
      rows.map((r) => {
        // This month at a glance, without creating it.
        const month = db
          .prepare("SELECT id FROM trips WHERE household_id = ? AND period = ?")
          .get(r.id, currentPeriod()) as unknown as { id: string } | undefined;
        const v = month && isTripMember(month.id, req.user.id) ? tripView(month.id, req.user.id) : null;
        return {
          ...r,
          currentLabel: monthLabel(currentPeriod()),
          currentSpentCents: v?.totalSpentCents ?? 0,
          myBalanceCents: v?.people.find((p) => p.userId === req.user.id)?.balanceCents ?? 0,
          // Months settled but not all paid, plus earlier months not settled yet.
          openPastMonths: (
            db
              .prepare("SELECT id, status FROM trips WHERE household_id = ? AND period < ?")
              .all(r.id, currentPeriod()) as unknown as { id: string; status: string }[]
          ).filter((m) => m.status === "open" || (unpaidCount(m.id) ?? 0) > 0).length,
        };
      }),
    );
  });

  app.post("/households", async (req, res) => {
    const b = z
      .object({ title: z.string().trim().min(1).max(100), invite: z.array(ContactSchema).default([]), currency: Currency })
      .parse(req.body);
    requireReachable(b.invite);
    const id = newId();
    tx(() => {
      db.prepare("INSERT INTO households (id, title, coordinator_id, currency) VALUES (?, ?, ?, ?)").run(id, b.title, req.user.id, b.currency);
      db.prepare("INSERT INTO household_members (household_id, user_id, invited_by) VALUES (?, ?, NULL)").run(id, req.user.id);
    });
    if (b.invite.length) await inviteToHousehold(id, req.user, b.invite);
    ensureMonth(id, currentPeriod(), req.user.id);
    res.status(201).json(householdView(id, req.user.id));
  });

  // Opening a home starts this month if nobody has yet.
  app.get("/households/:id", (req, res) => {
    requireHouseholdMember(req.params.id, req.user.id);
    ensureMonth(req.params.id, currentPeriod(), req.user.id);
    res.json(householdView(req.params.id, req.user.id));
  });

  app.post("/households/:id/members", async (req, res) => {
    const b = z.object({ contacts: z.array(ContactSchema).min(1) }).parse(req.body);
    await inviteToHousehold(req.params.id, req.user, b.contacts);
    res.json(householdView(req.params.id, req.user.id));
  });

  // Start a particular month: catch up on one that was missed, or start next month early.
  app.post("/households/:id/months", (req, res) => {
    const b = z.object({ period: Period }).parse(req.body);
    requireHouseholdMember(req.params.id, req.user.id);
    const id = ensureMonth(req.params.id, b.period, req.user.id);
    res.status(201).json(tripView(id, req.user.id));
  });

  const RecurringBody = z.object({
    title: z.string().trim().min(1).max(100),
    /** null: the amount changes each month (utilities) and is entered then. */
    amountCents: z.number().int().min(1).max(100_000_000).nullable(),
    paidBy: z.string(),
    /** Uneven split, e.g. rent by room size. Omit to split evenly among everyone. */
    shares: z.array(z.object({ userId: z.string(), count: z.number().int().min(0).max(100) })).nullable().optional(),
  });
  const checkRecurring = (householdId: string, b: { paidBy?: string; shares?: { userId: string; count: number }[] | null }) => {
    const isMember = (id: string) => !!db.prepare("SELECT 1 FROM household_members WHERE household_id = ? AND user_id = ?").get(householdId, id);
    if (b.paidBy && !isMember(b.paidBy)) throw new HttpError(400, "The person who pays must live here");
    if (b.shares) {
      if (!b.shares.some((x) => x.count > 0)) throw new HttpError(400, "At least one person needs a share above zero");
      if (!b.shares.every((x) => isMember(x.userId))) throw new HttpError(400, "Everyone sharing a bill must live here");
    }
  };

  // Add a monthly bill. It goes into this month too, if this month is still open.
  app.post("/households/:id/recurring", (req, res) => {
    const b = RecurringBody.parse(req.body);
    requireHouseholdMember(req.params.id, req.user.id);
    checkRecurring(req.params.id, b);
    const id = newId();
    tx(() => {
      db.prepare(
        "INSERT INTO recurring_expenses (id, household_id, title, amount_cents, paid_by, shares_json, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(id, req.params.id, b.title, b.amountCents, b.paidBy, b.shares ? JSON.stringify(b.shares.filter((x) => x.count > 0)) : null, req.user.id);
    });
    const monthId = ensureMonth(req.params.id, currentPeriod(), req.user.id);
    const month = db.prepare("SELECT status FROM trips WHERE id = ?").get(monthId) as unknown as { status: string };
    if (month.status === "open") {
      const r = db.prepare("SELECT * FROM recurring_expenses WHERE id = ?").get(id) as unknown as RecurringRow;
      tx(() => applyRecurring(monthId, r, req.user.id));
    }
    res.status(201).json(householdView(req.params.id, req.user.id));
  });

  // Change a monthly bill from next month on (this month's bill is edited like any other bill).
  app.patch("/recurring/:id", (req, res) => {
    const r = db.prepare("SELECT * FROM recurring_expenses WHERE id = ? AND active = 1").get(req.params.id) as unknown as
      | RecurringRow
      | undefined;
    if (!r) throw new HttpError(404, "Monthly bill not found");
    requireHouseholdMember(r.household_id, req.user.id);
    const b = RecurringBody.partial().parse(req.body);
    checkRecurring(r.household_id, b);
    db.prepare("UPDATE recurring_expenses SET title = ?, amount_cents = ?, paid_by = ?, shares_json = ? WHERE id = ?").run(
      b.title ?? r.title,
      b.amountCents === undefined ? r.amount_cents : b.amountCents,
      b.paidBy ?? r.paid_by,
      b.shares === undefined ? r.shares_json : b.shares ? JSON.stringify(b.shares.filter((x) => x.count > 0)) : null,
      r.id,
    );
    res.json(householdView(r.household_id, req.user.id));
  });

  // Stop a monthly bill. Months it was already added to keep it.
  app.delete("/recurring/:id", (req, res) => {
    const r = db.prepare("SELECT * FROM recurring_expenses WHERE id = ?").get(req.params.id) as unknown as RecurringRow | undefined;
    if (!r) throw new HttpError(404, "Monthly bill not found");
    requireHouseholdMember(r.household_id, req.user.id);
    db.prepare("UPDATE recurring_expenses SET active = 0 WHERE id = ?").run(r.id);
    // A month still waiting for this bill's amount stops waiting.
    db.prepare(
      `DELETE FROM recurring_instances WHERE recurring_id = ? AND status = 'due'
       AND trip_id IN (SELECT id FROM trips WHERE status = 'open')`,
    ).run(r.id);
    res.json(householdView(r.household_id, req.user.id));
  });

  const requireDue = (tripId: string, recurringId: string, userId: string) => {
    requireOpenTrip(tripId, userId);
    const r = db
      .prepare(
        `SELECT r.* FROM recurring_instances i JOIN recurring_expenses r ON r.id = i.recurring_id
         WHERE i.trip_id = ? AND i.recurring_id = ? AND i.status = 'due'`,
      )
      .get(tripId, recurringId) as unknown as RecurringRow | undefined;
    if (!r) throw new HttpError(404, "That bill isn't waiting for an amount this month");
    return r;
  };

  // This month's amount for a bill that changes (the electricity bill came in at $84.20).
  app.post("/trips/:id/recurring/:rid", (req, res) => {
    const b = z.object({ amountCents: z.number().int().min(1).max(100_000_000) }).parse(req.body);
    const r = requireDue(req.params.id, req.params.rid, req.user.id);
    tx(() => {
      const billId = addRecurringBill(req.params.id, r, b.amountCents, req.user.id);
      db.prepare("UPDATE recurring_instances SET status = 'added', bill_id = ? WHERE trip_id = ? AND recurring_id = ?").run(
        billId,
        req.params.id,
        r.id,
      );
    });
    res.json(tripView(req.params.id, req.user.id));
  });

  // No bill this month (the gas company skipped a cycle).
  app.post("/trips/:id/recurring/:rid/skip", (req, res) => {
    const r = requireDue(req.params.id, req.params.rid, req.user.id);
    db.prepare("UPDATE recurring_instances SET status = 'skipped' WHERE trip_id = ? AND recurring_id = ?").run(req.params.id, r.id);
    res.json(tripView(req.params.id, req.user.id));
  });

  // ---- payments between friends

  const describePayment = (viewerId: string, fromId: string, toId: string, cents: number) => {
    const n = (id: string) => (id === viewerId ? "you" : displayName(getUser(id)!));
    const from = n(fromId);
    return `${from[0].toUpperCase()}${from.slice(1)} paid ${n(toId)} ${money(cents)}`;
  };
  /** Tell the payer and payee, except whoever made the change. */
  const notifyPayment = async (
    tripTitle: string,
    actor: UserRow,
    fromId: string,
    toId: string,
    cents: number,
    what: "recorded" | "marked as paid",
  ) => {
    const action = what === "recorded" ? "recorded a payment" : "marked a payment as paid";
    for (const id of new Set([fromId, toId])) {
      if (id === actor.id) continue;
      const u = getUser(id);
      if (u) {
        await notifyUser(
          u,
          `"${tripTitle}": payment ${what}`,
          `${displayName(actor)} ${action} on "${tripTitle}": ${describePayment(id, fromId, toId, cents)}.`,
        );
      }
    }
  };
  const mayHandle = (t: TripRow, userId: string, fromId: string, toId: string) =>
    userId === fromId || userId === toId || userId === t.coordinator_id;

  // Partway through the trip: "Bob paid Alice $100". Counts toward balances straight away.
  app.post("/trips/:id/payments", async (req, res) => {
    const t = requireOpenTrip(req.params.id, req.user.id);
    const b = z
      .object({ from: z.string(), to: z.string(), amountCents: z.number().int().min(1).max(100_000_000) })
      .parse(req.body);
    if (b.from === b.to) throw new HttpError(400, "Pick two different people");
    if (!isTripMember(t.id, b.from) || !isTripMember(t.id, b.to)) throw new HttpError(400, "Both people must be on this trip");
    if (!mayHandle(t, req.user.id, b.from, b.to)) {
      throw new HttpError(403, "Only the person paying, the person being paid, or the organizer can record this");
    }
    db.prepare("INSERT INTO payments (id, trip_id, from_id, to_id, amount_cents, created_by) VALUES (?, ?, ?, ?, ?, ?)").run(
      newId(),
      t.id,
      b.from,
      b.to,
      b.amountCents,
      req.user.id,
    );
    await notifyPayment(t.title, req.user, b.from, b.to, b.amountCents, "recorded");
    res.status(201).json(tripView(t.id, req.user.id));
  });

  // After settling: mark one of the settle-up payments as done.
  app.post("/trips/:id/transfers/paid", async (req, res) => {
    const t = requireTripMember(req.params.id, req.user.id);
    if (t.status !== "settled") throw new HttpError(409, "Settle the trip first");
    const b = z.object({ from: z.string(), to: z.string(), method: z.enum(PAY_METHODS).optional() }).parse(req.body);
    const view = tripView(t.id, req.user.id);
    const x = view.transfers?.find((y) => y.from === b.from && y.to === b.to);
    if (!x) throw new HttpError(404, "No such payment in this settle-up");
    if (!mayHandle(t, req.user.id, x.from, x.to)) {
      throw new HttpError(403, "Only the person paying, the person being paid, or the organizer can mark this");
    }
    if (x.paid) return res.json(view);
    db.prepare(
      "INSERT INTO payments (id, trip_id, from_id, to_id, amount_cents, settle_round, created_by, method) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(newId(), t.id, x.from, x.to, x.amountCents, t.settle_round, req.user.id, b.method ?? null);
    await notifyPayment(t.title, req.user, x.from, x.to, x.amountCents, "marked as paid");
    res.json(tripView(t.id, req.user.id));
  });

  // Undo a payment: a mistaken entry while the trip is open, or a settle-up payment marked too soon.
  app.delete("/payments/:id", (req, res) => {
    const p = db.prepare("SELECT * FROM payments WHERE id = ?").get(req.params.id) as unknown as
      | (PaymentRow & { trip_id: string })
      | undefined;
    if (!p) throw new HttpError(404, "Payment not found");
    const t = requireTripMember(p.trip_id, req.user.id);
    if (!mayHandle(t, req.user.id, p.from_id, p.to_id) && req.user.id !== p.created_by) {
      throw new HttpError(403, "Only the people in this payment or the organizer can remove it");
    }
    const forThisSettle = t.status === "settled" && p.settle_round === t.settle_round;
    if (t.status === "settled" && !forThisSettle) {
      throw new HttpError(409, "This payment was counted when the trip was settled. Reopen the trip to change it.");
    }
    db.prepare("DELETE FROM payments WHERE id = ?").run(p.id);
    res.json(tripView(t.id, req.user.id));
  });

  // ---- voice assistant (AI version): drives the routes above, as the signed-in user
  registerAssistant(app, opts.assistant);
  app.use(assistantErrors);

  // ---- errors
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message, ...err.data });
    } else if (err instanceof z.ZodError) {
      res.status(400).json({ error: err.issues.map((i) => i.message).join("; ") });
    } else {
      console.error(err);
      res.status(500).json({ error: err instanceof Error ? err.message : "Server error" });
    }
  });

  return app;
}
