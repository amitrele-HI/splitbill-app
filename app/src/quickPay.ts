/**
 * Quick pay: the app picks how one friend pays another, from both people's preferences.
 * No React Native imports, so it's tested in plain Node with the server tests.
 *
 * Everyone marks each way to pay as Preferred (one at most), OK or Don't use. The same list covers
 * paying and getting paid. For each payment the options are tried in this order:
 *   1. A method you both prefer.
 *   2. The payer's preferred methods that the person being paid accepts.
 *   3. Anything you both accept, starting with the payee's favorites.
 * "Don't use" from either side is never offered, and a method is skipped when the person
 * being paid can't receive it (no username) or this phone can't use it (Apple Cash off iPhone).
 * If one doesn't work when tried (the app isn't installed), the next one is used.
 */

export type Method = "venmo" | "paypal" | "cashapp" | "apple" | "cash";
export type Level = "preferred" | "ok" | "no";

/** Default order, used for anyone who hasn't ranked their methods. */
export const METHODS: Method[] = ["venmo", "paypal", "cashapp", "apple", "cash"];

export const METHOD_NAME: Record<Method, string> = {
  venmo: "Venmo",
  paypal: "PayPal",
  cashapp: "Cash App",
  apple: "Apple Cash",
  cash: "Cash",
};

export const LEVEL_NAME: Record<Level, string> = { preferred: "Preferred", ok: "OK", no: "Don't use" };

export interface PayPrefs {
  levels: Partial<Record<Method, Level>>;
  /** The person's own ranking, best first. Methods not listed follow in the default order. */
  order: Method[];
  /** Cash App $cashtag, without the $. */
  cashtag?: string | null;
}

export interface PayPerson {
  name: string;
  email: string | null;
  phone: string | null;
  venmoUsername: string | null;
  paypalUsername: string | null;
  payPrefs?: PayPrefs | null;
}

export interface PayOption {
  method: Method;
  /** 4: the person being paid hasn't set this way up, but it can still reach them (check it's them). */
  tier: 1 | 2 | 3 | 4;
  /** Why this one, in a few words: "You both prefer Venmo". */
  reason: string;
}

/**
 * How someone feels about a method. People who haven't set preferences pay any way, and get
 * paid only the ways they've given a username for, plus cash.
 */
export function levelOf(person: PayPerson, method: Method, role: "pay" | "receive"): Level {
  const set = person.payPrefs?.levels?.[method];
  if (set) return set;
  if (role === "pay") return "ok";
  switch (method) {
    case "venmo":
      return person.venmoUsername ? "ok" : "no";
    case "paypal":
      return person.paypalUsername ? "ok" : "no";
    case "cashapp":
      return person.payPrefs?.cashtag ? "ok" : "no";
    case "cash":
      return "ok";
    default:
      // Apple Cash only once someone says they use it.
      return "no";
  }
}

/** Can money actually reach this person this way? */
export function canReceive(person: PayPerson, method: Method): boolean {
  switch (method) {
    case "venmo":
      return !!(person.venmoUsername || person.phone);
    case "paypal":
      return !!(person.paypalUsername || person.email);
    case "cashapp":
      return !!person.payPrefs?.cashtag;
    case "apple":
      return !!person.phone;
    case "cash":
      return true;
  }
}

/** Position in someone's ranking (lower is better). */
function rank(person: PayPerson, method: Method): number {
  const own = person.payPrefs?.order ?? [];
  const i = own.indexOf(method);
  return i >= 0 ? i : own.length + METHODS.indexOf(method);
}

/** The ways to pay, best first. `os` is the payer's phone ("ios", "android" or "web"). */
export function quickPayOptions(payer: PayPerson, payee: PayPerson, os: string): PayOption[] {
  const usable = METHODS.filter(
    (m) =>
      levelOf(payer, m, "pay") !== "no" &&
      levelOf(payee, m, "receive") !== "no" &&
      canReceive(payee, m) &&
      (m !== "apple" || os === "ios"),
  );
  const payerPrefers = (m: Method) => levelOf(payer, m, "pay") === "preferred";
  const payeePrefers = (m: Method) => levelOf(payee, m, "receive") === "preferred";
  const by = (...keys: ((m: Method) => number)[]) => (a: Method, b: Method) => {
    for (const k of keys) if (k(a) !== k(b)) return k(a) - k(b);
    return 0;
  };
  const payeeRank = (m: Method) => rank(payee, m);
  const payerRank = (m: Method) => rank(payer, m);
  const name = payee.name;

  const tier1 = usable.filter((m) => payerPrefers(m) && payeePrefers(m)).sort(by(payeeRank, payerRank));
  const tier2 = usable.filter((m) => payerPrefers(m) && !payeePrefers(m)).sort(by(payerRank, payeeRank));
  const tier3 = usable
    .filter((m) => !payerPrefers(m))
    .sort(by((m) => (payeePrefers(m) ? 0 : 1), payeeRank, payerRank));

  return [
    ...tier1.map((m) => ({ method: m, tier: 1 as const, reason: `You both prefer ${METHOD_NAME[m]}` })),
    ...tier2.map((m) => ({ method: m, tier: 2 as const, reason: `Your favorite, and ${name} takes it` })),
    ...tier3.map((m) => ({
      method: m,
      tier: 3 as const,
      reason: payeePrefers(m) ? `${name}'s favorite, and you take it` : `You both take ${METHOD_NAME[m]}`,
    })),
  ];
}

/**
 * Every other way you could still pay, for when you want to choose: ways the person being paid
 * hasn't set up but that can reach them (Venmo by phone, PayPal by email). Never a way either of
 * you marked Don't use.
 */
export function otherWays(payer: PayPerson, payee: PayPerson, os: string): PayOption[] {
  const quick = new Set(quickPayOptions(payer, payee, os).map((o) => o.method));
  return METHODS.filter(
    (m) =>
      !quick.has(m) &&
      payer.payPrefs?.levels?.[m] !== "no" &&
      payee.payPrefs?.levels?.[m] !== "no" &&
      canReceive(payee, m) &&
      (m !== "apple" || os === "ios"),
  ).map((m) => ({ method: m, tier: 4 as const, reason: `${payee.name} hasn't set up ${METHOD_NAME[m]}. Check it's them before sending.` }));
}

/** Has this person said how they pay and get paid (any preference or username)? */
export function hasPaySetup(person: PayPerson): boolean {
  return !!(person.payPrefs || person.venmoUsername || person.paypalUsername);
}

/** The one way someone most wants to be paid, for asking a friend to pay them. */
export function preferredWay(person: PayPerson): Method | null {
  const order = [...(person.payPrefs?.order ?? []), ...METHODS].filter((m, i, a) => a.indexOf(m) === i);
  const usable = order.filter((m) => levelOf(person, m, "receive") !== "no" && canReceive(person, m) && m !== "apple");
  return usable.find((m) => levelOf(person, m, "receive") === "preferred") ?? usable.find((m) => m !== "cash") ?? usable[0] ?? null;
}

/** Keep at most one Preferred: the highest in the person's own order. The rest become OK. */
export function onePreferred(prefs: PayPrefs): PayPrefs {
  const order = [...prefs.order, ...METHODS].filter((m, i, a) => a.indexOf(m) === i);
  const first = order.find((m) => prefs.levels[m] === "preferred");
  const levels = { ...prefs.levels };
  for (const m of METHODS) if (levels[m] === "preferred" && m !== first) levels[m] = "ok";
  return { ...prefs, levels };
}

/** When there's nothing to offer, why, in one sentence. */
export function noOptionReason(payer: PayPerson, payee: PayPerson, os: string): string {
  const theyTake = METHODS.filter((m) => levelOf(payee, m, "receive") !== "no" && canReceive(payee, m) && (m !== "apple" || os === "ios"));
  if (theyTake.length === 0) return `${payee.name} hasn't said how they like to be paid yet.`;
  return `${payee.name} takes ${theyTake.map((m) => METHOD_NAME[m]).join(", ")}, and you've marked ${theyTake.length === 1 ? "it" : "those"} Don't use.`;
}
