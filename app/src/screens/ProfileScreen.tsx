import React, { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { api } from "../api";
import { useAuth } from "../auth";
import type { RootStack } from "../navigation";
import { LEVEL_NAME, levelOf, METHOD_NAME, METHODS, onePreferred, type Level, type Method } from "../quickPay";
import { Button, Card, colors, Field, s, SectionTitle } from "../ui";

const LEVELS: Level[] = ["preferred", "ok", "no"];

const NEEDS: Partial<Record<Method, string>> = {
  venmo: "Without a username, Venmo uses your phone number.",
  cashapp: "Add your $cashtag, or people can't pay you this way.",
  apple: "Uses your phone number. iPhone only.",
};

/** Your name, and how you like to pay and get paid. */
export default function ProfileScreen({ navigation }: NativeStackScreenProps<RootStack, "Profile">) {
  const { user, updateUser, signOut } = useAuth();
  const prefs = user?.payPrefs ?? null;
  const [name, setName] = useState(user?.name ?? "");
  const [venmo, setVenmo] = useState(user?.venmoUsername ?? "");
  const [paypal, setPaypal] = useState(user?.paypalUsername ?? "");
  const [cashtag, setCashtag] = useState(prefs?.cashtag ?? "");
  // Your ranking, best first. Starts from what you saved, or the default order.
  const [order, setOrder] = useState<Method[]>(() => {
    const own = (prefs?.order ?? []).filter((m) => METHODS.includes(m));
    return [...own, ...METHODS.filter((m) => !own.includes(m))];
  });
  const [levels, setLevels] = useState<Record<Method, Level>>(() => {
    const start = Object.fromEntries(METHODS.map((m) => [m, user ? levelOf(user, m, "receive") : "ok"])) as Record<Method, Level>;
    return onePreferred({ levels: start, order: prefs?.order ?? [] }).levels as Record<Method, Level>;
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const move = (m: Method, by: -1 | 1) =>
    setOrder((o) => {
      const i = o.indexOf(m);
      const j = i + by;
      if (j < 0 || j >= o.length) return o;
      const next = [...o];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      updateUser(
        await api.updateMe({
          name: name.trim(),
          venmoUsername: venmo,
          paypalUsername: paypal,
          payPrefs: { levels, order, cashtag: cashtag.trim() || null },
        }),
      );
      navigation.goBack();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const usernameField = (m: Method) => {
    if (m === "venmo")
      return <Field label="Venmo username" value={venmo} onChangeText={setVenmo} autoCapitalize="none" autoCorrect={false} placeholder="@your-venmo" />;
    if (m === "paypal")
      return (
        <Field label="PayPal.me username" value={paypal} onChangeText={setPaypal} autoCapitalize="none" autoCorrect={false} placeholder="paypal.me/yourname" />
      );
    if (m === "cashapp")
      return <Field label="Cash App $cashtag" value={cashtag} onChangeText={setCashtag} autoCapitalize="none" autoCorrect={false} placeholder="$yourname" />;
    return null;
  };

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      {error ? <Text style={s.error}>{error}</Text> : null}
      <Field label="Name" value={name} onChangeText={setName} />
      <Card>
        <Text style={s.muted}>Email: {user?.email}</Text>
        <Text style={s.muted}>Phone: {user?.phone}</Text>
      </Card>

      <SectionTitle>How you pay and get paid</SectionTitle>
      <Text style={[s.muted, { marginBottom: 12 }]}>
        Pick one Preferred way: friends' Quick pay and your payment requests use it first. Mark the others OK or Don't use
        (Don't use is never offered), and put the ones you like better at the top.
      </Text>

      {order.map((m, idx) => {
        const level = levels[m];
        return (
          <Card key={m} style={{ paddingVertical: 12 }}>
            <View style={s.row}>
              <Text style={[s.body, { fontWeight: "800", flex: 1 }]}>
                {idx + 1}. {METHOD_NAME[m]}
              </Text>
              <Pressable onPress={() => move(m, -1)} disabled={idx === 0} hitSlop={8} accessibilityLabel={`Move ${METHOD_NAME[m]} up`}>
                <Text style={{ fontSize: 18, color: idx === 0 ? colors.border : colors.primary, paddingHorizontal: 8 }}>▲</Text>
              </Pressable>
              <Pressable onPress={() => move(m, 1)} disabled={idx === order.length - 1} hitSlop={8} accessibilityLabel={`Move ${METHOD_NAME[m]} down`}>
                <Text style={{ fontSize: 18, color: idx === order.length - 1 ? colors.border : colors.primary, paddingHorizontal: 8 }}>▼</Text>
              </Pressable>
            </View>
            <View style={{ flexDirection: "row", gap: 6, marginTop: 8, marginBottom: level === "no" ? 0 : 8 }}>
              {LEVELS.map((l) => {
                const on = level === l;
                const tint = l === "no" ? colors.unassigned : colors.primary;
                return (
                  <Pressable
                    key={l}
                    onPress={() =>
                      setLevels((v) => {
                        // Only one Preferred: choosing it here makes the old one OK.
                        const next = { ...v, [m]: l };
                        if (l === "preferred") for (const o of METHODS) if (o !== m && next[o] === "preferred") next[o] = "ok";
                        return next;
                      })
                    }
                    style={[s.chip, { flex: 1, alignItems: "center", marginTop: 0, marginRight: 0, paddingVertical: 6, borderColor: on ? tint : colors.border, backgroundColor: on ? (l === "no" ? colors.unassignedBg : colors.assignedBg) : colors.card }]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={`${METHOD_NAME[m]}: ${LEVEL_NAME[l]}`}
                  >
                    <Text style={{ fontWeight: on ? "800" : "500", color: on ? (l === "no" ? colors.text : colors.assignedText) : colors.muted, fontSize: 13 }}>{LEVEL_NAME[l]}</Text>
                  </Pressable>
                );
              })}
            </View>
            {level !== "no" ? (
              <>
                {usernameField(m)}
                {NEEDS[m] && !(m === "cashapp" && cashtag.trim()) ? <Text style={[s.muted, { fontSize: 12 }]}>{NEEDS[m]}</Text> : null}
              </>
            ) : null}
          </Card>
        );
      })}

      <Button title="Save" onPress={save} loading={busy} disabled={!name.trim()} />
      <Button title="Sign out" variant="secondary" onPress={signOut} style={{ marginTop: 12 }} />
    </ScrollView>
  );
}
