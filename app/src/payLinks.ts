/** Builds payment-app links. No React Native imports, so it can be tested in plain Node. */
import { METHOD_NAME, type Method, type PayPerson } from "./quickPay";

export type PayMethod = Method;
export type Payee = PayPerson;

export interface PayRequest {
  payee: Payee;
  amountCents: number;
  note: string;
}

export interface PayLinks {
  /** Opens the payment app directly, if it is installed. */
  app?: string;
  /** Fallback when the app is not installed (website or app store page). */
  web?: string;
  /** Shown before opening, e.g. what to do once the app is open. */
  hint?: string;
  /** No link at all: pay outside the phone (cash). */
  manual?: { text: string };
}

const enc = encodeURIComponent;
const dollars = (c: number) => (c / 100).toFixed(2);

export const METHOD_LABEL: Record<PayMethod, string> = METHOD_NAME;

/** Why this method can't be used for this person right now, or null if it can. */
export function unavailableReason(method: PayMethod, payee: Payee, os: string): string | null {
  switch (method) {
    case "apple":
      if (os !== "ios") return "Apple Pay person-to-person payments only work on iPhone.";
      if (!payee.phone) return `${payee.name} has no phone number on file.`;
      return null;
    case "venmo":
      if (!payee.venmoUsername && !payee.phone) return `${payee.name} hasn't added a Venmo username.`;
      return null;
    case "paypal":
      return null;
    case "cashapp":
      return payee.payPrefs?.cashtag ? null : `${payee.name} hasn't added a Cash App $cashtag.`;
    case "cash":
      return null;
  }
}

/** Build the links that open a payment app with the amount (and recipient, where the app allows it) filled in. */
export function payLinks(method: PayMethod, { payee, amountCents, note }: PayRequest): PayLinks {
  const amount = dollars(amountCents);
  switch (method) {
    case "venmo": {
      // Venmo accepts a username, or falls back to the phone number.
      const recipient = payee.venmoUsername ?? payee.phone ?? "";
      const q = `txn=pay&recipients=${enc(recipient)}&amount=${amount}&note=${enc(note)}`;
      return {
        app: `venmo://paycharge?${q}`,
        web: `https://account.venmo.com/pay?${q}`,
        hint: payee.venmoUsername ? undefined : `Check that the recipient is ${payee.name} before sending.`,
      };
    }
    case "paypal": {
      if (payee.paypalUsername) {
        // PayPal.me links open the PayPal app when it's installed, with the amount filled in.
        return { web: `https://paypal.me/${enc(payee.paypalUsername)}/${amount}USD` };
      }
      return {
        web: "https://www.paypal.com/myaccount/transfer/homepage/pay",
        hint: `${payee.name} hasn't added a PayPal.me username. Send $${amount} to ${payee.email ?? payee.phone ?? "them"}.`,
      };
    }
    case "apple": {
      // Apple doesn't let other apps start an Apple Cash payment, so open Messages to the person;
      // tapping the Apple Cash button there sends the money.
      const body = `Paying you $${amount} for ${note} via Apple Cash`;
      return {
        app: `sms:${payee.phone}&body=${enc(body)}`,
        hint: `In Messages, tap the Apple Cash button and send $${amount}.`,
      };
    }
    case "cashapp": {
      // Cash App links open the app when it's installed, with the amount filled in.
      return { web: `https://cash.app/$${enc(payee.payPrefs?.cashtag ?? "")}/${amount}` };
    }
    case "cash": {
      return { manual: { text: `Pay ${payee.name} $${amount} in cash, then tap "Yes, I paid with cash".` } };
    }
  }
}

/**
 * Asking someone to pay you, your preferred way. Venmo can send a request straight from the app
 * when you know their Venmo username; otherwise it's a text or email with a link that pays you.
 */
export function requestLinks(
  method: PayMethod,
  { me, from, amountCents, note }: { me: Payee; from: Payee; amountCents: number; note: string },
): { app?: string; web?: string; message?: string } {
  const amount = dollars(amountCents);
  if (method === "venmo" && from.venmoUsername) {
    const q = `txn=charge&recipients=${enc(from.venmoUsername)}&amount=${amount}&note=${enc(note)}`;
    return { app: `venmo://paycharge?${q}`, web: `https://account.venmo.com/pay?${q}` };
  }
  const pay = method === "cash" ? null : payLinks(method, { payee: me, amountCents, note });
  const link = method === "venmo" && me.venmoUsername ? pay?.web : method === "paypal" && me.paypalUsername ? pay?.web : method === "cashapp" ? pay?.web : undefined;
  const how = method === "cash" ? "in cash" : `on ${METHOD_NAME[method]}${link ? `: ${link}` : ""}`;
  return { message: `Hi ${from.name}, you owe me $${amount} for ${note}. Could you pay me ${how}? Thanks!` };
}

