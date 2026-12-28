import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { api, type Bill } from "../api";
import { useAuth } from "../auth";
import type { RootStack } from "../navigation";
import { apportionEvenly } from "../split";
import { Button, Card, colors, money, parseMoney, s } from "../ui";

/** Record who paid this bill and how much. Supports multiple payers with manual amounts. */
export default function PayersScreen({ route, navigation }: NativeStackScreenProps<RootStack, "Payers">) {
  const { id } = route.params;
  const { user } = useAuth();
  const [t, setT] = useState<Bill | null>(null);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.getBill(id).then(
      (tr) => {
        setT(tr);
        setAmounts(Object.fromEntries(tr.payers.map((p) => [p.userId, (p.amountCents / 100).toFixed(2)])));
      },
      (e) => setError((e as Error).message),
    );
  }, [id]);

  if (!t) return <View style={s.screen}>{error ? <Text style={[s.error, { margin: 16 }]}>{error}</Text> : null}</View>;

  const total = t.totals.totalCents;
  const entered = Object.values(amounts).reduce((a, v) => a + (parseMoney(v) ?? 0), 0);
  const remaining = total - entered;
  const fmt = (c: number) => (c / 100).toFixed(2);

  const paidInFull = (userId: string) => setAmounts({ [userId]: fmt(total) });
  const splitAmongPayers = () => {
    const ids = Object.keys(amounts).filter((k) => (parseMoney(amounts[k]) ?? 0) > 0);
    if (ids.length === 0) return;
    const parts = apportionEvenly(total, ids.length);
    setAmounts(Object.fromEntries(ids.map((k, i) => [k, fmt(parts[i])])));
  };

  const save = async () => {
    setBusy(true);
    try {
      const payers = Object.entries(amounts).map(([userId, v]) => {
        const c = parseMoney(v);
        if (c === null) throw new Error("One of the amounts isn't a valid number");
        return { userId, amountCents: c };
      });
      await api.setPayers(id, payers);
      navigation.goBack();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      {error ? <Text style={s.error}>{error}</Text> : null}
      <Card>
        <View style={s.row}>
          <Text style={s.body}>Bill total</Text>
          <Text style={[s.body, { fontWeight: "700" }]}>{money(total)}</Text>
        </View>
        <View style={s.row}>
          <Text style={s.body}>{remaining >= 0 ? "Left to assign" : "Over by"}</Text>
          <Text style={[s.body, { fontWeight: "700", color: remaining === 0 ? colors.assignedText : colors.danger }]}>
            {money(Math.abs(remaining))}
          </Text>
        </View>
      </Card>
      <Text style={[s.muted, { marginBottom: 12 }]}>
        Enter how much each person put down. Use “Paid all” if one person covered the whole bill.
      </Text>
      {/* Anyone on the trip can have paid, even if they weren't there. People on the bill come first. */}
      {[...t.members, ...t.tripMembers.filter((m) => !t.members.some((x) => x.id === m.id))].map((m) => (
        <Card key={m.id} style={{ paddingVertical: 10 }}>
          <View style={s.row}>
            <Text style={[s.body, { flex: 1 }]}>{m.id === user?.id ? "Me" : m.name}</Text>
            <Pressable onPress={() => paidInFull(m.id)} hitSlop={8} style={{ marginRight: 12 }}>
              <Text style={{ color: colors.primary, fontWeight: "600" }}>Paid all</Text>
            </Pressable>
            <TextInput
              style={[s.input, { width: 110, paddingVertical: 8, textAlign: "right" }]}
              keyboardType="decimal-pad"
              placeholder="0.00"
              placeholderTextColor={colors.muted}
              value={amounts[m.id] ?? ""}
              onChangeText={(v) => setAmounts((cur) => ({ ...cur, [m.id]: v }))}
            />
          </View>
        </Card>
      ))}
      <Button title="Split evenly among the people above with amounts" variant="secondary" onPress={splitAmongPayers} />
      <Button title="Save" onPress={save} loading={busy} disabled={remaining !== 0} style={{ marginTop: 12 }} />
    </ScrollView>
  );
}
