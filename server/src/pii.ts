/**
 * Encryption for personal data (names, emails, phone numbers, payment usernames,
 * receipt photos). The database and its backups only ever hold ciphertext and
 * keyed hashes, so a copy of them reveals nothing without the keys.
 *
 * Two keys, both 32 random bytes in base64, kept OUT of the database and the code:
 *   PII_ENCRYPTION_KEY  AES-256-GCM key for the values themselves.
 *   PII_INDEX_KEY       HMAC-SHA256 key for "blind indexes": a keyed hash of an
 *                       email or phone, so we can find a user without storing
 *                       the value in readable form. Without the key, the hash
 *                       can't be brute-forced from the (small) space of phone numbers.
 *
 * In production these should come from a secrets manager / KMS that only the
 * running server can read (see README, "Privacy"). The server refuses to start
 * in production without them. In development, keys are generated once into a
 * git-ignored file next to the database so local data survives restarts.
 *
 * Ciphertext format: "enc:v1:" + base64(iv[12] | tag[16] | ciphertext).
 * The "v1" leaves room to rotate keys later.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const PREFIX = "enc:v1:";

interface Keys {
  enc: Buffer;
  index: Buffer;
}

function parseKey(name: string, value: string): Buffer {
  const k = Buffer.from(value, "base64");
  if (k.length !== 32) throw new Error(`${name} must be 32 bytes, base64-encoded (openssl rand -base64 32)`);
  return k;
}

function loadKeys(): Keys {
  const enc = process.env.PII_ENCRYPTION_KEY;
  const index = process.env.PII_INDEX_KEY;
  if (enc && index) return { enc: parseKey("PII_ENCRYPTION_KEY", enc), index: parseKey("PII_INDEX_KEY", index) };
  if (process.env.NODE_ENV === "production") {
    throw new Error("PII_ENCRYPTION_KEY and PII_INDEX_KEY must be set in production. Refusing to start.");
  }
  const dbPath = process.env.DB_PATH ?? "vacationsplit.db";
  // Tests with an in-memory database get throwaway keys.
  if (dbPath === ":memory:") return { enc: randomBytes(32), index: randomBytes(32) };
  const file = `${dbPath}.dev-keys.json`;
  if (!existsSync(file)) {
    writeFileSync(
      file,
      JSON.stringify({ enc: randomBytes(32).toString("base64"), index: randomBytes(32).toString("base64") }),
      { mode: 0o600 },
    );
    console.warn(`Generated development encryption keys in ${file}. Do not use these in production.`);
  }
  const j = JSON.parse(readFileSync(file, "utf8")) as { enc: string; index: string };
  return { enc: parseKey("dev enc key", j.enc), index: parseKey("dev index key", j.index) };
}

const keys = loadKeys();

/** Encrypt a value. `field` is bound into the ciphertext so values can't be swapped between columns. */
export function encrypt(value: string, field: string): string;
export function encrypt(value: string | null, field: string): string | null;
export function encrypt(value: string | null, field: string): string | null {
  if (value === null) return null;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keys.enc, iv);
  c.setAAD(Buffer.from(field));
  const ct = Buffer.concat([c.update(value, "utf8"), c.final()]);
  return PREFIX + Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}

export function decrypt(value: string, field: string): string;
export function decrypt(value: string | null, field: string): string | null;
export function decrypt(value: string | null, field: string): string | null {
  if (value === null) return null;
  if (!value.startsWith(PREFIX)) throw new Error(`${field} is not encrypted`);
  const raw = Buffer.from(value.slice(PREFIX.length), "base64");
  const d = createDecipheriv("aes-256-gcm", keys.enc, raw.subarray(0, 12));
  d.setAAD(Buffer.from(field));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}

/** Keyed hash for looking up an email or phone without storing it readably. Input must already be normalised. */
export function blindIndex(value: string): string;
export function blindIndex(value: string | null): string | null;
export function blindIndex(value: string | null): string | null {
  if (value === null) return null;
  return createHmac("sha256", keys.index).update(value).digest("base64url");
}

/** Session tokens are random, so a plain SHA-256 is enough to make a stolen database useless for logging in. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("base64url");

const FILE_MAGIC = Buffer.from("VSENC1");

/** Encrypt a file's bytes (receipt photos). */
export function encryptBytes(data: Buffer): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keys.enc, iv);
  c.setAAD(FILE_MAGIC);
  const ct = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([FILE_MAGIC, iv, c.getAuthTag(), ct]);
}

export function decryptBytes(data: Buffer): Buffer {
  if (!data.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC)) throw new Error("File is not encrypted");
  const o = FILE_MAGIC.length;
  const d = createDecipheriv("aes-256-gcm", keys.enc, data.subarray(o, o + 12));
  d.setAAD(FILE_MAGIC);
  d.setAuthTag(data.subarray(o + 12, o + 28));
  return Buffer.concat([d.update(data.subarray(o + 28)), d.final()]);
}
