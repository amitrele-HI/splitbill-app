import React, { useCallback, useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useAssistantRefresh } from "../assistant/Assistant";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { api, type BillSummary, type Payment, type Trip, type TripTransfer } from "../api";
import { useAuth } from "../auth";
import QuickPay, { RequestPay } from "../components/QuickPay";
import { METHOD_NAME, type Method } from "../quickPay";
import type { RootStack } from "../navigation";
import { Button, Card, Chip, colors, confirm, money, parseMoney, s, SectionTitle, signedMoney } from "../ui";

/**
 * The trip: everyone on it, every bill so far, where each person stands,
 * and, when the trip is over, one settle-up for the lot.
 */
export default function TripScreen({ route, navigation }: NativeStackScreenProps<RootStack, "Trip">) {
  const { id } = route.params;
  const { user } = useAuth();
  const [t, setT] = useState<Trip | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showBills, setShowBills] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await api.getTrip(id);
      setT(next);
      navigation.setOptions({ title: next.kind === "month" ? (next.periodLabel ?? next.title) : next.title });
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id, navigation]);

  // Re-load when the voice assistant changes something.
  useAssistantRefresh(load);
  useFocusEffect(
    useCallback(() => {
      load();
      const timer = setInterval(load, 8000);
      return () => clearInterval(timer);
    }, [load]),
  );

  if (!t) {
    return (
      <View style={[s.screen, { justifyContent: "center", alignItems: "center" }]}>
        {error ? <Text style={s.error}>{error}</Text> : <ActivityIndicator />}
      </View>
    );
  }

  const open = t.status === "open";
  // One month of a shared home: same flow as a trip, settled at the end of the month.
  const isMonth = t.kind === "month";
  const period = isMonth ? "month" : "trip";
  const me = t.people.find((p) => p.userId === user?.id);
  const completeCount = t.bills.length - t.incompleteCount;

  const settle = async () => {
    const ok = await confirm(
      `End the ${period} and settle up?`,
      `${t.transfers?.length ?? 0} payment(s) will settle all ${t.bills.length} bills. Everyone gets a text or email with what to pay, and the ${period} is locked.`,
      "Settle up",
    );
    if (!ok) return;
    setBusy(true);
    try {
      setT(await api.settleTrip(id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** Run a payment change and show the updated trip. */
  const act = async (fn: () => Promise<Trip>) => {
    setError(null);
    try {
      setT(await fn());
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const meId = user?.id;
  const canHandle = (from: string, to: string) => meId === from || meId === to || meId === t.coordinatorId;
  // Settled: one card with what you pay or get, and everything else behind "Show the bills".
  const settledView = t.step === "settled" && !!t.transfers;
  const details = !settledView || showBills;

  return (
    <ScrollView
      style={s.screen}
      contentContainerStyle={[s.content, { paddingBottom: 110 }]}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={async () => {
            setRefreshing(true);
            await load();
            setRefreshing(false);
          }}
        />
      }
    >
      {error ? <Text style={s.error}>{error}</Text> : null}

      {settledView ? (
        <>
          <YourPayments
            t={t}
            meId={meId}
            hero
            onSetup={() => navigation.navigate("Profile")}
            onMark={(x, method) => act(() => api.markPaid(id, x.from, x.to, method))}
            onUndo={(x) => x.paid && act(() => api.deletePayment(x.paid!.paymentId))}
          />
          {t.allPaid && t.transfers!.length > 0 ? (
            <Card style={{ backgroundColor: colors.assignedBg, borderColor: colors.assigned }}>
              <Text style={[s.body, { fontWeight: "800", color: colors.assignedText }]}>Everyone's paid up. 🎉</Text>
            </Card>
          ) : null}
          <Transfers
            t={t}
            meId={meId}
            others
            onMark={(x) => act(() => api.markPaid(id, x.from, x.to))}
            canMark={(x) => canHandle(x.from, x.to) && x.from !== meId && x.to !== meId}
          />
          <Button title={showBills ? "Hide the bills" : `Show the bills (${t.bills.length})`} variant="secondary" onPress={() => setShowBills((v) => !v)} />
        </>
      ) : null}

      {details ? (
      <>
      {/* Headline */}
      <Card style={{ backgroundColor: colors.accent, borderColor: colors.accent }}>
        <Text style={{ color: colors.onAccent, fontWeight: "600" }}>
          {isMonth && t.household ? `${t.household.title} · ` : ""}
          {open ? "Spent so far" : isMonth ? "Month total" : "Trip total"}
        </Text>
        <Text style={[s.h1, { fontSize: 38, color: colors.onAccent }]}>{money(t.totalSpentCents)}</Text>
        <Text style={{ color: colors.onAccent, marginTop: 2 }}>
          {t.bills.length} bill{t.bills.length === 1 ? "" : "s"} · {t.members.length} people
          {me ? ` · your share ${money(me.spentCents)}` : ""}
        </Text>
      </Card>

      {open ? (
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Button title="📷 Add a receipt" onPress={() => navigation.navigate("NewBill", { tripId: id })} style={{ flex: 1 }} />
          <Button
            title={isMonth ? "+ One-off" : "+ Quick expense"}
            variant="secondary"
            onPress={() => navigation.navigate("QuickExpense", { tripId: id })}
          />
        </View>
      ) : null}

      {/* Monthly bills that change, waiting for this month's amount */}
      {open && t.recurringDue.length ? (
        <>
          <SectionTitle>Waiting for this month's amount</SectionTitle>
          {t.recurringDue.map((d) => (
            <DueBill
              key={d.recurringId}
              title={d.title}
              payer={d.paidBy === user?.id ? "You pay this one" : `${d.paidByName} pays this one`}
              onAdd={(cents) => act(() => api.fillRecurring(id, d.recurringId, cents))}
              onSkip={async () => {
                const ok = await confirm(`Skip ${d.title} this month?`, "Nobody is charged for it this month.", "Skip");
                if (ok) await act(() => api.skipRecurring(id, d.recurringId));
              }}
            />
          ))}
        </>
      ) : null}

      {/* Where everyone stands */}
      {t.bills.length > 0 || t.payments.length > 0 ? (
        <>
          <SectionTitle>{open ? "Where everyone stands" : "Final tally"}</SectionTitle>
          <Card>
            {t.people.map((p) => (
              <View key={p.userId} style={[s.row, { paddingVertical: 6 }]}>
                <View style={{ flex: 1 }}>
                  <Text style={[s.body, { fontWeight: "600" }]}>{p.userId === user?.id ? "You" : p.name}</Text>
                  <Text style={s.muted}>
                    Share {money(p.spentCents)} · paid {money(p.paidCents)}
                    {p.sentCents ? ` · paid back ${money(p.sentCents)}` : ""}
                    {p.receivedCents ? ` · got back ${money(p.receivedCents)}` : ""}
                  </Text>
                </View>
                <Text
                  style={[
                    s.body,
                    { fontWeight: "800", color: p.balanceCents > 0 ? colors.owed : p.balanceCents < 0 ? colors.owe : colors.muted },
                  ]}
                >
                  {p.balanceCents === 0 ? "even" : signedMoney(p.balanceCents)}
                </Text>
              </View>
            ))}
            <Text style={[s.muted, { marginTop: 6 }]}>
              + means the group owes them; − means they owe the group.
              {t.incompleteCount ? ` Counts ${completeCount} finished bill${completeCount === 1 ? "" : "s"}.` : ""}
              {isMonth && t.recurringDue.length ? " Monthly bills waiting for an amount aren't counted yet." : ""}
            </Text>
          </Card>
          {open ? (
            <Button
              title="Record a payment"
              variant="secondary"
              onPress={() => navigation.navigate("RecordPayment", { tripId: id })}
              style={{ marginTop: -4 }}
            />
          ) : null}
          {t.payments.length > 0 ? (
            <PaymentsSoFar
              list={t.payments}
              meId={meId}
              canRemove={(p) => open && (canHandle(p.from, p.to) || p.createdBy === meId)}
              onRemove={async (p) => {
                const ok = await confirm(
                  "Remove this payment?",
                  `${p.fromName} paid ${p.toName} ${money(p.amountCents)}. Balances go back to how they were.`,
                  "Remove",
                );
                if (ok) await act(() => api.deletePayment(p.id));
              }}
            />
          ) : null}
        </>
      ) : null}

      {/* Bills */}
      <SectionTitle>Bills</SectionTitle>
      {t.bills.length === 0 ? (
        <Card>
          <Text style={s.body}>No bills yet.</Text>
          <Text style={[s.muted, { marginTop: 4 }]}>
            {isMonth
              ? "Add monthly bills on the home screen. Log groceries and other one-offs here as they happen."
              : "Scan a receipt after a meal, or add a quick expense for things like the rental, gas or groceries."}
          </Text>
        </Card>
      ) : (
        t.bills.map((b) => (
          <BillRow key={b.id} b={b} meId={user?.id} onPress={() => navigation.navigate("Bill", { id: b.id, title: b.title })} />
        ))
      )}

      {/* People */}
      <SectionTitle
        right={
          open ? (
            <Pressable
              onPress={() => navigation.navigate("Invite", isMonth && t.household ? { householdId: t.household.id } : { tripId: id })}
            >
              <Text style={{ color: colors.primary, fontWeight: "700" }}>+ Invite</Text>
            </Pressable>
          ) : null
        }
      >
        {isMonth ? "Roommates" : "On this trip"} ({t.members.length})
      </SectionTitle>
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
        {t.members.map((m) => (
          <View key={m.id} style={[s.chip, { borderColor: colors.border, backgroundColor: colors.card, paddingVertical: 4 }]}>
            <Text style={{ fontSize: 13, color: colors.text }}>
              {m.id === user?.id ? "You" : m.name}
              {m.isCoordinator ? " ★" : ""}
              {!m.registered ? <Text style={{ color: colors.muted }}> · invited</Text> : null}
            </Text>
          </View>
        ))}
      </View>

      {/* What the voice assistant changed, so nothing on the trip looks like it came from nowhere. */}
      {t.voiceActivity?.length ? (
        <>
          <SectionTitle>Changed by voice</SectionTitle>
          <Card>
            {t.voiceActivity.map((a, i) => (
              <View key={i} style={{ paddingVertical: 6, borderTopWidth: i ? 1 : 0, borderTopColor: colors.border }}>
                <Text style={[s.body, { fontSize: 14 }]}>
                  <Text style={{ fontWeight: "700" }}>{a.userId === user?.id ? "You" : a.name}</Text> · {a.summary}
                </Text>
                <Text style={[s.muted, { fontSize: 12, marginTop: 2 }]}>{when(a.createdAt)}</Text>
              </View>
            ))}
          </Card>
        </>
      ) : null}

      {/* Settle up */}
      <SectionTitle>{open ? `When the ${period} is over` : "Settled"}</SectionTitle>
      {t.step === "settled" && t.transfers ? (
        <>
          <Text style={s.muted}>
            {t.transfers.length} payment{t.transfers.length === 1 ? "" : "s"} settle the whole {period}. Yours are at the top.
          </Text>
          {t.coordinatorId === user?.id ? (
            <Button title={`Reopen ${period}`} variant="secondary" onPress={async () => setT(await api.reopenTrip(id))} />
          ) : null}
        </>
      ) : t.step === "ready" && t.transfers ? (
        <>
          <Transfers t={t} meId={user?.id} preview />
          <Button title={`End ${period} & settle up`} onPress={settle} loading={busy} />
        </>
      ) : (
        <Card>
          <Text style={s.body}>
            {t.step === "add_bills"
              ? "Add bills as you go. Settle up once, at the end."
              : t.incompleteCount === 0 && t.recurringDue.length
                ? `Enter this month's amount for ${t.recurringDue.map((d) => d.title).join(" and ")} (or skip it) before you settle up.`
                : `${t.incompleteCount} bill${t.incompleteCount === 1 ? " needs" : "s need"} finishing before you can settle up.`}
          </Text>
          {t.step === "in_progress" && t.incompleteCount > 0 ? (
            <Text style={[s.muted, { marginTop: 4 }]}>Every item needs an owner, and each bill needs who paid.</Text>
          ) : null}
        </Card>
      )}
      </>
      ) : null}
    </ScrollView>
  );
}

function BillRow({ b, meId, onPress }: { b: BillSummary; meId?: string; onPress: () => void }) {
  const done = b.step === "complete";
  const status =
    b.step === "add_receipt"
      ? "Add the receipt"
      : b.step === "assign_items"
        ? `${b.unassignedCount} item${b.unassignedCount === 1 ? "" : "s"} to claim`
        : b.step === "enter_payers"
          ? "Who paid?"
          : null;
  const paidBy = b.payers.map((p) => (p.userId === meId ? "you" : p.name)).join(" & ");
  return (
    <Pressable onPress={onPress}>
      <View
        style={{
          backgroundColor: done ? colors.card : colors.unassignedBg,
          borderColor: done ? colors.border : colors.unassigned,
          borderWidth: 1,
          borderLeftWidth: 5,
          borderLeftColor: done ? colors.assigned : colors.unassigned,
          borderRadius: 16,
          padding: 14,
          marginBottom: 8,
        }}
      >
        <View style={s.row}>
          <Text style={[s.body, { fontWeight: "700", flex: 1 }]}>
            {b.title}
            {b.recurring ? <Text style={{ color: colors.assignedText, fontSize: 12, fontWeight: "700" }}>  ↻ MONTHLY</Text> : null}
          </Text>
          <Text style={[s.body, { fontWeight: "700" }]}>{money(b.totalCents)}</Text>
        </View>
        <View style={[s.row, { marginTop: 4 }]}>
          <Text style={[s.muted, { flex: 1 }]}>
            {b.peopleCount} people{paidBy ? ` · paid by ${paidBy}` : ""}
          </Text>
          {status ? (
            <Chip label={status} color={colors.text} bg={colors.card} border={colors.unassigned} />
          ) : (
            <Text style={[s.muted, { color: colors.assignedText, fontWeight: "600" }]}>
              You: {money(b.myShareCents ?? 0)}
            </Text>
          )}
        </View>
      </View>
    </Pressable>
  );
}

export function Transfers({
  t,
  meId,
  preview,
  others,
  onMark,
  canMark,
}: {
  t: Trip;
  meId?: string;
  preview?: boolean;
  /** Only the payments between other people (yours are in the card above). */
  others?: boolean;
  onMark?: (x: TripTransfer) => void;
  canMark?: (x: TripTransfer) => boolean;
}) {
  const all = t.transfers ?? [];
  const list = others ? all.filter((x) => x.from !== meId && x.to !== meId) : all;
  const paidCount = list.filter((x) => x.paid).length;
  if (others && list.length === 0) return null;
  return (
    <Card>
      <Text style={[s.body, { fontWeight: "700", marginBottom: 6 }]}>
        {others
          ? `Everyone else · ${paidCount} of ${list.length} paid`
          : list.length === 0
          ? "Everyone's even. Nothing to pay."
          : `${list.length} payment${list.length === 1 ? "" : "s"} ${preview ? "will settle" : "settle"} the whole ${t.kind === "month" ? "month" : "trip"}`}
        {!others && !preview && list.length ? ` · ${paidCount} paid` : ""}
      </Text>
      {list.map((x, i) => (
        <View key={i} style={[s.row, { paddingVertical: 4 }]}>
          <Text style={[s.body, { flex: 1 }]}>
            {x.from === meId ? "You" : x.fromName} → {x.to === meId ? "you" : x.toName}
          </Text>
          {!preview ? (
            x.paid ? (
              <Chip label="Paid ✓" color={colors.assignedText} bg={colors.assignedBg} />
            ) : canMark?.(x) ? (
              <Pressable onPress={() => onMark?.(x)} hitSlop={6} accessibilityLabel={`Mark ${x.fromName} to ${x.toName} as paid`}>
                <Text style={{ color: colors.primary, fontWeight: "700", marginRight: 10 }}>Mark paid</Text>
              </Pressable>
            ) : (
              <Chip label="Not yet" color={colors.muted} bg={colors.unassignedBg} />
            )
          ) : null}
          <Text style={[s.body, { fontWeight: "700", minWidth: 80, textAlign: "right" }]}>{money(x.amountCents)}</Text>
        </View>
      ))}
      {preview ? (
        <Text style={[s.muted, { marginTop: 6 }]}>Netted across all {t.bills.length} bills: the fewest payments possible.</Text>
      ) : null}
    </Card>
  );
}

export function YourPayments({
  t,
  meId,
  onMark,
  onUndo,
  hero,
  onSetup,
}: {
  t: Trip;
  meId?: string;
  /** The settled trip's main card: what you owe, big, with the pay button. */
  hero?: boolean;
  onMark: (x: TripTransfer, method?: Method) => void;
  onUndo: (x: TripTransfer) => void;
  /** Open your payment settings. */
  onSetup?: () => void;
}) {
  const by = (x: TripTransfer) => (x.paid?.method && METHOD_NAME[x.paid.method] ? ` by ${METHOD_NAME[x.paid.method]}` : "");
  const payer = t.members.find((m) => m.id === meId);
  const list = t.transfers ?? [];
  const iOwe = list.filter((x) => x.from === meId);
  const owedToMe = list.filter((x) => x.to === meId);
  const me = t.people.find((p) => p.userId === meId);
  return (
    <Card style={{ borderColor: colors.primary, borderWidth: 2 }}>
      {hero ? (
        <Text style={{ fontSize: 13, fontWeight: "700", color: colors.muted, letterSpacing: 0.5, textTransform: "uppercase", marginBottom: 4 }}>
          {t.title} is settled
        </Text>
      ) : null}
      <Text style={[hero ? s.muted : s.body, { fontWeight: hero ? "500" : "700", marginBottom: 6 }]}>
        Your share: {money(me?.spentCents ?? 0)} · you paid {money(me?.paidCents ?? 0)}
        {me?.sentCents ? ` · paid back ${money(me.sentCents)} during the trip` : ""}
        {me?.receivedCents ? ` · got back ${money(me.receivedCents)} during the trip` : ""}
      </Text>
      {iOwe.map((x, i) => {
        const payee = t.members.find((m) => m.id === x.to);
        return (
          <View key={`o${i}`} style={{ marginBottom: 10 }}>
            {x.paid ? (
              <PaidLine text={`You paid ${x.toName} ${money(x.amountCents)}${by(x)}`} onUndo={() => onUndo(x)} />
            ) : (
              <>
                <Text style={[s.body, { color: colors.owe, fontWeight: "800" }, hero && { fontSize: 26, lineHeight: 32 }]}>
                  You owe {x.toName} {money(x.amountCents)}
                </Text>
                {payee && payer ? (
                  <QuickPay payer={payer} payee={payee} amountCents={x.amountCents} note={t.title} onPaid={(method) => onMark(x, method)} onSetup={onSetup} />
                ) : null}
                <Button title="I paid another way" variant="secondary" onPress={() => onMark(x)} style={{ marginTop: 8 }} />
              </>
            )}
          </View>
        );
      })}
      {owedToMe.map((x, i) => {
        const from = t.members.find((m) => m.id === x.from);
        return (
          <View key={`r${i}`} style={{ marginBottom: 10 }}>
            {x.paid ? (
              <PaidLine text={`${x.fromName} paid you ${money(x.amountCents)}${by(x)}`} onUndo={() => onUndo(x)} />
            ) : (
              <>
                <View style={s.row}>
                  <Text style={[s.body, { color: colors.owed, fontWeight: "700", flex: 1 }, hero && { fontSize: 20 }]}>
                    {x.fromName} owes you {money(x.amountCents)}
                  </Text>
                  <Pressable onPress={() => onMark(x)} hitSlop={6} accessibilityLabel={`Mark ${x.fromName}'s payment as received`}>
                    <Text style={{ color: colors.primary, fontWeight: "700" }}>Got it</Text>
                  </Pressable>
                </View>
                {from && payer ? <RequestPay me={payer} from={from} amountCents={x.amountCents} note={t.title} onSetup={onSetup} /> : null}
              </>
            )}
          </View>
        );
      })}
      {iOwe.length === 0 && owedToMe.length === 0 ? <Text style={s.body}>You're all square.</Text> : null}
    </Card>
  );
}

function PaidLine({ text, onUndo }: { text: string; onUndo: () => void }) {
  return (
    <View style={s.row}>
      <Text style={[s.body, { flex: 1, color: colors.assignedText, fontWeight: "700" }]}>✓ {text}</Text>
      <Pressable onPress={onUndo} hitSlop={6} accessibilityLabel="Undo: not paid yet">
        <Text style={{ color: colors.muted, fontWeight: "600" }}>Undo</Text>
      </Pressable>
    </View>
  );
}

/** Money friends paid each other partway through the trip. Already counted in the balances. */
function PaymentsSoFar({
  list,
  meId,
  canRemove,
  onRemove,
}: {
  list: Payment[];
  meId?: string;
  canRemove: (p: Payment) => boolean;
  onRemove: (p: Payment) => void;
}) {
  return (
    <Card>
      <Text style={[s.body, { fontWeight: "700", marginBottom: 4 }]}>Paid back during the trip</Text>
      {list.map((p) => (
        <View key={p.id} style={[s.row, { paddingVertical: 4 }]}>
          <Text style={[s.body, { flex: 1 }]}>
            {p.from === meId ? "You" : p.fromName} → {p.to === meId ? "you" : p.toName}
          </Text>
          <Text style={[s.body, { fontWeight: "700" }]}>{money(p.amountCents)}</Text>
          {canRemove(p) ? (
            <Pressable onPress={() => onRemove(p)} hitSlop={8} accessibilityLabel="Remove payment">
              <Text style={{ color: colors.muted, fontSize: 18, paddingLeft: 12 }}>✕</Text>
            </Pressable>
          ) : null}
        </View>
      ))}
      <Text style={[s.muted, { marginTop: 4 }]}>Already counted in where everyone stands.</Text>
    </Card>
  );
}

/** A monthly bill whose amount changes: enter what came in this month, or skip it. */
function DueBill({
  title,
  payer,
  onAdd,
  onSkip,
}: {
  title: string;
  payer: string;
  onAdd: (cents: number) => Promise<void>;
  onSkip: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const cents = parseMoney(amount) ?? 0;
  return (
    <Card style={{ backgroundColor: colors.unassignedBg, borderColor: colors.unassigned }}>
      <View style={s.row}>
        <View style={{ flex: 1 }}>
          <Text style={[s.body, { fontWeight: "700" }]}>↻ {title}</Text>
          <Text style={s.muted}>{payer}</Text>
        </View>
        <Pressable onPress={onSkip} hitSlop={6} accessibilityLabel={`Skip ${title} this month`}>
          <Text style={{ color: colors.muted, fontWeight: "600" }}>Skip this month</Text>
        </Pressable>
      </View>
      <View style={[s.row, { marginTop: 10, gap: 8 }]}>
        <TextInput
          style={[s.input, { flex: 1, minWidth: 0, marginBottom: 0, backgroundColor: colors.card }]}
          value={amount}
          onChangeText={setAmount}
          keyboardType="decimal-pad"
          placeholder="This month's amount"
          accessibilityLabel={`${title} amount`}
        />
        <Button
          title="Add"
          style={{ width: 84, marginTop: 0, marginBottom: 0 }}
          disabled={cents <= 0}
          loading={busy}
          onPress={async () => {
            setBusy(true);
            await onAdd(cents);
            setBusy(false);
          }}
        />
      </View>
    </Card>
  );
}

/** "Today 7:42 PM" or "Jul 3, 7:42 PM", from the server's UTC timestamp. */
function when(utc: string): string {
  const d = new Date(utc.replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? `Today ${time}` : `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}
