import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useAssistant, useAssistantRefresh } from "../assistant/Assistant";
import { AssumedDefaults, PaidBy, ReceiptSummary, ScanPrompt } from "../components/VoiceBill";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import * as ImagePicker from "expo-image-picker";
import { api, type Bill, type Item, type Receipt, type Trip } from "../api";
import { Transfers, YourPayments } from "./TripScreen";
import { useAuth } from "../auth";
import type { RootStack } from "../navigation";
import { Button, Card, Chip, colors, confirm, money, parseMoney, s, SectionTitle } from "../ui";

const STEPS = [
  { key: "add_receipt", label: "Receipt" },
  { key: "assign_items", label: "Claim items" },
  { key: "enter_payers", label: "Who paid" },
  { key: "complete", label: "Done" },
] as const;

export default function BillScreen({ route, navigation }: NativeStackScreenProps<RootStack, "Bill">) {
  const { id, scan } = route.params;
  const { user } = useAuth();
  const [t, setT] = useState<Bill | null>(null);
  // A bill on its own settles by itself: this is its settle-up (who pays whom), loaded once it's done.
  const [settle, setSettle] = useState<Trip | null>(null);
  const [settling, setSettling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [scanning, setScanning] = useState(false);
  // The old step-by-step editing, for when voice got something wrong.
  const [byHand, setByHand] = useState(false);
  const { openAssistant } = useAssistant();

  // The header follows the bill's name, which reading the receipt can change ("Rosie's Grill · Dec 28").
  const title = t?.title;
  useEffect(() => {
    if (title) navigation.setOptions({ title });
  }, [title, navigation]);

  const load = useCallback(async () => {
    try {
      const next = await api.getBill(id);
      setT(next);
      setSettle(next.tripKind === "bill" && (next.split || next.tripStatus === "settled") ? await api.getTrip(next.tripId) : null);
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
      // Light polling so everyone sees each other's claims without a socket server.
      const timer = setInterval(load, 5000);
      return () => clearInterval(timer);
    }, [load]),
  );

  /** Run a mutation that returns the updated bill. */
  const mutate = async (fn: () => Promise<Bill>) => {
    try {
      setT(await fn());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const scanReceipt = async (source: "camera" | "library") => {
    const perm =
      source === "camera"
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert("Permission needed", `Allow ${source === "camera" ? "camera" : "photo"} access to add a receipt.`);
      return;
    }
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], base64: true, quality: 0.6 };
    const result =
      source === "camera" ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
    const asset = result.canceled ? null : result.assets[0];
    if (!asset?.base64) return;
    setScanning(true);
    // The picker re-encodes to JPEG when base64 is requested.
    await mutate(() => api.uploadReceipt(id, asset.base64!, "image/jpeg"));
    setScanning(false);
  };

  // Coming from "New bill" with a photo choice: open the camera / library straight away.
  useEffect(() => {
    if (!scan) return;
    navigation.setParams({ scan: undefined });
    scanReceipt(scan);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scan]);

  const removeBill = async () => {
    if (!(await confirm("Delete this bill?", single ? "Its items and who paid will be removed." : "Its items and who paid will be removed from the trip.", "Delete"))) return;
    try {
      await api.deleteBill(id);
      navigation.goBack();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (!t) {
    return (
      <View style={[s.screen, { justifyContent: "center", alignItems: "center" }]}>
        {error ? <Text style={s.error}>{error}</Text> : <ActivityIndicator />}
      </View>
    );
  }

  const open = t.tripStatus === "open";
  const single = t.tripKind === "bill";
  const settleNow = async () => {
    if (!settle) return;
    const n = settle.transfers?.length ?? 0;
    const ok = await confirm(
      "Settle up this bill?",
      `${n} payment${n === 1 ? "" : "s"}. Everyone gets a text or email with a link to pay their share, and the bill is locked.`,
      "Settle up",
    );
    if (!ok) return;
    setSettling(true);
    try {
      setSettle(await api.settleTrip(t.tripId));
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSettling(false);
    }
  };
  const settleAct = async (fn: () => Promise<Trip>) => {
    try {
      setSettle(await fn());
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const stepIndex = t.step === "complete" ? STEPS.length : STEPS.findIndex((x) => x.key === t.step);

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
      {byHand ? (
        <>
      <Pressable onPress={() => setByHand(false)} hitSlop={8} style={{ alignSelf: "flex-end", marginBottom: 8 }} accessibilityRole="button">
        <Text style={{ color: colors.primary, fontWeight: "700" }}>Done fixing</Text>
      </Pressable>
      {/* Progress */}
      <View style={{ flexDirection: "row", marginBottom: 12 }}>
        {STEPS.map((st, i) => (
          <View key={st.key} style={{ flex: 1, alignItems: "center" }}>
            <View
              style={{
                height: 4,
                alignSelf: "stretch",
                marginHorizontal: 2,
                borderRadius: 2,
                backgroundColor: i < stepIndex ? colors.accent : i === stepIndex ? colors.primary : colors.border,
              }}
            />
            <Text style={{ fontSize: 11, marginTop: 4, color: i <= stepIndex ? colors.text : colors.muted }}>{st.label}</Text>
          </View>
        ))}
      </View>

      <Card>
        <View style={s.row}>
          <Text style={s.muted}>Bill total</Text>
          <Text style={[s.h1, { fontSize: 24 }]}>{money(t.totals.totalCents)}</Text>
        </View>
        {t.items.length > 0 ? (
          <Text style={[s.muted, { marginTop: 4 }]}>
            {t.totals.unassignedCount === 0
              ? "All items claimed"
              : `${t.totals.unassignedCount} of ${t.items.length} items still unclaimed`}
          </Text>
        ) : null}
      </Card>

      {error ? <Text style={s.error}>{error}</Text> : null}

      {/* People */}
      <SectionTitle
        right={
          open ? (
            <Pressable onPress={() => navigation.navigate("BillPeople", { id })}>
              <Text style={{ color: colors.primary, fontWeight: "700" }}>Edit</Text>
            </Pressable>
          ) : null
        }
      >
        Who was there ({t.members.length} of {t.tripMembers.length})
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

      {/* Items */}
      <SectionTitle>Items</SectionTitle>
      {open ? (
        <View style={{ flexDirection: "row", gap: 8, marginBottom: 12 }}>
          <Button title="📷 Scan receipt" onPress={() => scanReceipt("camera")} loading={scanning} style={{ flex: 1 }} />
          <Button title="Photos" variant="secondary" onPress={() => scanReceipt("library")} disabled={scanning} />
          <Button
            title="+ Item"
            variant="secondary"
            onPress={() => navigation.navigate("EditItem", { billId: id, receiptId: t.receipts[0]?.id })}
          />
        </View>
      ) : null}
      {scanning ? <Text style={[s.muted, { marginBottom: 8 }]}>Reading your receipt…</Text> : null}
      {t.items.length > 0 && open ? (
        <Text style={[s.muted, { marginBottom: 8 }]}>
          Tap an item to claim it. Tap “Assign” to give it to someone else, split it, or share it with everyone.
        </Text>
      ) : null}
      {t.items.map((item) => (
        <ItemRow
          key={item.id}
          item={item}
          meId={user?.id}
          memberCount={t.members.length}
          disabled={!open}
          onClaim={() => mutate(() => api.claimItem(item.id))}
          onSetUnits={(units) => mutate(() => api.claimItem(item.id, units))}
          onAssign={() => navigation.navigate("AssignItem", { billId: id, itemId: item.id })}
        />
      ))}

      {/* Tax / tip / fees */}
      {t.receipts.length > 0 ? (
        <>
          <SectionTitle>Tax & tip</SectionTitle>
          <Text style={[s.muted, { marginBottom: 8 }]}>Split by each person's share of the items.</Text>
          {t.receipts.map((r) => (
            <ExtrasEditor
              key={r.id}
              receipt={r}
              itemsSubtotal={t.items.filter((i) => i.receiptId === r.id).reduce((a, i) => a + i.priceCents, 0)}
              disabled={!open}
              onSave={(patch) => mutate(() => api.updateReceipt(r.id, patch))}
            />
          ))}
          <Card>
            <Line label="Items" cents={t.totals.subtotalCents} />
            <Line label="Tax" cents={t.totals.taxCents} />
            <Line label="Tip" cents={t.totals.tipCents} />
            {t.totals.feesCents ? <Line label="Fees / discounts" cents={t.totals.feesCents} /> : null}
            <Line label="Total" cents={t.totals.totalCents} bold />
          </Card>
        </>
      ) : null}

      {/* Payers */}
      {t.items.length > 0 ? (
        <>
          <SectionTitle>Who paid</SectionTitle>
          <Card>
            {t.payers.length === 0 ? (
              <Text style={s.muted}>Nobody yet.</Text>
            ) : (
              t.payers.map((p) => <Line key={p.userId} label={p.userId === user?.id ? "You" : p.name} cents={p.amountCents} />)
            )}
            {t.totals.paidCents !== t.totals.totalCents && t.payers.length > 0 ? (
              <Text style={[s.error, { marginTop: 8, marginBottom: 0 }]}>
                Payments add up to {money(t.totals.paidCents)}, but the bill is {money(t.totals.totalCents)}.
              </Text>
            ) : null}
          </Card>
          {open ? (
            <Button
              title={t.payers.length ? "Change who paid" : "Enter who paid"}
              variant={t.step === "enter_payers" ? "primary" : "secondary"}
              onPress={() => navigation.navigate("Payers", { id })}
            />
          ) : null}
        </>
      ) : null}

      {/* This bill's split. Nobody pays per bill: it all nets out when the trip is settled. */}
      {t.split ? (
        <>
          <SectionTitle>Everyone's share</SectionTitle>
          <Card>
            {t.split.shares.map((sh) => (
              <View key={sh.userId} style={{ paddingVertical: 4 }}>
                <View style={s.row}>
                  <Text style={s.body}>
                    {sh.userId === user?.id ? "You" : sh.name}{" "}
                    <Text style={s.muted}>({(sh.percentage * 100).toFixed(1)}%)</Text>
                  </Text>
                  <Text style={[s.body, { fontWeight: "600" }]}>{money(sh.totalCents)}</Text>
                </View>
                <Text style={s.muted}>
                  Items {money(sh.subtotalCents)}
                  {sh.taxCents ? ` · Tax ${money(sh.taxCents)}` : ""}
                  {sh.tipCents ? ` · Tip ${money(sh.tipCents)}` : ""}
                  {sh.feesCents ? ` · Fees ${money(sh.feesCents)}` : ""}
                </Text>
              </View>
            ))}
          </Card>
          <Card style={{ backgroundColor: colors.assignedBg, borderColor: colors.assignedBg }}>
            <Text style={[s.body, { fontWeight: "700", color: colors.assignedText }]}>✓ This bill is done</Text>
            <Text style={[s.muted, { marginTop: 2 }]}>
              {single
                ? "Tap Done fixing, then settle up to send everyone a link to pay."
                : `It counts toward "${t.tripTitle}". Nobody pays anyone yet: everything is settled in one go when the trip is over.`}
            </Text>
          </Card>
        </>
      ) : null}
        </>
      ) : (
        <>
      {error ? <Text style={s.error}>{error}</Text> : null}
      {single && settle && settle.status === "settled" ? (
        <>
          <YourPayments
            t={settle}
            meId={user?.id}
            hero
            onSetup={() => navigation.navigate("Profile")}
            onMark={(x, method) => settleAct(() => api.markPaid(settle.id, x.from, x.to, method))}
            onUndo={(x) => x.paid && settleAct(() => api.deletePayment(x.paid!.paymentId))}
          />
          {settle.allPaid && settle.transfers!.length > 0 ? (
            <Card style={{ backgroundColor: colors.assignedBg, borderColor: colors.assigned }}>
              <Text style={[s.body, { fontWeight: "800", color: colors.assignedText }]}>Everyone's paid up. 🎉</Text>
            </Card>
          ) : null}
          <Transfers t={settle} meId={user?.id} others />
        </>
      ) : null}
      {/* Who's on it, and a way to add people without voice. */}
      <Card style={{ paddingVertical: 12 }}>
        <View style={s.row}>
          <Text style={[s.body, { fontWeight: "700", flex: 1 }]}>
            {single ? "Who's on this bill" : "Who was there"} ({t.members.length})
          </Text>
          {open ? (
            <Pressable
              onPress={() => (single ? navigation.navigate("Invite", { tripId: t.tripId }) : navigation.navigate("BillPeople", { id }))}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={single ? "Invite people to this bill" : "Change who was there"}
            >
              <Text style={{ color: colors.primary, fontWeight: "700" }}>{single ? "+ Invite" : "Change"}</Text>
            </Pressable>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", marginTop: 6 }}>
          {t.members.map((m) => (
            <View key={m.id} style={[s.chip, { borderColor: colors.border, backgroundColor: colors.card, paddingVertical: 4 }]}>
              <Text style={{ fontSize: 13, color: colors.text }}>
                {m.id === user?.id ? "You" : m.name}
                {!m.registered ? <Text style={{ color: colors.muted }}> · invited</Text> : null}
              </Text>
            </View>
          ))}
        </View>
        {single && open && t.members.length === 1 ? (
          <Text style={[s.muted, { marginTop: 6 }]}>Add the people you're splitting with, by phone or email.</Text>
        ) : null}
      </Card>
      {t.items.length === 0 ? (
        open ? (
          <ScanPrompt
            scanning={scanning}
            onCamera={() => scanReceipt("camera")}
            onLibrary={() => scanReceipt("library")}
            onType={() => navigation.navigate("EditItem", { billId: id, receiptId: t.receipts[0]?.id })}
          />
        ) : (
          <Text style={s.muted}>No items on this bill.</Text>
        )
      ) : (
        <>
          <ReceiptSummary bill={t} meId={user?.id} onTalk={() => openAssistant(true)} />
          {t.payers.length === 0 && open && user && t.totals.unassignedCount === 0 ? (
            <AssumedDefaults
              bill={t}
              meId={user.id}
              onTalk={() => openAssistant(true)}
              onAccept={async (tipCents) => {
                await mutate(async () => {
                  // The user's own tap: save the tip first, then "I paid" for the new total.
                  const b = tipCents !== null && t.receipts[0] ? await api.updateReceipt(t.receipts[0].id, { tipCents }) : t;
                  return api.setPayers(id, [{ userId: user.id, amountCents: b.totals.totalCents }]);
                });
              }}
            />
          ) : t.payers.length ? (
            <PaidBy bill={t} meId={user?.id} />
          ) : null}
          {t.split && single && open && settle ? (
            <Card style={{ borderColor: colors.primary, borderWidth: 2 }}>
              <Text style={[s.body, { fontWeight: "800" }]}>
                Ready to settle · your share {money(t.split.shares.find((x) => x.userId === user?.id)?.totalCents ?? 0)}
              </Text>
              {(settle.transfers ?? []).map((x, i) => (
                <View key={i} style={[s.row, { paddingVertical: 3 }]}>
                  <Text style={[s.body, { flex: 1 }]}>
                    {x.from === user?.id ? "You" : x.fromName} → {x.to === user?.id ? "you" : x.toName}
                  </Text>
                  <Text style={[s.body, { fontWeight: "700" }]}>{money(x.amountCents)}</Text>
                </View>
              ))}
              <Text style={[s.muted, { marginTop: 4, marginBottom: 10 }]}>
                Everyone gets a link to pay their share. They don't need the app.
              </Text>
              <Button title="Settle up & send links" onPress={settleNow} loading={settling} />
            </Card>
          ) : t.split && !single ? (
            <Card style={{ backgroundColor: colors.assignedBg, borderColor: colors.assignedBg }}>
              <Text style={[s.body, { fontWeight: "700", color: colors.assignedText }]}>✓ This bill is done</Text>
              <Text style={[s.muted, { marginTop: 2 }]}>
                Your share is {money(t.split.shares.find((x) => x.userId === user?.id)?.totalCents ?? 0)}. It all nets out when the trip is settled.
              </Text>
            </Card>
          ) : null}
        </>
      )}
      {open ? (
        <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
          <Button title="Fix by hand" variant="secondary" onPress={() => setByHand(true)} style={{ flex: 1 }} />
          <Button title="Talk" onPress={() => openAssistant(true)} style={{ flex: 1 }} />
        </View>
      ) : null}
      <Text style={[s.muted, { fontSize: 13, textAlign: "center", marginTop: 8 }]}>Say “undo” to take back the last change made by voice.</Text>
        </>
      )}
      {open ? <Button title="Delete bill" variant="secondary" onPress={removeBill} style={{ marginTop: 16 }} /> : null}
    </ScrollView>
  );
}

function ItemRow({
  item,
  meId,
  memberCount,
  disabled,
  onClaim,
  onSetUnits,
  onAssign,
}: {
  item: Item;
  meId?: string;
  memberCount: number;
  disabled: boolean;
  onClaim: () => void;
  onSetUnits: (units: number) => void;
  onAssign: () => void;
}) {
  const assigned = item.status === "assigned";
  const multi = item.quantity > 1 && !item.sharedByAll;
  const myUnits = item.assignees.find((a) => a.userId === meId)?.shares ?? 0;
  const mine = myUnits > 0;
  const left = item.quantity - item.claimedUnits;
  const fg = assigned ? colors.assigned : colors.unassigned;
  const fgText = assigned ? colors.assignedText : colors.unassigned;
  const totalShares = item.assignees.reduce((a, x) => a + x.shares, 0);
  const showCounts = multi || totalShares > item.assignees.length;

  // Shared items open Assign (so a tap can't quietly take one over); multi-quantity items claim one.
  const onPress = item.sharedByAll ? onAssign : multi ? () => (mine ? onAssign() : onSetUnits(1)) : onClaim;
  const hint = item.sharedByAll
    ? "Tap to change"
    : multi
      ? mine
        ? ""
        : left > 0
          ? "Tap to claim 1"
          : ""
      : mine
        ? "Tap to unclaim"
        : assigned
          ? "Tap to share"
          : "Tap to claim";

  return (
    <Pressable onPress={onPress} disabled={disabled}>
      <View
        style={{
          backgroundColor: assigned ? colors.assignedBg : colors.unassignedBg,
          borderColor: fg,
          borderWidth: 1,
          borderLeftWidth: 5,
          borderRadius: 16,
          padding: 12,
          marginBottom: 8,
        }}
      >
        <View style={s.row}>
          <Text style={[s.body, { flex: 1, color: assigned ? colors.text : colors.unassigned, fontWeight: "500" }]}>
            {item.description}
            {item.quantity > 1 ? <Text style={{ fontWeight: "700" }}> ×{item.quantity}</Text> : null}
          </Text>
          <Text style={[s.body, { fontWeight: "600", color: assigned ? colors.text : colors.unassigned }]}>
            {money(item.priceCents)}
          </Text>
        </View>
        {item.quantity > 1 ? (
          <Text style={[s.muted, { fontSize: 12 }]}>
            {money(Math.round(item.priceCents / item.quantity))} each
            {multi ? ` · ${item.claimedUnits} of ${item.quantity} claimed` : ""}
          </Text>
        ) : null}
        <View style={[s.row, { marginTop: 4 }]}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", flex: 1 }}>
            {item.sharedByAll ? (
              <Chip label={`Everyone (${memberCount})`} color={colors.onAccent} bg={colors.accent} border={colors.accent} />
            ) : item.assignees.length ? (
              item.assignees.map((a) => (
                <Chip
                  key={a.userId}
                  label={`${a.userId === meId ? "You" : a.name}${showCounts ? ` ×${a.shares}` : ""}`}
                  color={colors.onAccent}
                  bg={colors.accent}
                  border={colors.accent}
                />
              ))
            ) : (
              <Text style={[s.muted, { marginTop: 4 }]}>Unclaimed</Text>
            )}
          </View>
          {!disabled ? (
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              {multi && mine ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginRight: 14 }}>
                  <Text style={{ color: fgText, fontSize: 13 }}>Mine</Text>
                  <Pressable onPress={() => onSetUnits(myUnits - 1)} hitSlop={8} accessibilityLabel="I had one fewer">
                    <Text style={{ fontSize: 20, color: colors.primary }}>−</Text>
                  </Pressable>
                  <Text style={[s.body, { fontWeight: "600" }]}>{myUnits}</Text>
                  <Pressable
                    onPress={() => left > 0 && onSetUnits(myUnits + 1)}
                    hitSlop={8}
                    accessibilityLabel="I had one more"
                  >
                    <Text style={{ fontSize: 20, color: left > 0 ? colors.primary : colors.border }}>+</Text>
                  </Pressable>
                </View>
              ) : hint ? (
                <Text style={{ color: fgText, fontSize: 13, marginRight: 14 }}>{hint}</Text>
              ) : null}
              <Pressable onPress={onAssign} hitSlop={10}>
                <Text style={{ color: colors.primary, fontWeight: "700" }}>Assign</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

function ExtrasEditor({
  receipt,
  itemsSubtotal,
  disabled,
  onSave,
}: {
  receipt: Receipt;
  itemsSubtotal: number;
  disabled: boolean;
  onSave: (patch: { taxCents?: number; tipCents?: number; feesCents?: number }) => void;
}) {
  const fmt = (c: number) => (c / 100).toFixed(2);
  const [tax, setTax] = useState(fmt(receipt.taxCents));
  const [tip, setTip] = useState(fmt(receipt.tipCents));
  const [fees, setFees] = useState(fmt(receipt.feesCents));
  useEffect(() => setTax(fmt(receipt.taxCents)), [receipt.taxCents]);
  useEffect(() => setTip(fmt(receipt.tipCents)), [receipt.tipCents]);
  useEffect(() => setFees(fmt(receipt.feesCents)), [receipt.feesCents]);

  type Key = "taxCents" | "tipCents" | "feesCents";
  const commit = (key: Key, text: string, current: number) => {
    const v = parseMoney(text);
    if (v === null) return;
    if (v !== current) onSave({ [key]: v });
  };

  const field = (label: string, value: string, set: (v: string) => void, key: Key) => (
    <View style={{ flex: 1 }}>
      <Text style={s.label}>{label}</Text>
      <TextInput
        style={[s.input, { paddingVertical: 8 }]}
        value={value}
        editable={!disabled}
        onChangeText={set}
        keyboardType="decimal-pad"
        onBlur={() => commit(key, value, receipt[key])}
      />
    </View>
  );

  return (
    <Card>
      <Text style={[s.body, { fontWeight: "600", marginBottom: 8 }]}>{receipt.merchant ?? "Receipt"}</Text>
      <View style={{ flexDirection: "row", gap: 8 }}>
        {field("Tax $", tax, setTax, "taxCents")}
        {field("Tip $", tip, setTip, "tipCents")}
        {field("Fees $", fees, setFees, "feesCents")}
      </View>
      {!disabled && itemsSubtotal > 0 ? (
        <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
          <Text style={[s.muted, { alignSelf: "center" }]}>Tip:</Text>
          {[15, 18, 20, 22].map((pct) => (
            <Pressable
              key={pct}
              onPress={() => onSave({ tipCents: Math.round((itemsSubtotal * pct) / 100) })}
              style={[s.chip, { borderColor: colors.primary, paddingVertical: 4, paddingHorizontal: 10 }]}
            >
              <Text style={{ color: colors.primary, fontWeight: "600" }}>{pct}%</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </Card>
  );
}

function Line({ label, cents, bold }: { label: string; cents: number; bold?: boolean }) {
  const st = [s.body, bold && { fontWeight: "700" as const }];
  return (
    <View style={[s.row, { paddingVertical: 3 }]}>
      <Text style={st}>{label}</Text>
      <Text style={st}>{money(cents)}</Text>
    </View>
  );
}
