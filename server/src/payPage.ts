/**
 * The pay page: a web page, no app or sign-in needed, where someone on a settled bill or trip sees
 * what they owe and pays in one tap. The settle-up text links each person to their own page.
 *
 * Privacy:
 *  - Each link carries a long random code, stored only as a hash. It works for one person, on one
 *    settle-up, and stops working after PAY_LINK_DAYS (default 60) or when the bill is reopened.
 *  - The page shows only that person's own payments and share. It never shows anyone's phone
 *    number or email, so payment buttons that would need one (Apple Cash, Venmo by phone) aren't offered.
 *  - Search engines are told not to index it, browsers not to cache it or send it on as a referrer.
 *  - The only thing it can change is marking the holder's own payment as made.
 */
import { randomBytes } from "node:crypto";
import { payLinks } from "../../app/src/payLinks.ts";
import { METHOD_NAME, quickPayOptions, type Method, type PayPerson } from "../../app/src/quickPay.ts";
import { db } from "./db.ts";
import { hashToken } from "./pii.ts";

const DAY = 86_400_000;
const linkDays = () => Number(process.env.PAY_LINK_DAYS ?? 60);

/** Where pay links point. Without PUBLIC_URL in production, texts go out without a link. */
export function publicBaseUrl(): string | null {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, "");
  if (process.env.NODE_ENV === "production") return null;
  return `http://localhost:${process.env.PORT ?? 4000}`;
}

/** A new link for one person's share of this settle-up. Returns the full URL, or null if links are off. */
export function createPayLink(tripId: string, userId: string, settleRound: number): string | null {
  const base = publicBaseUrl();
  if (!base) return null;
  const token = randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO pay_links (token_hash, trip_id, user_id, settle_round, expires_at) VALUES (?, ?, ?, ?, ?)").run(
    hashToken(token),
    tripId,
    userId,
    settleRound,
    new Date(Date.now() + linkDays() * DAY).toISOString(),
  );
  return `${base}/p/${token}`;
}

/** The person and settle-up a link is for, if it's still good. */
export function lookupPayLink(token: string): { tripId: string; userId: string } | null {
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const row = db
    .prepare(
      `SELECT l.trip_id AS tripId, l.user_id AS userId, l.expires_at AS expiresAt, l.settle_round AS round, t.settle_round AS current, t.status
       FROM pay_links l JOIN trips t ON t.id = l.trip_id WHERE l.token_hash = ?`,
    )
    .get(hashToken(token)) as unknown as
    | { tripId: string; userId: string; expiresAt: string; round: number; current: number; status: string }
    | undefined;
  if (!row || Date.parse(row.expiresAt) < Date.now() || row.status !== "settled" || row.round !== row.current) return null;
  return { tripId: row.tripId, userId: row.userId };
}

export const PAGE_HEADERS: Record<string, string> = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  // No scripts at all; styles are inline; the one form posts back here.
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const money = (c: number) => "$" + (c / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Ways to pay that work from a web page without revealing a phone number or email. */
function webOptions(payer: PayPerson, payee: PayPerson, amountCents: number, note: string): { method: Method; href?: string; reason: string }[] {
  const out: { method: Method; href?: string; reason: string }[] = [];
  for (const o of quickPayOptions(payer, payee, "web")) {
    if (o.method === "apple") continue;
    if (o.method === "venmo" && !payee.venmoUsername) continue;
    if (o.method === "paypal" && !payee.paypalUsername) continue;
    const links = payLinks(o.method, { payee, amountCents, note });
    out.push({ method: o.method, href: links.web, reason: o.reason });
  }
  return out;
}

interface View {
  title: string;
  kind: string;
  members: (PayPerson & { id: string })[];
  people: { userId: string; spentCents: number; paidCents: number }[];
  transfers: { from: string; to: string; fromName: string; toName: string; amountCents: number; paid: { method: string | null } | null }[] | null;
}

function layout(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)} · SplitBill</title>
<style>
:root{--ink:#0E2238;--muted:#5B6B7F;--line:#D9E6F2;--bg:#F3F8FD;--accent:#8FD3F7;--blue:#1C7CC4;--owe:#D23A52;--ok:#0F5E8F;--okbg:#E2F2FC}
*{box-sizing:border-box}body{margin:0;font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--bg)}
main{max-width:440px;margin:0 auto;padding:28px 18px 40px}
.brand{font-weight:800;font-size:18px;margin-bottom:18px}
.card{background:#fff;border:1px solid var(--line);border-radius:18px;padding:18px;margin-bottom:14px}
.hero{border:2px solid var(--blue)}
.eyebrow{font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.big{font-size:26px;font-weight:800;line-height:1.2;margin:6px 0 12px}.owe{color:var(--owe)}.owed{color:var(--blue)}
.btn{display:block;width:100%;text-align:center;text-decoration:none;font-weight:700;font-size:17px;border-radius:26px;padding:14px;margin-top:10px;border:0;cursor:pointer}
.primary{background:var(--accent);color:var(--ink)}.secondary{background:#fff;color:var(--blue);border:1.5px solid var(--accent)}
.muted{color:var(--muted);font-size:14px}.reason{color:var(--muted);font-size:14px;text-align:center;margin-top:6px}
.row{display:flex;justify-content:space-between;gap:12px;padding:6px 0}
.paid{color:var(--ok);font-weight:700}.chip{font-size:13px;font-weight:700;color:var(--ok);background:var(--okbg);border-radius:12px;padding:2px 10px}
select{width:100%;font-size:16px;padding:12px;border-radius:12px;border:1px solid var(--line);background:#fff;margin-top:10px;color:var(--ink)}
details summary{color:var(--blue);font-weight:700;cursor:pointer;margin-top:12px}
</style></head><body><main><div class="brand">SplitBill</div>${body}</main></body></html>`;
}

export function expiredPage(): string {
  return layout(
    "Link expired",
    `<div class="card"><div class="big">This link has expired</div><p class="muted">Pay links work for ${linkDays()} days, and stop when a bill is reopened. Ask whoever started the bill to send it again, or open SplitBill.</p></div>`,
  );
}

/** One person's page: what they owe (with pay buttons), what they're owed, and their share. */
/** `formAction`: where "Mark as paid" posts, the full path (`/p/<code>/paid`). */
export function renderPayPage(view: View, viewerId: string, appUrl: string, formAction: string, notice?: string): string {
  const me = view.members.find((m) => m.id === viewerId);
  if (!me) return expiredPage();
  const person = (id: string) => view.members.find((m) => m.id === id);
  const iOwe = (view.transfers ?? []).filter((x) => x.from === viewerId);
  const owedToMe = (view.transfers ?? []).filter((x) => x.to === viewerId);
  const mine = view.people.find((p) => p.userId === viewerId);
  const what = view.kind === "bill" ? "bill" : "trip";

  const owe = iOwe
    .map((x) => {
      if (x.paid) {
        const by = x.paid.method && x.paid.method in METHOD_NAME ? ` by ${METHOD_NAME[x.paid.method as Method]}` : "";
        return `<div class="row"><span class="paid">✓ You paid ${esc(x.toName)} ${money(x.amountCents)}${esc(by)}</span></div>`;
      }
      const payee = person(x.to);
      const opts = payee ? webOptions(me, payee, x.amountCents, view.title) : [];
      const [first, ...rest] = opts;
      const button = (o: (typeof opts)[number], cls: string) =>
        o.href
          ? `<a class="btn ${cls}" href="${esc(o.href)}" rel="noopener noreferrer">Pay ${money(x.amountCents)} with ${esc(METHOD_NAME[o.method])}</a>`
          : `<div class="btn ${cls}" role="note">Pay ${esc(x.toName)} ${money(x.amountCents)} in cash</div>`;
      return `<div class="big owe">You owe ${esc(x.toName)} ${money(x.amountCents)}</div>
${first ? button(first, "primary") + `<div class="reason">${esc(first.reason)}</div>` : `<p class="muted">${esc(x.toName)} hasn't set up a way to get paid online. Pay them however you usually do.</p>`}
${rest.length ? `<details><summary>Other ways ${esc(x.toName)} takes (${rest.length})</summary>${rest.map((o) => button(o, "secondary")).join("")}</details>` : ""}
<form method="post" action="${esc(formAction)}"><input type="hidden" name="to" value="${esc(x.to)}">
<select name="method" aria-label="How you paid">${[...opts.map((o) => o.method), ...(opts.some((o) => o.method === "cash") ? [] : (["cash"] as Method[]))]
        .map((m) => `<option value="${m}">I paid with ${esc(METHOD_NAME[m])}</option>`)
        .join("")}<option value="">I paid another way</option></select>
<button class="btn secondary" type="submit">Mark as paid</button></form>`;
    })
    .join("");

  const owed = owedToMe
    .map((x) =>
      x.paid
        ? `<div class="row"><span class="paid">✓ ${esc(x.fromName)} paid you ${money(x.amountCents)}</span></div>`
        : `<div class="row"><span class="owed"><b>${esc(x.fromName)} owes you ${money(x.amountCents)}</b></span><span class="muted">Not paid yet</span></div>`,
    )
    .join("");

  const body = `${notice ? `<div class="card"><span class="chip">${esc(notice)}</span></div>` : ""}
<div class="card hero"><div class="eyebrow">${esc(view.title)} is settled</div>
<div class="muted">Your share: ${money(mine?.spentCents ?? 0)} · You paid: ${money(mine?.paidCents ?? 0)}</div>
${owe}${owed}${!iOwe.length && !owedToMe.length ? `<div class="big">You're all square</div><p class="muted">Nothing to pay on this ${what}.</p>` : ""}</div>
<div class="card"><b>Split your next bill by just talking.</b><p class="muted">Take a picture of the receipt and say who had what. SplitBill does the math.</p>
<a class="btn secondary" href="${esc(appUrl)}" rel="noopener noreferrer">Get SplitBill</a></div>
<p class="muted">This page is just for you. Please don't share the link.</p>`;
  return layout(view.title, body);
}
