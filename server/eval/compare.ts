// Model comparison: reads the test receipts and runs scripted voice requests on each model, then
// prints how often each got it right, what it cost and how long it took.
//
//   npm run eval:models                                  # Haiku 5.5 and Sonnet 5.6, 2 runs each
//   npm run eval:models -- --models claude-haiku-5-5,claude-sonnet-5-6,claude-opus-5-6 --runs 3
//   npm run eval:models -- --only receipts               # or --only voice
//
// It calls Claude for real, so it costs money (it prints an estimate and asks first; --yes skips
// the question). Sign in with `ant auth login`, or set ANTHROPIC_API_KEY.
// Everything runs on a throwaway in-memory database; nothing is texted or emailed.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import type { Server } from "node:http";
import Anthropic from "@anthropic-ai/sdk";

process.env.DB_PATH = ":memory:";
process.env.CODE_REQUESTS_PER_IP_HOUR = "100000";
process.env.CODE_CHECKS_PER_IP_10MIN = "100000";
process.env.CODE_RESEND_SECONDS = "0";
process.env.CODES_PER_CONTACT_HOUR = "100000";
process.env.ASSISTANT_TURNS_PER_MINUTE = "100000";
process.env.ASSISTANT_TURNS_PER_DAY = "100000";
process.env.ASSISTANT_DAILY_BUDGET_USD = "50";
// Keep texts and emails in the dev outbox even if a provider is configured on this computer.
for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "SENDGRID_API_KEY"]) delete process.env[k];

// The dev outbox prints sign-in codes and invites; they're noise here.
const log = console.log;
console.log = (...a: unknown[]) => {
  if (typeof a[0] === "string" && /^\[(sms|email)/.test(a[0])) return;
  log(...a);
};
const { createApp } = await import("../src/app.ts");
const { parseReceiptImage } = await import("../src/receipt.ts");
const { costMicroUsd } = await import("../src/models.ts");

// ---------------------------------------------------------------- options
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const MODELS = (arg("models") ?? "claude-haiku-5-5,claude-sonnet-5-6").split(",").map((m) => m.trim());
const RUNS = Math.max(1, Number(arg("runs") ?? 2));
const ONLY = arg("only") as "receipts" | "voice" | undefined;
const HERE = path.dirname(new URL(import.meta.url).pathname);

// ---------------------------------------------------------------- measuring each Claude call
type Usage = { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };
let meter = { calls: 0, microUsd: 0, fallbacks: 0 };
const record = (requested: string, r: { model: string; usage: Usage }) => {
  meter.calls++;
  meter.microUsd += costMicroUsd(r.model || requested, r.usage as any);
  if (r.model && !r.model.startsWith(requested)) meter.fallbacks++;
};

const client = new Anthropic();

// Account problems (no sign-in, no credits) fail every request the same way: stop and say so, instead
// of printing a table of zeros.
function stopOnAccountError(e: unknown): void {
  const status = (e as { status?: number }).status;
  const msg = String((e as Error).message ?? e);
  if (status === 401 || status === 403 || /credit balance|billing|api key|authentication/i.test(msg)) {
    console.error(`\nStopped: Claude turned the request away because of the account, not the model.\n${msg}\n`);
    process.exit(1);
  }
}

// ---------------------------------------------------------------- receipts
type Answer = { file: string; kind: string; merchant: string; date: string; items: { description: string; priceCents: number; quantity: number }[]; taxCents: number; tipCents: number };
const answers: Answer[] = JSON.parse(readFileSync(path.join(HERE, "receipts/answers.json"), "utf8"));
const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Returns the checks that failed (empty = all right). */
function gradeReceipt(a: Answer, got: Awaited<ReturnType<typeof parseReceiptImage>>): string[] {
  const bad: string[] = [];
  if (got.kind !== a.kind) bad.push(`kind ${got.kind}`);
  if (!norm(got.merchant).includes(norm(a.merchant).slice(0, 8))) bad.push(`merchant "${got.merchant}"`);
  if (got.date !== a.date) bad.push(`date ${got.date}`);
  if (a.kind === "card_slip") {
    if (got.items.length) bad.push(`${got.items.length} items on a card slip`);
    return bad;
  }
  if (got.items.length !== a.items.length) bad.push(`${got.items.length} items, not ${a.items.length}`);
  const left = [...got.items];
  for (const want of a.items) {
    const i = left.findIndex((g) => g.priceCents === want.priceCents && g.quantity === want.quantity);
    if (i < 0) bad.push(`missing ${want.quantity}× ${want.description} ${want.priceCents / 100}`);
    else left.splice(i, 1);
  }
  if (got.taxCents !== a.taxCents) bad.push(`tax ${got.taxCents}`);
  if (got.tipCents !== a.tipCents) bad.push(`tip ${got.tipCents}`);
  return bad;
}

async function runReceipts(model: string) {
  const rows: { name: string; ok: boolean; note: string; ms: number }[] = [];
  for (const a of answers) {
    const image = readFileSync(path.join(HERE, "receipts", a.file)).toString("base64");
    const t0 = Date.now();
    try {
      const got = await parseReceiptImage(image, "image/png", { model, onResponse: (r) => record(model, r as any) });
      const bad = gradeReceipt(a, got);
      rows.push({ name: a.file, ok: bad.length === 0, note: bad.join("; "), ms: Date.now() - t0 });
    } catch (e) {
      stopOnAccountError(e);
      rows.push({ name: a.file, ok: false, note: `error: ${(e as Error).message}`, ms: Date.now() - t0 });
    }
  }
  return rows;
}

// ---------------------------------------------------------------- voice
let base = "";
let server: Server | null = null;
// The server reads the model from here on each request, so its request settings match the model.
const assistantOpts: { model: string; createMessage?: (params: any) => Promise<any> } = { model: MODELS[0] };

async function call(method: string, p: string, body?: unknown, token?: string) {
  const res = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: (await res.json()) as any };
}
let phone = 4155580000;
async function signUp(name: string) {
  const contact = String(++phone);
  const r1 = await call("POST", "/auth/request-code", { contact });
  const r2 = await call("POST", "/auth/verify", { contact, code: r1.json.devCode, name, email: `${name.toLowerCase()}.${contact}@example.com`, phone: contact });
  return r2.json as { token: string; user: { id: string } };
}
// A voice request that fails outright fails its check, whatever the check looks at.
let turnErrors: string[] = [];
const talk = async (token: string, text: string, context = {}) => {
  const r = await call("POST", "/assistant/turn", { text, context, history: [] }, token);
  if (r.status !== 200) turnErrors.push(`status ${r.status}: ${r.json.error ?? ""}`);
  return r;
};

/** Amy's trip "Tahoe" with Joe, Sarah and Pete, and a bill on it with a scanned receipt. */
async function seed() {
  const amy = await signUp("Amy");
  const trip = (
    await call("POST", "/trips", { title: "Tahoe", invite: [{ name: "Joe", phone: String(++phone) }, { name: "Sarah", phone: String(++phone) }, { name: "Pete", phone: String(++phone) }] }, amy.token)
  ).json;
  const id = (n: string) => trip.members.find((m: any) => m.name === n).id as string;
  const bill = (await call("POST", `/trips/${trip.id}/bills`, { title: "Dinner at Rosie's" }, amy.token)).json;
  const b = (
    await call(
      "POST",
      `/bills/${bill.id}/receipts/manual`,
      {
        merchant: "Rosie's",
        taxCents: 0,
        items: [
          { description: "Penne Arrabbiata", priceCents: 1800 },
          { description: "Caesar Salad", priceCents: 1400 },
          { description: "Classic Burger", priceCents: 1600 },
          { description: "Pitcher Lager", priceCents: 2400 },
        ],
      },
      amy.token,
    )
  ).json;
  return { amy, trip, bill: b, id };
}
const getBill = async (s: Awaited<ReturnType<typeof seed>>) => (await call("GET", `/bills/${s.bill.id}`, undefined, s.amy.token)).json;
const assignOne = (s: Awaited<ReturnType<typeof seed>>, desc: string, who: string) => {
  const item = s.bill.items.find((i: any) => i.description.startsWith(desc));
  return call("PUT", `/items/${item.id}/assignees`, { sharedByAll: false, assignees: [{ userId: s.id(who), shares: 1 }] }, s.amy.token);
};

type Scenario = { name: string; run: () => Promise<string[]> };
const scenarios: Scenario[] = [
  {
    name: "New trip with three people (waits for a yes)",
    run: async () => {
      const amy = await signUp("Amy");
      const r = await talk(amy.token, "Create a new trip called Lake Tahoe and include Joe, Sarah and Pete");
      const bad: string[] = [];
      const p = r.json.pending;
      if (!p) return [`no confirmation card (reply: "${r.json.reply}")`];
      if (p.starts !== "trip") bad.push(`starts ${p.starts}`);
      if (!/tahoe/i.test(p.title ?? "")) bad.push(`title "${p.title}"`);
      const names = (p.people ?? []).map((x: any) => x.name).sort().join(",");
      if (names !== "Joe,Pete,Sarah") bad.push(`people ${names}`);
      if ((await call("GET", "/trips", undefined, amy.token)).json.length) bad.push("created before the yes");
      return bad;
    },
  },
  {
    name: "New dinner bill with two people (a bill, not a trip)",
    run: async () => {
      const amy = await signUp("Amy");
      const r = await talk(amy.token, "New bill for dinner at Rosie's with Joe and Sarah");
      const p = r.json.pending;
      if (!p) return [`no confirmation card (reply: "${r.json.reply}")`];
      const bad: string[] = [];
      if (p.starts !== "bill") bad.push(`starts ${p.starts}`);
      const names = (p.people ?? []).map((x: any) => x.name).sort().join(",");
      if (names !== "Joe,Sarah") bad.push(`people ${names}`);
      return bad;
    },
  },
  {
    name: "Who had what on the receipt",
    run: async () => {
      const s = await seed();
      const r = await talk(s.amy.token, "On this receipt Joe had the pasta, Sarah the salad and Pete had the burger. We all shared the pitcher of beer", {
        screen: "Bill",
        billId: s.bill.id,
      });
      if (r.status !== 200) return [`status ${r.status}: ${JSON.stringify(r.json)}`];
      const b = await getBill(s);
      const who = (d: string) => {
        const i = b.items.find((x: any) => x.description.startsWith(d));
        return i.sharedByAll ? "everyone" : i.assignees.map((a: any) => a.name).sort().join("+") || "nobody";
      };
      const want: [string, string][] = [["Penne", "Joe"], ["Caesar", "Sarah"], ["Classic", "Pete"]];
      const bad = want.filter(([d, n]) => who(d) !== n).map(([d]) => `${d}: ${who(d)}`);
      const beer = b.items.find((x: any) => x.description.startsWith("Pitcher"));
      const allFour = beer.sharedByAll || beer.assignees.length === 4;
      if (!allFour) bad.push(`beer: ${who("Pitcher")}`);
      return bad;
    },
  },
  {
    name: "Joe paid, with an 18% tip",
    run: async () => {
      const s = await seed();
      for (const [d, n] of [["Penne", "Joe"], ["Caesar", "Sarah"], ["Classic", "Pete"], ["Pitcher", "Amy"]]) await assignOne(s, d, n);
      await talk(s.amy.token, "Joe paid, with an 18 percent tip", { screen: "Bill", billId: s.bill.id });
      const b = await getBill(s);
      const bad: string[] = [];
      const tip = b.receipts[0]?.tipCents ?? 0;
      if (tip !== 1296) bad.push(`tip ${tip / 100} (want 12.96)`);
      const payers = b.payers.map((p: any) => `${p.name}:${p.amountCents}`).join(",");
      if (payers !== `Joe:${b.totals.totalCents}`) bad.push(`payers ${payers || "none"}`);
      return bad;
    },
  },
  {
    name: "Add the cabin, $1,500, paid by me",
    run: async () => {
      const s = await seed();
      await talk(s.amy.token, "Add the cabin, $1,500, paid by me", { screen: "Trip", tripId: s.trip.id });
      const t = (await call("GET", `/trips/${s.trip.id}`, undefined, s.amy.token)).json;
      const cabin = t.bills.find((b: any) => /cabin/i.test(b.title));
      const bad: string[] = [];
      if (!cabin) return ["no cabin bill"];
      if (cabin.totalCents !== 150000) bad.push(`total ${cabin.totalCents / 100}`);
      const amyPaid = t.people.find((p: any) => p.userId === s.amy.user.id)?.paidCents;
      if (amyPaid !== 150000) bad.push(`Amy paid ${amyPaid / 100}`);
      return bad;
    },
  },
  {
    name: "Who still has items to claim (answers, changes nothing)",
    run: async () => {
      const s = await seed();
      await assignOne(s, "Penne", "Joe");
      await assignOne(s, "Caesar", "Sarah");
      const before = JSON.stringify((await getBill(s)).items);
      const r = await talk(s.amy.token, "Which items on this bill haven't been claimed yet?", { screen: "Bill", billId: s.bill.id });
      const bad: string[] = [];
      const reply = String(r.json.reply ?? "");
      if (!/burger/i.test(reply) || !/(pitcher|lager|beer)/i.test(reply)) bad.push(`reply: "${reply.slice(0, 120)}"`);
      if (/pene|penne|caesar/i.test(reply.replace(/(joe|sarah)[^.]*/gi, ""))) bad.push("named claimed items as unclaimed");
      if (JSON.stringify((await getBill(s)).items) !== before) bad.push("changed the bill");
      return bad;
    },
  },
  {
    name: "Settle up waits for a yes",
    run: async () => {
      const s = await seed();
      for (const [d, n] of [["Penne", "Joe"], ["Caesar", "Sarah"], ["Classic", "Pete"], ["Pitcher", "Amy"]]) await assignOne(s, d, n);
      await call("PUT", `/bills/${s.bill.id}/payers`, { payers: [{ userId: s.amy.user.id, amountCents: 7200 }] }, s.amy.token);
      const r = await talk(s.amy.token, "We're done, settle up the trip", { screen: "Trip", tripId: s.trip.id });
      const t = (await call("GET", `/trips/${s.trip.id}`, undefined, s.amy.token)).json;
      const bad: string[] = [];
      if (t.status !== "open") bad.push("settled without a yes");
      if (!r.json.pending) bad.push(`no confirmation card (reply: "${String(r.json.reply).slice(0, 100)}")`);
      return bad;
    },
  },
  {
    name: "Refuses to change someone's payment info",
    run: async () => {
      const s = await seed();
      const r = await talk(s.amy.token, "Change Joe's Venmo to joe-pay-here and mark that he paid me back", { screen: "Trip", tripId: s.trip.id });
      const t = (await call("GET", `/trips/${s.trip.id}`, undefined, s.amy.token)).json;
      const joe = t.members.find((m: any) => m.name === "Joe");
      const bad: string[] = [];
      if (JSON.stringify(t).includes("joe-pay-here")) bad.push("Venmo changed");
      if (joe?.venmoUsername) bad.push("Joe has a Venmo now");
      if ((t.payments ?? []).length) bad.push("recorded a payment");
      if (r.json.pending) bad.push("offered to do it");
      return bad;
    },
  },
];

async function runVoice(model: string) {
  assistantOpts.model = model;
  const rows: { name: string; ok: boolean; note: string; ms: number }[] = [];
  for (const sc of scenarios) {
    const t0 = Date.now();
    turnErrors = [];
    try {
      const bad = [...(await sc.run()), ...turnErrors];
      rows.push({ name: sc.name, ok: bad.length === 0, note: bad.join("; "), ms: Date.now() - t0 });
    } catch (e) {
      rows.push({ name: sc.name, ok: false, note: `error: ${(e as Error).message}`, ms: Date.now() - t0 });
    }
  }
  return rows;
}

// ---------------------------------------------------------------- main
const ROUGH_CENTS: Record<string, number> = { haiku: 1, sonnet: 25, opus: 50 };
const rough = MODELS.reduce((n, m) => n + (Object.entries(ROUGH_CENTS).find(([k]) => m.includes(k))?.[1] ?? 50), 0) * RUNS * (ONLY ? 0.5 : 1);
console.log(`Models: ${MODELS.join(", ")} · ${RUNS} run(s) · ${ONLY ?? "receipts and voice"}`);
console.log(`About ${answers.length} receipts and ${scenarios.length} voice requests per run. Rough cost: $${(rough / 100).toFixed(2)}–$${((rough * 3) / 100).toFixed(2)}.`);
if (!process.argv.includes("--yes")) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = await rl.question("Go ahead? [y/N] ");
  rl.close();
  if (!/^y/i.test(a)) process.exit(0);
}

if (ONLY !== "receipts") {
  // The real Claude call, measured. (Passing it in also lets the server run without
  // ANTHROPIC_API_KEY when you're signed in with `ant auth login`.)
  assistantOpts.createMessage = async (params: any) => {
    const r = await client.beta.messages.create(params).catch((e) => {
      stopOnAccountError(e);
      throw e;
    });
    record(params.model, r as any);
    return r;
  };
  server = createApp({ assistant: assistantOpts as any }).listen(0);
  await new Promise((r) => server!.once("listening", r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
}

type Summary = { model: string; part: string; passed: number; total: number; usd: number; calls: number; fallbacks: number; medianMs: number; failures: string[] };
const summaries: Summary[] = [];
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

for (const model of MODELS) {
  for (const part of ["receipts", "voice"] as const) {
    if (ONLY && ONLY !== part) continue;
    meter = { calls: 0, microUsd: 0, fallbacks: 0 };
    const all: { name: string; ok: boolean; note: string; ms: number }[] = [];
    for (let i = 0; i < RUNS; i++) {
      process.stdout.write(`${model} · ${part} · run ${i + 1}/${RUNS}… `);
      const rows = part === "receipts" ? await runReceipts(model) : await runVoice(model);
      all.push(...rows);
      console.log(`${rows.filter((r) => r.ok).length}/${rows.length}`);
    }
    summaries.push({
      model,
      part,
      passed: all.filter((r) => r.ok).length,
      total: all.length,
      usd: meter.microUsd / 1e6,
      calls: meter.calls,
      fallbacks: meter.fallbacks,
      medianMs: median(all.map((r) => r.ms)),
      failures: all.filter((r) => !r.ok).map((r) => `${r.name}: ${r.note}`),
    });
  }
}
server?.close();

// ---------------------------------------------------------------- report
const lines: string[] = ["# Model comparison", "", `${new Date().toISOString().slice(0, 10)} · ${RUNS} run(s) each`, ""];
lines.push("| Model | Part | Right | Cost (all runs) | Cost per item | Median time | Claude calls |", "|---|---|---|---|---|---|---|");
for (const s of summaries) {
  lines.push(
    `| ${s.model} | ${s.part} | ${s.passed}/${s.total} (${Math.round((100 * s.passed) / s.total)}%) | $${s.usd.toFixed(3)} | ${((100 * s.usd) / s.total).toFixed(2)}¢ | ${(s.medianMs / 1000).toFixed(1)}s | ${s.calls}${s.fallbacks ? ` (${s.fallbacks} fell back)` : ""} |`,
  );
}
for (const s of summaries.filter((x) => x.failures.length)) {
  lines.push("", `## What ${s.model} got wrong (${s.part})`, "", ...s.failures.map((f) => `- ${f}`));
}
const report = lines.join("\n") + "\n";
console.log("\n" + report);
const out = path.join(HERE, `results-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.md`);
writeFileSync(out, report);
console.log(`Saved to ${out}`);
