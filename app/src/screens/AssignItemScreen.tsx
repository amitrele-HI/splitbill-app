import React, { useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, Text, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { api, type Item, type Bill } from "../api";
import { useAuth } from "../auth";
import type { RootStack } from "../navigation";
import { Button, Card, colors, Field, money, parseMoney, s, SectionTitle } from "../ui";

/**
 * Assign an item: to one or more people (optionally uneven shares), to everyone
 * in the group equally, or, for an item ordered several times, say how many
 * each person had. Also edit / delete the item.
 */
export default function AssignItemScreen({ route, navigation }: NativeStackScreenProps<RootStack, "AssignItem">) {
  const { billId, itemId } = route.params;
  const { user } = useAuth();
  const [t, setT] = useState<Bill | null>(null);
  const [item, setItem] = useState<Item | null>(null);
  const [shares, setShares] = useState<Record<string, number>>({});
  const [everyone, setEveryone] = useState(false);
  const [desc, setDesc] = useState("");
  const [price, setPrice] = useState("");
  const [qty, setQty] = useState("1");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.getBill(billId).then(
      (tx) => {
        const it = tx.items.find((i) => i.id === itemId) ?? null;
        setT(tx);
        setItem(it);
        setEveryone(!!it?.sharedByAll);
        setShares(it?.sharedByAll ? {} : Object.fromEntries((it?.assignees ?? []).map((a) => [a.userId, a.shares])));
        setDesc(it?.description ?? "");
        setPrice(it ? (it.priceCents / 100).toFixed(2) : "");
        setQty(String(it?.quantity ?? 1));
      },
      (e) => setError((e as Error).message),
    );
  }, [billId, itemId]);

  if (!item || !t) return <View style={s.screen}>{error ? <Text style={[s.error, { margin: 16 }]}>{error}</Text> : null}</View>;

  const members = t.members;
  const quantity = Math.max(1, Math.floor(Number(qty)) || 1);
  const multi = quantity > 1;
  const selected = Object.keys(shares);
  const totalShares = selected.reduce((a, k) => a + shares[k], 0);
  const left = quantity - totalShares;
  const priceCents = parseMoney(price) ?? item.priceCents;

  // Tax, tip and fees as a fraction of the item subtotal, to show what each portion really costs.
  const extrasCents = t.totals.taxCents + t.totals.tipCents + t.totals.feesCents;
  const withExtras = (cents: number) =>
    t.totals.subtotalCents > 0 ? Math.round(cents * (1 + extrasCents / t.totals.subtotalCents)) : cents;
  const portionLabel = (cents: number) =>
    extrasCents ? `${money(cents)} · ${money(withExtras(cents))} with tax & tip` : money(cents);

  const toggle = (id: string) => {
    setEveryone(false);
    setShares((cur) => {
      const next = { ...cur };
      if (next[id]) delete next[id];
      else if (!multi || left > 0) next[id] = 1;
      return next;
    });
  };
  const bump = (id: string, d: number) =>
    setShares((cur) => {
      const n = cur[id] + d;
      if (n < 1 || n > 20 || (multi && d > 0 && left <= 0)) return cur;
      return { ...cur, [id]: n };
    });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const newPrice = parseMoney(price);
      if (newPrice === null) throw new Error("Enter a valid price");
      if (!Number.isInteger(Number(qty)) || Number(qty) < 1 || Number(qty) > 99) {
        throw new Error("Quantity must be a whole number from 1 to 99");
      }
      if (multi && !everyone && totalShares > quantity) {
        throw new Error(`That's ${totalShares}, but only ${quantity} were ordered`);
      }
      const patch: { description?: string; priceCents?: number; quantity?: number } = {};
      if (desc.trim() !== item.description) patch.description = desc.trim();
      if (newPrice !== item.priceCents) patch.priceCents = newPrice;
      if (quantity !== item.quantity) patch.quantity = quantity;
      const assign = () =>
        everyone
          ? api.shareWithEveryone(itemId)
          : api.assignItem(itemId, selected.map((userId) => ({ userId, shares: shares[userId] })));
      // Lowering the quantity: update who-had-what first so the claims fit; otherwise item first.
      if (patch.quantity !== undefined && patch.quantity < item.quantity) {
        await assign();
        await api.updateItem(itemId, patch);
      } else {
        if (Object.keys(patch).length) await api.updateItem(itemId, patch);
        await assign();
      }
      navigation.goBack();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = () =>
    Alert.alert("Delete item?", item.description, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          await api.deleteItem(itemId).catch((e) => setError(e.message));
          navigation.goBack();
        },
      },
    ]);

  const evenSplit = members.length ? Math.round(priceCents / members.length) : 0;

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      {error ? <Text style={s.error}>{error}</Text> : null}
      <Field label="Item" value={desc} onChangeText={setDesc} />
      <View style={{ flexDirection: "row", gap: 10 }}>
        <View style={{ flex: 1 }}>
          <Field label="How many" value={qty} onChangeText={setQty} keyboardType="number-pad" />
        </View>
        <View style={{ flex: 2 }}>
          <Field label={multi ? "Price for all ($)" : "Price ($)"} value={price} onChangeText={setPrice} keyboardType="decimal-pad" />
        </View>
      </View>
      {multi ? (
        <Text style={[s.muted, { marginTop: -6, marginBottom: 4 }]}>{money(Math.round(priceCents / quantity))} each</Text>
      ) : null}

      <SectionTitle>Who had this?</SectionTitle>
      <Pressable onPress={() => setEveryone((v) => !v)} accessibilityRole="button" accessibilityState={{ selected: everyone }}>
        <Card
          style={{
            borderColor: everyone ? colors.assigned : colors.primary,
            backgroundColor: everyone ? colors.assignedBg : colors.card,
            borderStyle: everyone ? "solid" : "dashed",
            paddingVertical: 12,
          }}
        >
          <Text style={[s.body, { fontWeight: "600", color: colors.primary }]}>
            {everyone ? "✓ " : ""}Share equally with everyone ({members.length})
          </Text>
          <Text style={s.muted}>
            {portionLabel(evenSplit)} each. Good for appetizers and desserts. People added later are included too.
          </Text>
        </Card>
      </Pressable>

      {everyone ? (
        <Text style={[s.muted, { marginBottom: 8 }]}>Or tap a person below to pick specific people instead.</Text>
      ) : multi ? (
        <Text style={[s.muted, { marginBottom: 8 }]}>
          Or say how many each person had.{" "}
          <Text style={{ fontWeight: "600", color: left === 0 ? colors.assignedText : colors.text }}>
            {totalShares} of {quantity} claimed
          </Text>
        </Text>
      ) : (
        <Text style={[s.muted, { marginBottom: 8 }]}>
          Or pick one or more people. Shared items are split evenly unless you change the shares.
        </Text>
      )}

      {members.map((m) => {
        const on = everyone || !!shares[m.id];
        const portion = everyone ? evenSplit : on && totalShares ? Math.round((priceCents * shares[m.id]) / (multi ? quantity : totalShares)) : 0;
        const n = shares[m.id] ?? 0;
        return (
          <Pressable key={m.id} onPress={() => toggle(m.id)}>
            <Card
              style={{
                borderColor: on ? colors.assigned : colors.border,
                backgroundColor: on ? colors.assignedBg : colors.card,
                paddingVertical: 10,
              }}
            >
              <View style={s.row}>
                <View style={{ flex: 1 }}>
                  <Text style={[s.body, { fontWeight: on ? "600" : "400" }]}>
                    {on ? "✓ " : ""}
                    {m.id === user?.id ? "Me" : m.name}
                  </Text>
                  {on ? <Text style={s.muted}>{portionLabel(portion)}</Text> : null}
                </View>
                {!everyone && on && (multi || selected.length > 1) ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <Pressable onPress={() => bump(m.id, -1)} hitSlop={8} accessibilityLabel="Fewer">
                      <Text style={{ fontSize: 22, color: n > 1 ? colors.primary : colors.border }}>−</Text>
                    </Pressable>
                    <Text style={s.body}>{multi ? `${n} of ${quantity}` : `${n} share${n > 1 ? "s" : ""}`}</Text>
                    <Pressable onPress={() => bump(m.id, 1)} hitSlop={8} accessibilityLabel="More">
                      <Text style={{ fontSize: 22, color: multi && left <= 0 ? colors.border : colors.primary }}>+</Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            </Card>
          </Pressable>
        );
      })}
      {multi && !everyone && left > 0 && selected.length > 0 ? (
        <Text style={[s.muted, { marginTop: 4 }]}>
          {left} still unclaimed. You can save now and let others claim theirs.
        </Text>
      ) : null}
      <Button title="Save" onPress={save} loading={busy} style={{ marginTop: 12 }} />
      <Button title="Delete item" variant="secondary" onPress={remove} style={{ marginTop: 10 }} />
    </ScrollView>
  );
}
