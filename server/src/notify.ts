/**
 * Outbound SMS + email. Uses Twilio / SendGrid when their env vars are set,
 * otherwise logs to the console (handy for local development).
 */

const outbox: { channel: "sms" | "email"; to: string; body: string }[] = [];
/** Messages "sent" while no provider is configured — exposed for tests. */
export const devOutbox = outbox;

export async function sendSms(to: string, body: string): Promise<void> {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM_NUMBER;
  if (!sid || !token || !from) {
    if (process.env.NODE_ENV === "production") throw new Error("SMS provider not configured");
    outbox.push({ channel: "sms", to, body });
    console.log(`[sms -> ${to}] ${body}`); // development only: never log contacts in production
    return;
  }
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(`${sid}:${token}`).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ To: to, From: from, Body: body }),
  });
  // Status only: provider error bodies can echo the phone number back.
  if (!res.ok) throw new Error(`Twilio error ${res.status}`);
}

export async function sendEmail(to: string, subject: string, body: string): Promise<void> {
  const key = process.env.SENDGRID_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!key || !from) {
    if (process.env.NODE_ENV === "production") throw new Error("Email provider not configured");
    outbox.push({ channel: "email", to, body: `${subject}\n${body}` });
    console.log(`[email -> ${to}] ${subject}\n${body}`); // development only
    return;
  }
  const res = await fetch("https://api.sendgrid.com/v3/mail/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: to }] }],
      from: { email: from },
      subject,
      content: [{ type: "text/plain", value: body }],
    }),
  });
  if (!res.ok) throw new Error(`SendGrid error ${res.status}`);
}

/**
 * Whether texts can be sent. In production that needs Twilio; until it's set up (US carrier
 * approval takes weeks), the app runs email-only: codes, invites and results go by email.
 */
export const smsEnabled = () =>
  process.env.NODE_ENV !== "production" ||
  !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER);

/** How a user will be reached: their phone if texts work, otherwise their email. */
export function channelFor(user: { email: string | null; phone: string | null }): "sms" | "email" | null {
  if (user.phone && smsEnabled()) return "sms";
  if (user.email) return "email";
  return null;
}

/** Send to a user's phone if we can, otherwise their email. Never throws. */
export async function notifyUser(
  user: { email: string | null; phone: string | null },
  subject: string,
  body: string,
): Promise<void> {
  try {
    const channel = channelFor(user);
    if (channel === "sms") await sendSms(user.phone!, body);
    else if (channel === "email") await sendEmail(user.email!, subject, body);
  } catch (e) {
    console.error("notification failed:", e instanceof Error ? e.message : "unknown error");
  }
}

export const isDevDelivery = () =>
  !(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN) && !process.env.SENDGRID_API_KEY;
