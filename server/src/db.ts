import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { blindIndex, decrypt, encrypt } from "./pii.ts";

export const db = new DatabaseSync(process.env.DB_PATH ?? "vacationsplit.db");

db.exec(`
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

-- Users invited but not yet signed up have registered = 0 and may be missing
-- some of name/email/phone. They are completed (or merged) at sign-up.
-- Personal data is never stored readably (see pii.ts):
--   *_enc   AES-256-GCM ciphertext
--   *_hash  keyed hash (blind index) used to look people up by email or phone
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name_enc TEXT,
  email_enc TEXT,
  email_hash TEXT UNIQUE,
  phone_enc TEXT,
  phone_hash TEXT UNIQUE,
  venmo_enc TEXT,
  paypal_enc TEXT,
  registered INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One-time sign-in codes, keyed by the hashed email/phone. The code is hashed too.
CREATE TABLE IF NOT EXISTS login_codes (
  contact_hash TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);

-- Only a hash of each session token is kept, so a copy of the database can't be used to sign in.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A trip (vacation) groups many bills. Nothing is settled until the trip ends.
CREATE TABLE IF NOT EXISTS trips (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  coordinator_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'open',          -- open | settled
  -- Currency everything is settled in. Only USD for now (see CURRENCIES in app.ts).
  currency TEXT NOT NULL DEFAULT 'USD',
  settlement_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  settled_at TEXT,
  -- Goes up by one each time the trip is settled, so payments can be matched to that settle-up.
  settle_round INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS trip_members (
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  invited_by TEXT REFERENCES users(id),
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (trip_id, user_id)
);

-- One bill on a trip: a restaurant receipt, a grocery run, the rental house...
-- (The table keeps its SplitBill name; "transaction" = bill.)
CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  coordinator_id TEXT NOT NULL REFERENCES users(id),  -- who added the bill
  -- Currency the bill was paid in. Placeholder: always the trip's currency until conversion exists.
  currency TEXT NOT NULL DEFAULT 'USD',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Who was there for a bill: a subset of the trip's members. Items can only be
-- assigned to these people, and "share with everyone" means everyone here.
CREATE TABLE IF NOT EXISTS members (
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  invited_by TEXT REFERENCES users(id),
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (transaction_id, user_id)
);

CREATE TABLE IF NOT EXISTS receipts (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  uploaded_by TEXT NOT NULL REFERENCES users(id),
  merchant TEXT,
  image_path TEXT,
  tax_cents INTEGER NOT NULL DEFAULT 0,
  tip_cents INTEGER NOT NULL DEFAULT 0,
  fees_cents INTEGER NOT NULL DEFAULT 0,
  printed_total_cents INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  receipt_id TEXT REFERENCES receipts(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  -- How many were ordered (3 martinis); people claim individual units.
  quantity INTEGER NOT NULL DEFAULT 1,
  -- 1 = split evenly across everyone on the bill.
  shared_by_all INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS item_assignments (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  shares INTEGER NOT NULL DEFAULT 1,
  assigned_by TEXT REFERENCES users(id),
  PRIMARY KEY (item_id, user_id)
);

CREATE TABLE IF NOT EXISTS payers (
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  amount_cents INTEGER NOT NULL,
  PRIMARY KEY (transaction_id, user_id)
);

-- Money one friend has paid another, outside the bills: paying back partway through the trip,
-- or a settle-up payment marked as done. Every payment counts toward balances while the trip is open.
-- settle_round is set when the payment was marked against that round's settle-up.
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  from_id TEXT NOT NULL REFERENCES users(id),
  to_id TEXT NOT NULL REFERENCES users(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  settle_round INTEGER,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// Pay page links (see payPage.ts): one per person per settle-up, stored as a hash of the code.
db.exec(`
CREATE TABLE IF NOT EXISTS pay_links (
  token_hash TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  settle_round INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// A shared home (roommates). Each calendar month is its own trip (kind 'month') that settles at month end.
// A standalone bill (dinner with friends, no trip around it) is a trip of kind 'bill' holding that one bill.
db.exec(`
CREATE TABLE IF NOT EXISTS households (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  coordinator_id TEXT NOT NULL REFERENCES users(id),
  currency TEXT NOT NULL DEFAULT 'USD',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS household_members (
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  invited_by TEXT REFERENCES users(id),
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (household_id, user_id)
);

-- A bill that comes every month: rent, electricity... One roommate usually pays it.
-- amount_cents NULL means it changes month to month and is entered each month.
-- shares_json: [{userId, count}] for an uneven split (rent by room size); NULL splits evenly.
CREATE TABLE IF NOT EXISTS recurring_expenses (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  amount_cents INTEGER,
  paid_by TEXT NOT NULL REFERENCES users(id),
  shares_json TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- What happened to each recurring bill in each month: added (bill_id), waiting for its amount (due), or skipped.
CREATE TABLE IF NOT EXISTS recurring_instances (
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  recurring_id TEXT NOT NULL REFERENCES recurring_expenses(id) ON DELETE CASCADE,
  status TEXT NOT NULL,                        -- added | due | skipped
  bill_id TEXT REFERENCES transactions(id) ON DELETE SET NULL,
  PRIMARY KEY (trip_id, recurring_id)
);
`);

// Columns added after the first release; ALTER fails harmlessly if they already exist.
for (const [table, col] of [
  ["trips", "settle_round INTEGER NOT NULL DEFAULT 0"],
  // 'trip', or 'month' for one month of a shared home.
  ["trips", "kind TEXT NOT NULL DEFAULT 'trip'"],
  ["trips", "household_id TEXT REFERENCES households(id) ON DELETE CASCADE"],
  ["trips", "period TEXT"], // YYYY-MM for a month
  ["transactions", "recurring_id TEXT REFERENCES recurring_expenses(id) ON DELETE SET NULL"],
  // Quick pay: how someone likes to pay and get paid (encrypted JSON), and how a payment was made.
  ["users", "pay_prefs_enc TEXT"],
  ["payments", "method TEXT"],
]) {
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col}`);
  } catch {
    // already there
  }
}
// Voice assistant (AI version): what was changed by voice on each trip (summary is encrypted),
// and what the assistant cost each day, for the daily spending cap.
db.exec(`
CREATE TABLE IF NOT EXISTS assistant_activity (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS assistant_activity_trip ON assistant_activity(trip_id, created_at);
CREATE TABLE IF NOT EXISTS assistant_usage (
  day TEXT PRIMARY KEY,
  calls INTEGER NOT NULL DEFAULT 0,
  cost_micro_usd INTEGER NOT NULL DEFAULT 0
);
`);
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS trips_household_period ON trips(household_id, period) WHERE household_id IS NOT NULL");

export const newId = () => randomUUID();

export function tx<T>(fn: () => T): T {
  db.exec("BEGIN");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/** A user with their personal data decrypted. Only ever held in memory. */
export interface UserRow {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  registered: number;
  venmo_username: string | null;
  paypal_username: string | null;
  /** Quick pay preferences, parsed: { levels, order, cashtag }. */
  pay_prefs: PayPrefsRow | null;
}

export interface PayPrefsRow {
  levels: Record<string, "preferred" | "ok" | "no">;
  order: string[];
  cashtag: string | null;
}

/** The encrypted columns as stored. Select `u.*` and pass rows through `readUser`. */
export interface StoredUser {
  id: string;
  name_enc: string | null;
  email_enc: string | null;
  phone_enc: string | null;
  venmo_enc: string | null;
  paypal_enc: string | null;
  pay_prefs_enc?: string | null;
  registered: number;
}

export function readUser<T extends StoredUser>(r: T): UserRow & Omit<T, keyof StoredUser> {
  const { name_enc, email_enc, phone_enc, venmo_enc, paypal_enc, pay_prefs_enc, ...rest } = r;
  const prefs = decrypt(pay_prefs_enc ?? null, "pay_prefs");
  return {
    ...rest,
    name: decrypt(name_enc, "name") ?? "",
    email: decrypt(email_enc, "email"),
    phone: decrypt(phone_enc, "phone"),
    venmo_username: decrypt(venmo_enc, "venmo"),
    paypal_username: decrypt(paypal_enc, "paypal"),
    pay_prefs: prefs ? (JSON.parse(prefs) as PayPrefsRow) : null,
  } as UserRow & Omit<T, keyof StoredUser>;
}

export function getUser(id: string): UserRow | undefined {
  const r = db.prepare("SELECT * FROM users WHERE id = ?").get(id) as unknown as StoredUser | undefined;
  return r && readUser(r);
}

/** Look up by a normalised email or phone, via its blind index. */
export function findUserBy(field: "email" | "phone", value: string | null): UserRow | undefined {
  if (!value) return undefined;
  const r = db.prepare(`SELECT * FROM users WHERE ${field}_hash = ?`).get(blindIndex(value)) as unknown as StoredUser | undefined;
  return r && readUser(r);
}

export function insertUser(u: { name: string; email: string | null; phone: string | null; registered: boolean }): string {
  const id = newId();
  db.prepare(
    `INSERT INTO users (id, name_enc, email_enc, email_hash, phone_enc, phone_hash, registered)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    encrypt(u.name, "name"),
    encrypt(u.email, "email"),
    blindIndex(u.email),
    encrypt(u.phone, "phone"),
    blindIndex(u.phone),
    u.registered ? 1 : 0,
  );
  return id;
}

/** Update some of a user's fields. `undefined` leaves a field alone; `null` clears it. */
export function updateUser(
  id: string,
  patch: Partial<{
    name: string;
    email: string | null;
    phone: string | null;
    venmo: string | null;
    paypal: string | null;
    payPrefs: PayPrefsRow | null;
    registered: boolean;
  }>,
) {
  const sets: string[] = [];
  const args: (string | number | null)[] = [];
  const put = (col: string, v: string | number | null) => {
    sets.push(`${col} = ?`);
    args.push(v);
  };
  if (patch.name !== undefined) put("name_enc", encrypt(patch.name, "name"));
  if (patch.email !== undefined) {
    put("email_enc", encrypt(patch.email, "email"));
    put("email_hash", blindIndex(patch.email));
  }
  if (patch.phone !== undefined) {
    put("phone_enc", encrypt(patch.phone, "phone"));
    put("phone_hash", blindIndex(patch.phone));
  }
  if (patch.venmo !== undefined) put("venmo_enc", encrypt(patch.venmo, "venmo"));
  if (patch.paypal !== undefined) put("paypal_enc", encrypt(patch.paypal, "paypal"));
  if (patch.payPrefs !== undefined) put("pay_prefs_enc", encrypt(patch.payPrefs && JSON.stringify(patch.payPrefs), "pay_prefs"));
  if (patch.registered !== undefined) put("registered", patch.registered ? 1 : 0);
  if (!sets.length) return;
  db.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).run(...args, id);
}
