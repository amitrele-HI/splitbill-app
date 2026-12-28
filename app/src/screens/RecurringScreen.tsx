import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, Switch, Text, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { api, type Household } from "../api";
import { useAuth } from "../auth";
import PeoplePicker from "../components/PeoplePicker";
import type { RootStack } from "../navigation";
import { apportionWeighted } from "../split";
import { Button, Card, colors, confirm, Field, money, parseMoney, s, SectionTitle } from "../ui";

/** Common monthly bills. Utilities usually change month to month. */
const SUGGESTIONS: { title: string; varies: boolean }[] = [
  { title: "Rent", varies: false },
  { title: "Electricity", varies: true },
  { title: "Gas", varies: true },
  { title: "Water", varies: true },
  { title: "Internet", varies: false },
  { title: "Cleaning", varies: false },
];

/**
 * A bill that comes every month and one roommate pays: rent, utilities, internet.
 * Fixed amounts are added to each month automatically; changing ones wait for that month's amount.
 */
export default function RecurringScreen({ route, navigation }: NativeStackScreenProps<RootStack, "Recurring">) {
  const { householdId, id } = route.params;
  const { user } = useAuth();
  const [home, setHome] = useState<Household | null>(null);
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [varies, setVaries] = useState(false);
  const [payer, setPayer] = useState<string[]>(user ? [user.id] : []);
  const [uneven, setUneven] = useState(false);
  const [shares, setShares] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.getHousehold(householdId).then(
      (h) => {
        setHome(h);
        const r = id ? h.recurring.find((x) => x.id === id) : undefined;
        if (r) {
          navigation.setOptions({ title: r.title });
          setTitle(r.title);
          setVaries(r.amountCents === null);
          setAmount(r.amountCents === null ? "" : (r.amountCents / 100).toFixed(2));
          setPayer([r.paidBy]);
          if (r.shares) {
            setUneven(true);
            setShares(Object.fromEntries(h.members.map((m) => [m.id, r.shares!.find((x) => x.userId === m.id)?.count ?? 0])));
          }
        }
      },
      (e) => setError((e as Error).message),
    );
  }, [householdId, id, navigation]);

  const members = home?.members ?? [];
  const cents = varies ? null : (parseMoney(amount) ?? 0);
  const shareOf = (uid: string) => shares[uid] ?? 1;
  const bump = (uid: string, d: number) => setShares((cur) => ({ ...cur, [uid]: Math.max(0, Math.min(20, shareOf(uid) + d)) }));
  const weights = members.map((m) => (uneven ? shareOf(m.id) : 1));
  const parts = cents && weights.some((w) => w > 0) ? apportionWeighted(cents, weights) : members.map(() => 0);
  const valid = !!title.trim() && payer.length === 1 && (varies || (cents ?? 0) > 0) && (!uneven || weights.some((w) => w > 0));

  const save = async () => {
    setBusy(true);
    setError(null);
    const body = {
      title: title.trim(),
      amountCents: cents,
      paidBy: payer[0],
      shares: uneven ? members.map((m) => ({ userId: m.id, count: shareOf(m.id) })) : null,
    };
    try {
      if (id) await api.updateRecurring(id, body);
      else await api.addRecurring(householdId, body);
      navigation.goBack();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const stop = async () => {
    const ok = await confirm(
      `Stop "${title}"?`,
      "It won't be added to future months. Months it's already in keep it.",
      "Stop monthly bill",
    );
    if (!ok || !id) return;
    try {
      await api.deleteRecurring(id);
      navigation.goBack();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      {error ? <Text style={s.error}>{error}</Text> : null}
      {!id ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", marginBottom: 8 }}>
          {SUGGESTIONS.map((x) => (
            <Pressable
              key={x.title}
              onPress={() => {
                setTitle(x.title);
                setVaries(x.varies);
              }}
              style={[
                s.chip,
                {
                  borderColor: title === x.title ? colors.primary : colors.border,
                  backgroundColor: title === x.title ? colors.assignedBg : colors.card,
                },
              ]}
            >
              <Text style={{ color: title === x.title ? colors.assignedText : colors.text, fontWeight: "600" }}>{x.title}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <Field label="What's the bill?" value={title} onChangeText={setTitle} placeholder="Rent" />

      <Card>
        <View style={s.row}>
          <View style={{ flex: 1, paddingRight: 12 }}>
            <Text style={[s.body, { fontWeight: "600" }]}>The amount changes every month</Text>
            <Text style={s.muted}>Like electricity or gas. You'll enter it when the bill comes in.</Text>
          </View>
          <Switch
            value={varies}
            onValueChange={setVaries}
            trackColor={{ true: colors.accent, false: colors.border }}
            thumbColor={varies ? colors.primary : "#fff"}
            accessibilityLabel="Amount changes every month"
          />
        </View>
      </Card>
      {!varies ? (
        <Field label="Amount each month (USD)" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="3000.00" />
      ) : null}

      <SectionTitle>Who pays it?</SectionTitle>
      <PeoplePicker people={members} selected={payer} onChange={setPayer} meId={user?.id} single />

      <SectionTitle>How is it split?</SectionTitle>
      <Card>
        <View style={s.row}>
          <View style={{ flex: 1, paddingRight: 12 }}>
            <Text style={[s.body, { fontWeight: "600" }]}>Not everyone pays the same</Text>
            <Text style={s.muted}>Split by shares, like rent by room size.</Text>
          </View>
          <Switch
            value={uneven}
            onValueChange={setUneven}
            trackColor={{ true: colors.accent, false: colors.border }}
            thumbColor={uneven ? colors.primary : "#fff"}
            accessibilityLabel="Split by shares"
          />
        </View>
        {members.map((m, i) => (
          <View key={m.id} style={[s.row, { paddingVertical: 6, borderTopWidth: 1, borderTopColor: colors.border, marginTop: i ? 0 : 10 }]}>
            <View style={{ flex: 1 }}>
              <Text style={s.body}>{m.id === user?.id ? "Me" : m.name}</Text>
              <Text style={s.muted}>{cents ? `${money(parts[i] ?? 0)} a month` : varies ? "Share of each month's bill" : ""}</Text>
            </View>
            {uneven ? (
              <>
                <Pressable onPress={() => bump(m.id, -1)} hitSlop={8} accessibilityLabel={`Fewer shares for ${m.name}`}>
                  <Text style={{ fontSize: 22, color: colors.primary, paddingHorizontal: 8 }}>−</Text>
                </Pressable>
                <Text style={[s.body, { minWidth: 70, textAlign: "center" }]}>
                  {shareOf(m.id)} share{shareOf(m.id) === 1 ? "" : "s"}
                </Text>
                <Pressable onPress={() => bump(m.id, 1)} hitSlop={8} accessibilityLabel={`More shares for ${m.name}`}>
                  <Text style={{ fontSize: 22, color: colors.primary, paddingHorizontal: 8 }}>+</Text>
                </Pressable>
              </>
            ) : (
              <Text style={s.muted}>Even</Text>
            )}
          </View>
        ))}
      </Card>

      <Text style={[s.muted, { marginBottom: 8 }]}>
        {id
          ? "Changes apply from next month. This month's bill can be edited on its own."
          : varies
            ? "Each month will ask for the amount before it can be settled."
            : "It's added to this month now, and to every month after."}
      </Text>
      <Button title={id ? "Save changes" : "Add monthly bill"} onPress={save} loading={busy} disabled={!valid} />
      {id ? <Button title="Stop this monthly bill" variant="secondary" onPress={stop} style={{ marginTop: 10 }} /> : null}
    </ScrollView>
  );
}
