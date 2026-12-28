// The bill screen's voice-first view (AI version): what the receipt says and who had what, read-only,
// plus who paid and the tip as defaults you confirm. Editing by hand is one tap away ("Fix by hand").
import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Bill } from "../api";
import { Button, Card, Chip, colors, money, s } from "../ui";

/** The tip we assume when the receipt shows none. Nothing is saved until the user says yes. */
export const DEFAULT_TIP_PERCENT = 18;
const TIP_CHOICES = [15, 18, 20, 22, 0];

export function ScanPrompt({ onCamera, onLibrary, onType, scanning }: { onCamera: () => void; onLibrary: () => void; onType: () => void; scanning: boolean }) {
  return (
    <Card style={{ paddingVertical: 20, alignItems: "stretch", gap: 10 }}>
      <Text style={[s.body, { fontWeight: "800", fontSize: 18 }]}>Add the receipt</Text>
      <Text style={s.muted}>
        Take a picture of the <Text style={{ fontWeight: "700", color: colors.text }}>itemized receipt</Text>, the one that lists each
        dish (not the card slip). I'll read the place, date, items and prices. Then just say who had what.
      </Text>
      <Button title={scanning ? "Reading your receipt…" : "Take a picture"} onPress={onCamera} loading={scanning} />
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button title="Choose photo" variant="secondary" onPress={onLibrary} disabled={scanning} style={{ flex: 1 }} />
        <Button title="Type items" variant="secondary" onPress={onType} disabled={scanning} style={{ flex: 1 }} />
      </View>
    </Card>
  );
}

/** The receipt, read-only: each item tagged with who had it. */
export function ReceiptSummary({ bill, meId, onTalk }: { bill: Bill; meId?: string; onTalk: () => void }) {
  const left = bill.totals.unassignedCount;
  const name = (id: string, n: string) => (id === meId ? "You" : n);
  const merchant = bill.receipts[0]?.merchant || bill.title;
  return (
    <Card style={{ paddingBottom: 6 }}>
      <View style={[s.row, { alignItems: "baseline" }]}>
        <Text style={[s.body, { fontWeight: "800", fontSize: 20, flex: 1 }]} numberOfLines={1}>
          {merchant}
        </Text>
        <Text style={[s.body, { fontWeight: "800" }]}>{money(bill.totals.totalCents)}</Text>
      </View>
      <Text style={[s.muted, { fontSize: 13, marginTop: 2, color: left ? colors.owe : colors.muted }]}>
        {left === 0 ? `All ${bill.items.length} items assigned` : `${left} of ${bill.items.length} items not assigned yet`}
      </Text>
      <View style={{ marginTop: 8 }}>
        {bill.items.map((i) => (
          <View key={i.id} style={{ flexDirection: "row", alignItems: "center", paddingVertical: 9, borderTopWidth: 1, borderTopColor: colors.border, gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Text style={[s.body, { fontSize: 15, fontWeight: "600", color: i.status === "assigned" ? colors.text : colors.unassigned }]}>
                {i.description}
                {i.quantity > 1 ? ` ×${i.quantity}` : ""}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", marginTop: 2 }}>
                {i.sharedByAll ? (
                  <Chip label={`Everyone, split ${bill.members.length} ways`} color={colors.assignedText} bg={colors.assignedBg} />
                ) : i.assignees.length ? (
                  i.assignees.map((a) => (
                    <Chip key={a.userId} label={`${name(a.userId, a.name)}${a.shares > 1 ? ` ×${a.shares}` : ""}`} color={colors.assignedText} bg={colors.assignedBg} />
                  ))
                ) : (
                  <Chip label="Nobody yet" color={colors.unassigned} bg={colors.unassignedBg} />
                )}
              </View>
            </View>
            <Text style={[s.body, { fontSize: 15, fontVariant: ["tabular-nums"] }]}>{money(i.priceCents)}</Text>
          </View>
        ))}
      </View>
      {left > 0 && bill.tripStatus === "open" ? (
        <Pressable onPress={onTalk} style={[s.button, { backgroundColor: colors.text, marginTop: 8, marginBottom: 8 }]} accessibilityRole="button">
          <Text style={[s.buttonText, { color: "#fff" }]}>Who had what? Tap and talk</Text>
        </Pressable>
      ) : null}
    </Card>
  );
}

/**
 * Who paid and the tip, as defaults. We assume the person looking paid, and an 18% tip if the
 * receipt has none, but save nothing until they tap yes. Anything else, they say ("Joe paid").
 */
export function AssumedDefaults({
  bill,
  meId,
  onAccept,
  onTalk,
}: {
  bill: Bill;
  meId: string;
  onAccept: (tipCents: number | null, totalCents: number) => Promise<void>;
  onTalk: () => void;
}) {
  const [busy, setBusy] = useState(false);
  // Itemized receipts don't show the tip, so it's estimated at 18% and you pick the real one before saying yes.
  const [percent, setPercent] = useState(DEFAULT_TIP_PERCENT);
  const receipt = bill.receipts[0];
  const assumeTip = !!receipt && bill.totals.tipCents === 0;
  const tip = assumeTip ? Math.round((bill.totals.subtotalCents * percent) / 100) : bill.totals.tipCents;
  const tipTag = percent === DEFAULT_TIP_PERCENT ? `Estimated ${percent}%` : percent === 0 ? "No tip" : `${percent}%`;
  const total = bill.totals.totalCents + (assumeTip ? tip : 0);

  const row = (label: string, value: string, tag?: { text: string; assumed: boolean }, bold?: boolean) => (
    <View style={[s.row, { minHeight: 44, borderTopWidth: 1, borderTopColor: colors.border }]}>
      <Text style={[bold ? s.body : s.muted, bold && { fontWeight: "800" }]}>{label}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {tag ? <Chip label={tag.text} color={tag.assumed ? colors.assignedText : colors.muted} bg={tag.assumed ? colors.assignedBg : colors.unassignedBg} /> : null}
        <Text style={[s.body, bold && { fontWeight: "800", fontSize: 18 }]}>{value}</Text>
      </View>
    </View>
  );

  return (
    <Card style={{ borderColor: colors.primary, borderWidth: 2 }}>
      <Text style={[s.body, { fontWeight: "700", marginBottom: 8 }]}>
        {assumeTip
          ? `The receipt doesn't show the tip, so I've estimated ${DEFAULT_TIP_PERCENT}%, and assumed you paid. Check the tip, then tap yes.`
          : "I've assumed you paid. Tap yes, or tell me what's different."}
      </Text>
      {row("Who paid", "You", { text: "Assumed", assumed: true })}
      {row("Items", money(bill.totals.subtotalCents))}
      {bill.totals.taxCents ? row("Tax", money(bill.totals.taxCents), { text: "From receipt", assumed: false }) : null}
      {receipt ? row("Tip", money(tip), assumeTip ? { text: tipTag, assumed: true } : { text: "From receipt", assumed: false }) : null}
      {assumeTip ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingBottom: 10 }} accessibilityRole="radiogroup" accessibilityLabel="Tip">
          {TIP_CHOICES.map((p) => {
            const on = p === percent;
            return (
              <Pressable
                key={p}
                onPress={() => setPercent(p)}
                accessibilityRole="radio"
                accessibilityState={{ selected: on }}
                accessibilityLabel={p === 0 ? "No tip" : `${p} percent tip`}
                style={{ minWidth: 56, minHeight: 40, paddingHorizontal: 12, borderRadius: 20, borderWidth: 1.5, alignItems: "center", justifyContent: "center",
                  borderColor: on ? colors.primary : colors.border, backgroundColor: on ? colors.assignedBg : colors.card }}
              >
                <Text style={{ fontWeight: on ? "800" : "600", color: on ? colors.assignedText : colors.text }}>{p === 0 ? "None" : `${p}%`}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {bill.totals.feesCents ? row("Fees", money(bill.totals.feesCents)) : null}
      {row("Total", money(total), undefined, true)}
      <Button
        title="Yes, that's right"
        loading={busy}
        onPress={async () => {
          setBusy(true);
          try {
            await onAccept(assumeTip ? tip : null, total);
          } finally {
            setBusy(false);
          }
        }}
        style={{ marginTop: 12 }}
      />
      <Pressable onPress={onTalk} hitSlop={6} style={{ marginTop: 10 }} accessibilityRole="button">
        <Text style={[s.muted, { textAlign: "center", fontSize: 13 }]}>
          Or tap and say “Joe paid” or “The tip was $25”.{" "}
          <Text style={{ color: colors.primary, fontWeight: "700" }}>Talk</Text>
        </Text>
      </Pressable>
      <Text style={[s.muted, { textAlign: "center", fontSize: 12, marginTop: 6 }]}>If someone else paid, they get the usual confirmation first.</Text>
    </Card>
  );
}

/** Who paid, once it's set. */
export function PaidBy({ bill, meId }: { bill: Bill; meId?: string }) {
  return (
    <Card>
      {bill.payers.map((p) => (
        <View key={p.userId} style={[s.row, { paddingVertical: 3 }]}>
          <Text style={s.body}>Paid by {p.userId === meId ? "you" : p.name}</Text>
          <Text style={[s.body, { fontWeight: "700" }]}>{money(p.amountCents)}</Text>
        </View>
      ))}
      <Text style={[s.muted, { fontSize: 13, marginTop: 4 }]}>
        Items {money(bill.totals.subtotalCents)}
        {bill.totals.taxCents ? ` · tax ${money(bill.totals.taxCents)}` : ""}
        {bill.totals.tipCents ? ` · tip ${money(bill.totals.tipCents)}` : ""}
      </Text>
    </Card>
  );
}
