import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, Switch, Text, TextInput, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { api, type Member } from "../api";
import { useAuth } from "../auth";
import PeoplePicker from "../components/PeoplePicker";
import type { RootStack } from "../navigation";
import { apportionWeighted } from "../split";
import { Button, Card, colors, Field, money, parseMoney, s, SectionTitle } from "../ui";

/**
 * A shared cost with no itemized receipt: car rental, gas, the hotel or Airbnb.
 * Usually one person pays. Split evenly, or by nights when someone stayed less.
 */
export default function QuickExpenseScreen({ route, navigation }: NativeStackScreenProps<RootStack, "QuickExpense">) {
  const { tripId } = route.params;
  const { user } = useAuth();
  const [members, setMembers] = useState<Member[]>([]);
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [payer, setPayer] = useState<string[]>(user ? [user.id] : []);
  const [people, setPeople] = useState<string[]>([]);
  // "Not everyone stayed the whole time": split by nights (or days) per person.
  const [byNights, setByNights] = useState(false);
  const [fullStay, setFullStay] = useState("4");
  const [nights, setNights] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.getTrip(tripId).then(
      (t) => {
        setMembers(t.members);
        setPeople(t.members.map((m) => m.id));
      },
      (e) => setError((e as Error).message),
    );
  }, [tripId]);

  const cents = parseMoney(amount) ?? 0;
  const full = Math.max(1, Math.min(365, Math.floor(Number(fullStay)) || 1));
  const countOf = (id: string) => nights[id] ?? full;
  const chosen = members.filter((m) => people.includes(m.id));
  const weights = chosen.map((m) => (byNights ? countOf(m.id) : 1));
  const parts = cents > 0 && weights.some((w) => w > 0) ? apportionWeighted(cents, weights) : chosen.map(() => 0);
  const bump = (id: string, d: number) => setNights((cur) => ({ ...cur, [id]: Math.max(0, Math.min(365, countOf(id) + d)) }));

  const save = async () => {
    if (cents <= 0) return setError("Enter an amount");
    setBusy(true);
    setError(null);
    try {
      await api.addExpense(tripId, {
        title: title.trim(),
        amountCents: cents,
        paidBy: payer[0],
        ...(byNights ? { counts: chosen.map((m) => ({ userId: m.id, count: countOf(m.id) })) } : { people }),
      });
      navigation.goBack();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      {error ? <Text style={s.error}>{error}</Text> : null}
      <Field label="What was it?" value={title} onChangeText={setTitle} placeholder="Airbnb, car rental, gas…" autoFocus />
      {/* Currency is a placeholder: USD only until conversion is added. */}
      <Field label="Amount (USD)" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="1400.00" />

      <SectionTitle>Who paid?</SectionTitle>
      <PeoplePicker people={members} selected={payer} onChange={setPayer} meId={user?.id} single />

      <SectionTitle>Who was it for?</SectionTitle>
      <PeoplePicker people={members} selected={people} onChange={setPeople} meId={user?.id} />

      <Card style={{ marginTop: 16 }}>
        <View style={s.row}>
          <View style={{ flex: 1, paddingRight: 12 }}>
            <Text style={[s.body, { fontWeight: "600" }]}>Not everyone was there the whole time</Text>
            <Text style={s.muted}>Split by nights (or days) instead of evenly.</Text>
          </View>
          <Switch
            value={byNights}
            onValueChange={setByNights}
            trackColor={{ true: colors.accent, false: colors.border }}
            thumbColor={byNights ? colors.primary : "#fff"}
            accessibilityLabel="Split by nights"
          />
        </View>
        {byNights ? (
          <View style={{ marginTop: 12 }}>
            <View style={[s.row, { marginBottom: 8 }]}>
              <Text style={s.body}>Full stay (nights)</Text>
              <TextInput
                style={[s.input, { width: 80, paddingVertical: 8, textAlign: "center" }]}
                keyboardType="number-pad"
                value={fullStay}
                onChangeText={(v) => {
                  setFullStay(v);
                  setNights({});
                }}
              />
            </View>
            {chosen.map((m, i) => (
              <View key={m.id} style={[s.row, { paddingVertical: 6, borderTopWidth: 1, borderTopColor: colors.border }]}>
                <View style={{ flex: 1 }}>
                  <Text style={s.body}>{m.id === user?.id ? "Me" : m.name}</Text>
                  <Text style={s.muted}>{money(parts[i] ?? 0)}</Text>
                </View>
                <Pressable onPress={() => bump(m.id, -1)} hitSlop={8} accessibilityLabel={`Fewer nights for ${m.name}`}>
                  <Text style={{ fontSize: 22, color: colors.primary, paddingHorizontal: 8 }}>−</Text>
                </Pressable>
                <Text style={[s.body, { minWidth: 64, textAlign: "center" }]}>
                  {countOf(m.id)} of {full}
                </Text>
                <Pressable onPress={() => bump(m.id, 1)} hitSlop={8} accessibilityLabel={`More nights for ${m.name}`}>
                  <Text style={{ fontSize: 22, color: colors.primary, paddingHorizontal: 8 }}>+</Text>
                </Pressable>
              </View>
            ))}
          </View>
        ) : cents > 0 && chosen.length ? (
          <Text style={[s.muted, { marginTop: 10 }]}>
            {money(parts[0])} each for {chosen.length} {chosen.length === 1 ? "person" : "people"}
          </Text>
        ) : null}
      </Card>

      <Button
        title="Add expense"
        onPress={save}
        loading={busy}
        disabled={!title.trim() || cents <= 0 || payer.length !== 1 || people.length === 0}
        style={{ marginTop: 8 }}
      />
    </ScrollView>
  );
}
