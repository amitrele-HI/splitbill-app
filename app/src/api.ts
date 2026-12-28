import type { Method, PayPrefs } from "./quickPay";
import { Platform } from "react-native";

// Typed client for the SplitBill API. Set EXPO_PUBLIC_API_URL to your server,
// e.g. http://192.168.1.20:4000 when testing on a phone on your Wi-Fi.
// On web with no URL set, call the server that served the page.
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? (Platform.OS === "web" ? "" : "http://localhost:4000");

export interface User {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  registered: boolean;
  venmoUsername: string | null;
  paypalUsername: string | null;
  /** How they like to pay and get paid. Null until they set it. */
  payPrefs: PayPrefs | null;
}

export interface Member extends User {
  invitedBy: string | null;
  isCoordinator: boolean;
}

export interface Item {
  id: string;
  receiptId: string | null;
  description: string;
  priceCents: number;
  /** How many were ordered (3 martinis). Each assignee's `shares` is how many they had. */
  quantity: number;
  claimedUnits: number;
  /** Split evenly across everyone in the bill. */
  sharedByAll: boolean;
  /** "partial": only some of a multi-quantity item has been claimed. */
  status: "assigned" | "partial" | "unassigned";
  assignees: { userId: string; name: string; shares: number }[];
}

export interface Receipt {
  id: string;
  merchant: string | null;
  taxCents: number;
  tipCents: number;
  feesCents: number;
  printedTotalCents: number | null;
}

export interface Transfer {
  from: string;
  to: string;
  fromName: string;
  toName: string;
  amountCents: number;
}

export interface ShareLine {
  userId: string;
  name: string;
  subtotalCents: number;
  taxCents: number;
  tipCents: number;
  feesCents: number;
  totalCents: number;
  percentage: number;
}

export type BillStep = "add_receipt" | "assign_items" | "enter_payers" | "complete";

/** One bill on a trip (a receipt, the rental house, a grocery run...). */
export interface Bill {
  id: string;
  tripId: string;
  tripTitle: string;
  tripStatus: "open" | "settled";
  /** "bill" for a bill on its own (no trip around it). */
  tripKind: "trip" | "month" | "bill";
  title: string;
  currency: Currency;
  addedBy: string;
  createdAt: string;
  step: BillStep;
  /** Who was there: items can only go to these people. */
  members: Member[];
  /** Everyone on the trip: for editing who was there, and who paid. */
  tripMembers: Member[];
  receipts: Receipt[];
  items: Item[];
  payers: { userId: string; name: string; amountCents: number }[];
  totals: {
    subtotalCents: number;
    taxCents: number;
    tipCents: number;
    feesCents: number;
    totalCents: number;
    paidCents: number;
    unassignedCount: number;
  };
  /** Each person's share once the bill is complete. Settled with the rest of the trip. */
  split: { shares: ShareLine[]; balances: { userId: string; name: string; cents: number }[] } | null;
}

export type TripStep = "add_bills" | "in_progress" | "ready" | "settled";

export interface TripPerson {
  userId: string;
  name: string;
  spentCents: number;
  paidCents: number;
  /** Paid straight to friends, or received from them, outside the bills. */
  sentCents: number;
  receivedCents: number;
  /** Positive: the group owes them. Negative: they owe the group. */
  balanceCents: number;
}

export interface BillSummary {
  id: string;
  title: string;
  createdAt: string;
  addedBy: string;
  step: BillStep;
  totalCents: number;
  peopleCount: number;
  itemCount: number;
  unassignedCount: number;
  payers: { userId: string; name: string; amountCents: number }[];
  /** Added from one of the home's monthly bills. */
  recurring: boolean;
  /** null until the bill is complete. */
  myShareCents: number | null;
}

/** Only USD for now; the field is a placeholder for currency conversion later. */
export type Currency = "USD";

export interface Trip {
  id: string;
  title: string;
  status: "open" | "settled";
  currency: Currency;
  coordinatorId: string;
  createdAt: string;
  settledAt: string | null;
  step: TripStep;
  /** "month": one month of a shared home. */
  kind: "trip" | "month" | "bill";
  household: { id: string; title: string } | null;
  period: string | null;
  periodLabel: string | null;
  /** Monthly bills that change (utilities) still waiting for this month's amount. */
  recurringDue: { recurringId: string; title: string; paidBy: string; paidByName: string }[];
  members: Member[];
  bills: BillSummary[];
  incompleteCount: number;
  /** What was changed by voice (AI version), newest first. */
  voiceActivity?: { userId: string; name: string; summary: string; createdAt: string }[];
  people: TripPerson[];
  totalSpentCents: number;
  /** The settle-up. Once settled, each one shows whether it has been marked as paid. */
  transfers: TripTransfer[] | null;
  allPaid: boolean;
  /** Friends paying each other back partway through, already counted in `people`. */
  payments: Payment[];
}

export interface TripTransfer extends Transfer {
  paid: { paymentId: string; markedBy: string; at: string; method: Method | null } | null;
}

export interface Payment {
  id: string;
  from: string;
  fromName: string;
  to: string;
  toName: string;
  amountCents: number;
  createdBy: string;
  createdAt: string;
}

export interface TripSummary {
  id: string;
  /** "bill": a bill on its own (dinner out), opened straight on the bill screen. */
  kind: "trip" | "bill";
  billId: string | null;
  title: string;
  status: "open" | "settled";
  createdAt: string;
  coordinatorId: string;
  memberCount: number;
  billCount: number;
  /** Settled trips: settle-up payments not yet marked as paid. */
  unpaidCount: number | null;
}

export interface Recurring {
  id: string;
  title: string;
  /** null: changes every month and is entered then. */
  amountCents: number | null;
  paidBy: string;
  paidByName: string;
  /** Uneven split (rent by room size); null splits evenly among everyone. */
  shares: { userId: string; name: string; count: number }[] | null;
}

export interface MonthSummary {
  id: string;
  period: string;
  label: string;
  status: "open" | "settled";
  step: TripStep;
  totalSpentCents: number;
  billCount: number;
  dueCount: number;
  myBalanceCents: number;
  unpaidCount: number | null;
}

export interface Household {
  id: string;
  title: string;
  currency: Currency;
  coordinatorId: string;
  createdAt: string;
  members: Member[];
  recurring: Recurring[];
  /** Newest first. */
  months: MonthSummary[];
  currentMonthId: string | null;
  currentPeriod: string;
}

export interface HouseholdSummary {
  id: string;
  title: string;
  coordinatorId: string;
  createdAt: string;
  memberCount: number;
  recurringCount: number;
  currentLabel: string;
  currentSpentCents: number;
  myBalanceCents: number;
  openPastMonths: number;
}

export type RecurringInput = {
  title: string;
  amountCents: number | null;
  paidBy: string;
  shares?: { userId: string; count: number }[] | null;
};

/** What the voice assistant did or wants to do (AI version). */
export interface AssistantReply {
  reply: string;
  /** `undoId`: tap Undo (or say "undo") within 30 minutes to put it back. */
  actions: { tool: string; ok: boolean; summary: string; undoId?: string }[];
  /** Messages other people or locks a trip: shown for the user to confirm. */
  pending?: AssistantPending;
  /** `scan`: the bill screen opens the camera for its receipt. */
  navigate?: { screen: "Trip" | "Bill"; id: string; title: string; scan?: "camera" };
}
/** A person on a confirm card. `needsContact`: named by voice only, so the phone picks their contact. */
export interface PendingPerson {
  name: string;
  phone: string | null;
  email: string | null;
  needsContact: boolean;
}
export interface AssistantPending {
  id: string;
  summary: string;
  kind?: "people" | "plain";
  /** The trip's or bill's name, when starting one. */
  title?: string;
  /** What the confirm button starts. */
  starts?: "trip" | "bill";
  people?: PendingPerson[];
}
/** A contact picked on the card for person number `index`. */
export type PickedContact = { index: number; phone?: string; email?: string };
export interface AssistantContext {
  screen?: string;
  tripId?: string;
  billId?: string;
}

export interface Contact {
  name?: string;
  email?: string;
  phone?: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

let authToken: string | null = null;
export const setAuthToken = (t: string | null) => {
  authToken = t;
};

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  // eas.json ships with a placeholder; a build made before it's filled in can't reach anything.
  if (API_URL.includes("REPLACE-WITH")) {
    throw new Error("This build isn't connected to a server yet. Set EXPO_PUBLIC_API_URL in eas.json and rebuild.");
  }
  const res = await fetch(API_URL + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, json.error ?? `Request failed (${res.status})`, json);
  return json as T;
}

export const api = {
  requestCode: (contact: string) =>
    request<{ sent: boolean; devCode?: string }>("POST", "/auth/request-code", {
      contact,
    }),
  verify: (body: { contact: string; code: string; name?: string; email?: string; phone?: string }) =>
    request<{ token: string; user: User }>("POST", "/auth/verify", body),
  me: () => request<User>("GET", "/me"),
  updateMe: (patch: { name?: string; venmoUsername?: string; paypalUsername?: string; payPrefs?: PayPrefs | null }) =>
    request<User>("PATCH", "/me", patch),

  listTrips: () => request<TripSummary[]>("GET", "/trips"),
  createTrip: (title: string, invite: Contact[]) => request<Trip>("POST", "/trips", { title, invite }),
  /** A bill on its own: dinner with friends, no trip around it. */
  createSingleBill: (title: string, invite: Contact[]) => request<Bill>("POST", "/bills", { title, invite }),
  getTrip: (id: string) => request<Trip>("GET", `/trips/${id}`),
  invite: (tripId: string, contacts: Contact[]) => request<Trip>("POST", `/trips/${tripId}/members`, { contacts }),
  settleTrip: (id: string) => request<Trip>("POST", `/trips/${id}/settle`),
  reopenTrip: (id: string) => request<Trip>("POST", `/trips/${id}/reopen`),
  /** Partway through the trip: someone paid a friend back. */
  recordPayment: (tripId: string, body: { from: string; to: string; amountCents: number }) =>
    request<Trip>("POST", `/trips/${tripId}/payments`, body),
  /** After settling: mark one settle-up payment as done. */
  markPaid: (tripId: string, from: string, to: string, method?: Method) =>
    request<Trip>("POST", `/trips/${tripId}/transfers/paid`, { from, to, method }),
  deletePayment: (paymentId: string) => request<Trip>("DELETE", `/payments/${paymentId}`),

  // Voice assistant (AI version)
  assistantStatus: () => request<{ available: boolean; reason?: string; message?: string }>("GET", "/assistant/status"),
  assistantUndo: (id: string) => request<AssistantReply>("POST", "/assistant/undo", { id }),
  assistantTurn: (text: string, context: AssistantContext, history: { role: "user" | "assistant"; text: string }[]) =>
    request<AssistantReply>("POST", "/assistant/turn", { text, context, history }),
  assistantConfirm: (id: string, accept: boolean, contacts: PickedContact[] = []) =>
    request<AssistantReply>("POST", "/assistant/confirm", { id, accept, contacts }),

  // Shared homes: each month is a trip-like settle-up.
  listHouseholds: () => request<HouseholdSummary[]>("GET", "/households"),
  createHousehold: (title: string, invite: Contact[]) => request<Household>("POST", "/households", { title, invite }),
  getHousehold: (id: string) => request<Household>("GET", `/households/${id}`),
  inviteToHousehold: (id: string, contacts: Contact[]) => request<Household>("POST", `/households/${id}/members`, { contacts }),
  startMonth: (id: string, period: string) => request<Trip>("POST", `/households/${id}/months`, { period }),
  addRecurring: (householdId: string, body: RecurringInput) =>
    request<Household>("POST", `/households/${householdId}/recurring`, body),
  updateRecurring: (id: string, body: Partial<RecurringInput>) => request<Household>("PATCH", `/recurring/${id}`, body),
  deleteRecurring: (id: string) => request<Household>("DELETE", `/recurring/${id}`),
  /** This month's amount for a bill that changes. */
  fillRecurring: (monthId: string, recurringId: string, amountCents: number) =>
    request<Trip>("POST", `/trips/${monthId}/recurring/${recurringId}`, { amountCents }),
  skipRecurring: (monthId: string, recurringId: string) => request<Trip>("POST", `/trips/${monthId}/recurring/${recurringId}/skip`),

  /** `people` left out: everyone on the trip. */
  createBill: (tripId: string, title: string, people?: string[]) =>
    request<Bill>("POST", `/trips/${tripId}/bills`, { title, people }),
  /** Split evenly among `people`, or by `counts` (e.g. nights stayed) when given. */
  addExpense: (
    tripId: string,
    body: { title: string; amountCents: number; paidBy: string; people?: string[]; counts?: { userId: string; count: number }[] },
  ) =>
    request<Bill>("POST", `/trips/${tripId}/expenses`, body),
  getBill: (id: string) => request<Bill>("GET", `/bills/${id}`),
  renameBill: (id: string, title: string) => request<Bill>("PATCH", `/bills/${id}`, { title }),
  deleteBill: (id: string) => request<Trip>("DELETE", `/bills/${id}`),
  setBillPeople: (id: string, people: string[]) => request<Bill>("PUT", `/bills/${id}/people`, { people }),

  uploadReceipt: (id: string, imageBase64: string, mediaType: string) =>
    request<Bill>("POST", `/bills/${id}/receipts`, { imageBase64, mediaType }),
  updateReceipt: (receiptId: string, patch: Partial<Pick<Receipt, "taxCents" | "tipCents" | "feesCents">>) =>
    request<Bill>("PATCH", `/receipts/${receiptId}`, patch),
  addManualReceipt: (id: string) =>
    request<Bill>("POST", `/bills/${id}/receipts/manual`, { merchant: "Manual entry", items: [] }),

  addItem: (id: string, description: string, priceCents: number, quantity: number, receiptId?: string) =>
    request<Bill>("POST", `/bills/${id}/items`, { description, priceCents, quantity, receiptId }),
  updateItem: (itemId: string, patch: { description?: string; priceCents?: number; quantity?: number }) =>
    request<Bill>("PATCH", `/items/${itemId}`, patch),
  deleteItem: (itemId: string) => request<Bill>("DELETE", `/items/${itemId}`),
  /** Without `units`, toggles your claim. With it, sets how many of a multi-quantity item you had. */
  claimItem: (itemId: string, units?: number) =>
    request<Bill>("POST", `/items/${itemId}/claim`, units === undefined ? undefined : { units }),
  assignItem: (itemId: string, assignees: { userId: string; shares: number }[]) =>
    request<Bill>("PUT", `/items/${itemId}/assignees`, { assignees }),
  shareWithEveryone: (itemId: string) =>
    request<Bill>("PUT", `/items/${itemId}/assignees`, { sharedByAll: true }),

  setPayers: (id: string, payers: { userId: string; amountCents: number }[]) =>
    request<Bill>("PUT", `/bills/${id}/payers`, { payers }),
};
