// Home: a big mic to talk to the app, a dinner bill or a trip a tap away, your recent ones, and one
// settings button. Shared homes sit at the bottom.
import React, { useCallback, useLayoutEffect, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { MicGlyph, scanNewReceipt, useAssistant, useAssistantRefresh } from "../assistant/Assistant";
import { api, type HouseholdSummary, type TripSummary } from "../api";
import { useAuth } from "../auth";
import type { RootStack } from "../navigation";
import { Button, Card, Chip, colors, money, s, SectionTitle, signedMoney } from "../ui";

const RECENT = 3;

export default function TripsScreen({ navigation }: NativeStackScreenProps<RootStack, "Trips">) {
  const { user } = useAuth();
  const { openAssistant } = useAssistant();
  const [rows, setRows] = useState<TripSummary[]>([]);
  const [homes, setHomes] = useState<HouseholdSummary[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cameraBusy, setCameraBusy] = useState(false);

  // A receipt photo from home starts a bill on its own, named after the place and date on the receipt.
  const takePicture = async () => {
    if (cameraBusy) return;
    setCameraBusy(true);
    try {
      await scanNewReceipt();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCameraBusy(false);
    }
  };

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const [trips, hs] = await Promise.all([api.listTrips(), api.listHouseholds()]);
      setRows(trips);
      setHomes(hs);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRefreshing(false);
    }
  }, []);

  // Re-load when the voice assistant changes something.
  useAssistantRefresh(load);
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  // Profile, how you pay, and signing out all live behind one settings button.
  useLayoutEffect(() => {
    navigation.setOptions({
      title: "SplitBill",
      headerRight: () => (
        <Pressable
          onPress={() => navigation.navigate("Profile")}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Settings: your profile and how you pay"
          style={{ width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, alignItems: "center", justifyContent: "center" }}
        >
          <GearGlyph color={colors.text} />
        </Pressable>
      ),
    });
  }, [navigation]);

  const trips = showAll ? rows : rows.slice(0, RECENT);
  const noPayInfo = user && !user.venmoUsername && !user.paypalUsername && !user.payPrefs;

  return (
    <ScrollView style={s.screen} contentContainerStyle={[s.content, { paddingBottom: 48 }]} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={load} />}>
      {/* Talk */}
      <View style={{ alignItems: "center", paddingTop: 28, paddingBottom: 32 }}>
        <View style={{ width: 216, height: 216, borderRadius: 108, backgroundColor: "#F0F8FE", alignItems: "center", justifyContent: "center" }}>
          <View style={{ width: 184, height: 184, borderRadius: 92, backgroundColor: colors.assignedBg, alignItems: "center", justifyContent: "center" }}>
            <Pressable
              onPress={() => openAssistant(true)}
              accessibilityRole="button"
              accessibilityLabel="Talk to SplitBill"
              style={({ pressed }) => ({ width: 148, height: 148, borderRadius: 74, backgroundColor: colors.text, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.85 : 1 })}
            >
              <MicGlyph color="#fff" size={54} />
            </Pressable>
          </View>
        </View>
        <Text style={[s.body, { fontSize: 20, fontWeight: "800", marginTop: 16 }]}>Tap and talk</Text>
        <Text style={[s.muted, { textAlign: "center", marginTop: 4, lineHeight: 21 }]}>“New bill for dinner at Rosie's with Joe and Sarah”</Text>
      </View>
      <Button title="Take a picture of a receipt" onPress={takePicture} loading={cameraBusy} />
      <View style={{ flexDirection: "row", gap: 8, marginTop: 8, marginBottom: 8 }}>
        <Button title="Split a bill" variant="secondary" onPress={() => navigation.navigate("NewTrip", { kind: "bill" })} style={{ flex: 1 }} />
        <Button title="Start a trip" variant="secondary" onPress={() => navigation.navigate("NewTrip")} style={{ flex: 1 }} />
      </View>

      {error ? <Text style={s.error}>{error}</Text> : null}
      {noPayInfo ? (
        <Pressable onPress={() => navigation.navigate("Profile")} accessibilityRole="button">
          <Card style={{ borderColor: colors.primary }}>
            <Text style={s.body}>Set how you like to get paid, so friends can pay you back in one tap.</Text>
          </Card>
        </Pressable>
      ) : null}

      {/* Recent trips */}
      {rows.length ? (
        <>
          <SectionTitle
            right={
              rows.length > RECENT ? (
                <Pressable onPress={() => setShowAll((v) => !v)} hitSlop={8} accessibilityRole="button">
                  <Text style={{ color: colors.primary, fontWeight: "700" }}>{showAll ? "Show fewer" : `See all ${rows.length}`}</Text>
                </Pressable>
              ) : null
            }
          >
            Recent
          </SectionTitle>
          {trips.map((item) => (
            <Pressable
              key={item.id}
              onPress={() =>
                item.kind === "bill" && item.billId
                  ? navigation.navigate("Bill", { id: item.billId, title: item.title })
                  : navigation.navigate("Trip", { id: item.id, title: item.title })
              }
              accessibilityRole="button"
            >
              <Card style={{ paddingVertical: 14 }}>
                <View style={s.row}>
                  <View style={{ flex: 1 }}>
                    <Text style={[s.body, { fontWeight: "700" }]}>{item.title}</Text>
                    <Text style={[s.muted, { fontSize: 13, marginTop: 2 }]}>
                      {item.kind === "bill"
                        ? `Bill · ${item.memberCount} people`
                        : `Trip · ${item.memberCount} people · ${item.billCount} bill${item.billCount === 1 ? "" : "s"}`}
                    </Text>
                  </View>
                  {item.status === "settled" ? (
                    item.unpaidCount ? (
                      <Chip label={`${item.unpaidCount} unpaid`} color={colors.text} bg={colors.card} border={colors.unassigned} />
                    ) : (
                      <Chip label="All paid" color={colors.assignedText} bg={colors.assignedBg} />
                    )
                  ) : (
                    <Chip label="In progress" color={colors.onAccent} bg={colors.accent} border={colors.accent} />
                  )}
                </View>
              </Card>
            </Pressable>
          ))}
        </>
      ) : !refreshing ? (
        <Text style={[s.muted, { textAlign: "center" }]}>Nothing yet. Take a picture of a receipt, or tap the mic and say who you're splitting with.</Text>
      ) : null}

      {/* Shared homes, kept small */}
      <SectionTitle
        right={
          <Pressable onPress={() => navigation.navigate("NewHousehold")} hitSlop={8} accessibilityRole="button">
            <Text style={{ color: colors.primary, fontWeight: "700" }}>+ Shared home</Text>
          </Pressable>
        }
      >
        Shared homes
      </SectionTitle>
      {homes.length === 0 ? <Text style={s.muted}>Monthly bills with roommates.</Text> : null}
      {homes.map((h) => (
        <Pressable key={h.id} onPress={() => navigation.navigate("Household", { id: h.id, title: h.title })} accessibilityRole="button">
          <Card style={{ paddingVertical: 14 }}>
            <Text style={[s.body, { fontWeight: "700" }]}>{h.title}</Text>
            <Text style={[s.muted, { fontSize: 13, marginTop: 2 }]}>
              {h.currentLabel}: {money(h.currentSpentCents)}, you're {h.myBalanceCents === 0 ? "even" : signedMoney(h.myBalanceCents)}
            </Text>
          </Card>
        </Pressable>
      ))}
    </ScrollView>
  );
}

/** A settings gear drawn with views, so no icon font is needed. */
function GearGlyph({ color }: { color: string }) {
  return (
    <View style={{ width: 22, height: 22, alignItems: "center", justifyContent: "center" }}>
      {[0, 45, 90, 135].map((deg) => (
        <View key={deg} style={{ position: "absolute", width: 4, height: 22, borderRadius: 1.5, backgroundColor: color, transform: [{ rotate: `${deg}deg` }] }} />
      ))}
      <View style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: color, alignItems: "center", justifyContent: "center" }}>
        <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: colors.card }} />
      </View>
    </View>
  );
}
