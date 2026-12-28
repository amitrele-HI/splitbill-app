import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { modelExtras, receiptModel } from "./models.ts";

/** Shape Claude must return. Money is in dollars here; converted to cents below. */
const ReceiptSchema = z.object({
  kind: z
    .enum(["itemized", "card_slip", "other"])
    .describe("itemized: lists what was ordered. card_slip: the credit card slip (total, card, signature/tip line) with no list of dishes. other: anything else"),
  merchant: z.string().nullable(),
  date: z.string().nullable().describe("Date of the meal as YYYY-MM-DD, or null if not printed"),
  items: z.array(
    z.object({
      description: z.string(),
      quantity: z.number(),
      total_price: z.number().describe("Line total in USD for this line (quantity already applied)"),
    }),
  ),
  tax: z.number(),
  tip: z.number().describe("Tip / gratuity already printed on the receipt, 0 if none"),
  fees: z.number().describe("Service charges, delivery or other fees; negative for discounts. 0 if none"),
  total: z.number().nullable(),
});

export interface ParsedReceipt {
  kind: "itemized" | "card_slip" | "other";
  merchant: string | null;
  /** YYYY-MM-DD, only if printed and plausible. */
  date: string | null;
  items: { description: string; priceCents: number; quantity: number }[];
  taxCents: number;
  tipCents: number;
  feesCents: number;
  printedTotalCents: number | null;
}

const cents = (d: number) => Math.round(d * 100);

const PROMPT = `This is a photo of a restaurant receipt. First say what kind it is: the itemized receipt (lists what was ordered),
the credit card slip (total and card details, often a tip and signature line, but no list of dishes), or something else.
Read the restaurant's name and the date if printed. Extract every ordered line item with its line total in US dollars.
- A card slip has no items: return an empty list.
- Do not list subtotal, tax, tip, gratuity, service charge, or total lines as items; put them in the dedicated fields.
- Item-level discounts or comps: include them as their own item with a negative price.
- Whole-bill discounts go in "fees" as a negative number.
- If a value is unreadable, make your best estimate from the other numbers on the receipt.`;

/**
 * A line like "3 x Martini $45.00" stays one item with quantity 3, so each
 * person can claim how many they had. Fractional quantities (1.5 lb) count as 1.
 */
export function normalizeQuantity(q: number): number {
  return Number.isInteger(q) && q > 1 && q <= 99 ? q : 1;
}

let client: Anthropic | null = null;

export async function parseReceiptImage(
  base64: string,
  mediaType: "image/jpeg" | "image/png" | "image/webp" | "image/gif",
  /** For the model comparison: try another model, and see each response's usage. */
  opts: { model?: string; onResponse?: (r: Anthropic.Beta.Messages.BetaMessage) => void } = {},
): Promise<ParsedReceipt> {
  client ??= new Anthropic();
  // The model is a setting (RECEIPT_MODEL, see models.ts); Sonnet and Opus retry on another model if declined; Haiku doesn't.
  const model = opts.model ?? receiptModel();
  const request = {
    model,
    max_tokens: 16000,
    ...modelExtras(model),
    output_config: {
      effort: "low",
      format: { type: "json_schema", schema: z.toJSONSchema(ReceiptSchema) as Record<string, unknown> },
    },
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mediaType, data: base64 } },
          { type: "text", text: PROMPT },
        ],
      },
    ],
  } as Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
  let response = await client.beta.messages.create(request);
  opts.onResponse?.(response);
  // Newer models can stop without producing JSON that matches the schema. Nothing from that reply
  // is used; one retry usually works.
  if ((response.stop_reason as string) === "schema_enforcement_failed") {
    response = await client.beta.messages.create(request);
    opts.onResponse?.(response);
  }

  if ((response.stop_reason as string) === "schema_enforcement_failed") throw new Error("The receipt couldn't be read. Try another photo.");
  if (response.stop_reason === "refusal") throw new Error("The receipt could not be processed.");
  if (response.stop_reason === "max_tokens") throw new Error("Receipt too long to process.");
  const text = response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  const data = ReceiptSchema.parse(JSON.parse(text));

  return {
    kind: data.kind,
    merchant: data.merchant?.trim() || null,
    date: plausibleDate(data.date),
    items: data.items.map((i) => ({
      description: i.description,
      priceCents: cents(i.total_price),
      quantity: normalizeQuantity(i.quantity),
    })),
    taxCents: cents(data.tax),
    tipCents: cents(data.tip),
    feesCents: cents(data.fees),
    printedTotalCents: data.total == null ? null : cents(data.total),
  };
}

/** Keep a printed date only if it's a real date from the last year (or a day ahead, for time zones). */
export function plausibleDate(d: string | null | undefined, now = new Date()): string | null {
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const t = Date.parse(d + "T00:00:00Z");
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== d) return null;
  const day = 86_400_000;
  return t > now.getTime() + 2 * day || t < now.getTime() - 366 * day ? null : d;
}

/** "Rosie's Grill · Dec 28": the title for a bill started from the camera. */
export function receiptTitle(merchant: string | null, date: string | null, now = new Date()): string | null {
  if (!merchant && !date) return null;
  let when = "";
  if (date) {
    const t = new Date(date + "T00:00:00Z");
    when = t.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      ...(t.getUTCFullYear() !== now.getUTCFullYear() ? { year: "numeric" } : {}),
      timeZone: "UTC",
    });
  }
  return [merchant?.slice(0, 80) || "Receipt", when].filter(Boolean).join(" · ");
}
