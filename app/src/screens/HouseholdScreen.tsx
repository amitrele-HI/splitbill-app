import React, { useCallback, useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { api, type Household, type MonthSummary, type Recurring } from "../api";
import { useAuth } from "../auth";
import type { RootStack } from "../navigation";
import { Button, Card, Chip, colors, money, s, SectionTitle, signedMoney } from "../ui";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const nextPeriod = (p: string) => {
  const [y, m] = p.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};
const labelOf = (p: string) => `${MONTHS[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}`;

/**
 * A shared home: the roommates, the bills that come every month and who pays each,
 * and one settle-up per month.
 */
export default function HouseholdScreen({ route, navigation }: NativeStackScreenProps<RootStack, "Household">) {
  const { id } = route.params;
  const { user } = useAuth();
  const [h, setH] = useState<Household | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await api.getHousehold(id);
      setH(next);
      navigation.setOptions({ title: next.title });
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id, navigation]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  if (!h) {
    return (
      <View style={[s.screen, { justifyContent: "center", alignItems: "center" }]}>
        {error ? <Text style={s.error}>{error}</Text> : <ActivityIndicator />}
      </View>
    );
  }

  const current = h.months.find((m) => m.id === h.currentMonthId);
  const openMonth = (m: MonthSummary) => navigation.navigate("Trip", { id: m.id, title: m.label });
  const newest = h.months[0]?.period ?? h.currentPeriod;
  const upcoming = nextPeriod(newest > h.currentPeriod ? newest : h.currentPeriod);
  const monthlyTotal = h.recurring.reduce((a, r) => a + (r.amountCents ?? 0), 0);

  return (
    <ScrollView
      style={s.screen}
      contentContainerStyle={s.content}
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

      {/* This month */}
      {current ? (
        <Pressable onPress={() => openMonth(current)} accessibilityRole="button" accessibilityLabel={`Open ${current.label}`}>
          <Card style={{ backgroundColor: colors.accent, borderColor: colors.accent }}>
            <Text style={{ color: colors.onAccent, fontWeight: "600" }}>
              {current.label}
              {current.status === "settled" ? (current.unpaidCount ? " · settled, payments pending" : " · settled and paid") : " so far"}
            </Text>
            <Text style={[s.h1, { fontSize: 38, color: colors.onAccent }]}>{money(current.totalSpentCents)}</Text>
            <Text style={{ color: colors.onAccent, marginTop: 2 }}>
              {current.billCount} bill{current.billCount === 1 ? "" : "s"}
              {current.dueCount ? ` · ${current.dueCount} waiting for an amount` : ""} · you're{" "}
              {current.myBalanceCents === 0 ? "even" : signedMoney(current.myBalanceCents)}
            </Text>
            <Text style={{ color: colors.onAccent, fontWeight: "800", marginTop: 10 }}>Open this month ›</Text>
          </Card>
        </Pressable>
      ) : null}

      {/* Monthly bills */}
      <SectionTitle
        right={
          <Pressable onPress={() => navigation.navigate("Recurring", { householdId: id })}>
            <Text style={{ color: colors.primary, fontWeight: "700" }}>+ Add</Text>
          </Pressable>
        }
      >
        Every month
      </SectionTitle>
      {h.recurring.length === 0 ? (
        <Card>
          <Text style={s.body}>No monthly bills yet.</Text>
          <Text style={[s.muted, { marginTop: 4 }]}>
            Add rent, utilities and internet, and who pays each. They'll show up in every month automatically.
          </Text>
          <Button title="Add a monthly bill" onPress={() => navigation.navigate("Recurring", { householdId: id })} style={{ marginTop: 12 }} />
        </Card>
      ) : (
        <Card>
          {h.recurring.map((r, i) => (
            <RecurringRow
              key={r.id}
              r={r}
              meId={user?.id}
              first={i === 0}
              onPress={() => navigation.navigate("Recurring", { householdId: id, id: r.id })}
            />
          ))}
          {monthlyTotal ? (
            <Text style={[s.muted, { marginTop: 8 }]}>
              {money(monthlyTotal)} a month in fixed bills
              {h.recurring.some((r) => r.amountCents === null) ? ", plus the ones that change" : ""}.
            </Text>
          ) : null}
        </Card>
      )}

      {/* Months */}
      <SectionTitle>Months</SectionTitle>
      {h.months.map((m) => (
        <MonthRow key={m.id} m={m} isCurrent={m.id === h.currentMonthId} onPress={() => openMonth(m)} />
      ))}
      <Pressable
        onPress={async () => {
          try {
            const t = await api.startMonth(id, upcoming);
            navigation.navigate("Trip", { id: t.id, title: t.periodLabel ?? t.title });
          } catch (e) {
            setError((e as Error).message);
          }
        }}
        style={{ paddingVertical: 8 }}
      >
        <Text style={{ color: colors.primary, fontWeight: "700" }}>Start {labelOf(upcoming)} early</Text>
      </Pressable>

      {/* Roommates */}
      <SectionTitle
        right={
          <Pressable onPress={() => navigation.navigate("Invite", { householdId: id })}>
            <Text style={{ color: colors.primary, fontWeight: "700" }}>+ Invite</Text>
          </Pressable>
        }
      >
        Roommates ({h.members.length})
      </SectionTitle>
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
        {h.members.map((m) => (
          <View key={m.id} style={[s.chip, { borderColor: colors.border, backgroundColor: colors.card, paddingVertical: 4 }]}>
            <Text style={{ fontSize: 13, color: colors.text }}>
              {m.id === user?.id ? "You" : m.name}
              {m.isCoordinator ? " ★" : ""}
              {!m.registered ? <Text style={{ color: colors.muted }}> · invited</Text> : null}
            </Text>
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function RecurringRow({ r, meId, first, onPress }: { r: Recurring; meId?: string; first: boolean; onPress: () => void }) {
  const split = r.shares ? `split ${r.shares.map((x) => x.count).join(":")}` : "split evenly";
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`Edit ${r.title}`}>
      <View style={[s.row, { paddingVertical: 8, borderTopWidth: first ? 0 : 1, borderTopColor: colors.border }]}>
        <View style={{ flex: 1 }}>
          <Text style={[s.body, { fontWeight: "700" }]}>{r.title}</Text>
          <Text style={s.muted}>
            {r.paidBy === meId ? "You pay" : `${r.paidByName} pays`} · {split}
          </Text>
        </View>
        {r.amountCents === null ? (
          <Chip label="Varies" color={colors.text} bg={colors.unassignedBg} border={colors.unassigned} />
        ) : (
          <Text style={[s.body, { fontWeight: "700" }]}>{money(r.amountCents)}</Text>
        )}
      </View>
    </Pressable>
  );
}

function MonthRow({ m, isCurrent, onPress }: { m: MonthSummary; isCurrent: boolean; onPress: () => void }) {
  const chip =
    m.status === "settled" ? (
      m.unpaidCount ? (
        <Chip label={`${m.unpaidCount} unpaid`} color={colors.text} bg={colors.card} border={colors.unassigned} />
      ) : (
        <Chip label="All paid ✓" color={colors.assignedText} bg={colors.assignedBg} />
      )
    ) : m.dueCount ? (
      <Chip label={`${m.dueCount} amount${m.dueCount === 1 ? "" : "s"} needed`} color={colors.text} bg={colors.unassignedBg} border={colors.unassigned} />
    ) : m.step === "ready" ? (
      <Chip label="Ready to settle" color={colors.onAccent} bg={colors.accent} border={colors.accent} />
    ) : (
      <Chip label={isCurrent ? "This month" : "Open"} color={colors.onAccent} bg={colors.accent} border={colors.accent} />
    );
  return (
    <Pressable onPress={onPress}>
      <Card>
        <View style={s.row}>
          <Text style={[s.body, { fontWeight: "700", fontSize: 18, flex: 1 }]}>{m.label}</Text>
          {chip}
        </View>
        <Text style={[s.muted, { marginTop: 4 }]}>
          {money(m.totalSpentCents)} · {m.billCount} bill{m.billCount === 1 ? "" : "s"} · you're{" "}
          {m.myBalanceCents === 0 ? "even" : signedMoney(m.myBalanceCents)}
        </Text>
      </Card>
    </Pressable>
  );
}
