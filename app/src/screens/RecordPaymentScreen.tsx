import React, { useEffect, useState } from "react";
import { ScrollView, Text } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { api, type Trip } from "../api";
import { useAuth } from "../auth";
import PeoplePicker from "../components/PeoplePicker";
import type { RootStack } from "../navigation";
import { Button, Card, Field, money, parseMoney, s, SectionTitle, signedMoney } from "../ui";

/**
 * Someone paid a friend back before the trip is over ("Bob sent Alice $100 on Venmo").
 * It counts toward balances straight away, so the final settle-up only covers what's left.
 */
export default function RecordPaymentScreen({ route, navigation }: NativeStackScreenProps<RootStack, "RecordPayment">) {
  const { tripId } = route.params;
  const { user } = useAuth();
  const [trip, setTrip] = useState<Trip | null>(null);
  const [from, setFrom] = useState<string[]>(user ? [user.id] : []);
  const [to, setTo] = useState<string[]>([]);
  const [amount, setAmount] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.getTrip(tripId).then(
      (t) => {
        setTrip(t);
        // Default: pay back whoever the group owes the most.
        const top = [...t.people].filter((p) => p.userId !== user?.id).sort((a, b) => b.balanceCents - a.balanceCents)[0];
        if (top && top.balanceCents > 0) setTo([top.userId]);
      },
      (e) => setError((e as Error).message),
    );
  }, [tripId, user?.id]);

  const balanceOf = (id?: string) => trip?.people.find((p) => p.userId === id)?.balanceCents ?? 0;
  // Suggest the most that brings both people closer to even.
  const suggested = from[0] && to[0] ? Math.max(0, Math.min(-balanceOf(from[0]), balanceOf(to[0]))) : 0;
  useEffect(() => {
    if (!touched) setAmount(suggested > 0 ? (suggested / 100).toFixed(2) : "");
  }, [suggested, touched]);

  const cents = parseMoney(amount) ?? 0;
  const members = trip?.members ?? [];
  const nameOf = (id?: string) => (id === user?.id ? "You" : (members.find((m) => m.id === id)?.name ?? ""));
  const mayRecord = !!user && (from[0] === user.id || to[0] === user.id || trip?.coordinatorId === user.id);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.recordPayment(tripId, { from: from[0], to: to[0], amountCents: cents });
      navigation.goBack();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      {error ? <Text style={s.error}>{error}</Text> : null}
      <Text style={[s.muted, { marginBottom: 8 }]}>
        Paid someone back before the trip is over? Record it here and it comes off what's owed at the end.
      </Text>

      <SectionTitle>Who paid?</SectionTitle>
      <PeoplePicker people={members} selected={from} onChange={setFrom} meId={user?.id} single />

      <SectionTitle>Who got the money?</SectionTitle>
      <PeoplePicker people={members.filter((m) => m.id !== from[0])} selected={to} onChange={setTo} meId={user?.id} single />

      <Field
        label="Amount (USD)"
        value={amount}
        onChangeText={(v) => {
          setTouched(true);
          setAmount(v);
        }}
        keyboardType="decimal-pad"
        placeholder="100.00"
      />

      {from[0] && to[0] ? (
        <Card>
          <Text style={s.body}>
            {nameOf(from[0])}: {signedMoney(balanceOf(from[0]))} → {signedMoney(balanceOf(from[0]) + cents)}
          </Text>
          <Text style={s.body}>
            {nameOf(to[0])}: {signedMoney(balanceOf(to[0]))} → {signedMoney(balanceOf(to[0]) - cents)}
          </Text>
          <Text style={[s.muted, { marginTop: 4 }]}>
            {suggested > 0 ? `${money(suggested)} would square up as much as possible between them.` : "Where each of them stands, before → after."}
          </Text>
        </Card>
      ) : null}
      {!mayRecord && from[0] && to[0] ? (
        <Text style={[s.muted, { marginBottom: 8 }]}>Only the person paying, the person paid, or the organizer can record this.</Text>
      ) : null}

      <Button
        title={cents > 0 && to[0] ? `Record ${money(cents)}` : "Record payment"}
        onPress={save}
        loading={busy}
        disabled={cents <= 0 || from.length !== 1 || to.length !== 1 || from[0] === to[0] || !mayRecord}
      />
    </ScrollView>
  );
}
