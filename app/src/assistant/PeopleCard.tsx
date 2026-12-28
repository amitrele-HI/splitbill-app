// The confirm card for starting a trip or inviting people by voice. Claude may name people without
// a number ("include Joe, Sarah and Pete"); this card matches each name to the user's own phone
// contacts, here on the device. The contact list never goes to the server or to Claude: only the
// one contact the user picks, when they tap Yes.
import React, { useEffect, useState } from "react";
import { Platform, Pressable, Text, TextInput, View } from "react-native";
import { Contact as DeviceContact, requestPermissionsAsync } from "expo-contacts";
import type { AssistantPending, PickedContact } from "../api";
import { chooseFromContacts, pickPhone } from "../components/ContactListEditor";
import { colors, s } from "../ui";

type Match = { name: string; phone?: string; email?: string };
type Choice = { phone?: string; email?: string; from: "contacts" | "typed" } | null;

/** People in the user's contacts whose name matches. Read on the device only. */
async function findInContacts(name: string): Promise<Match[]> {
  if (Platform.OS === "web") return [];
  const perm = await requestPermissionsAsync();
  if (!perm.granted) return [];
  const found = await DeviceContact.getAll({ name, limit: 6 });
  const out: Match[] = [];
  for (const c of found) {
    const [full, phones, emails] = await Promise.all([c.getFullName(), c.getPhones(), c.getEmails()]);
    const m = { name: full || name, phone: pickPhone(phones), email: emails.find((e) => e.address)?.address };
    if (m.phone || m.email) out.push(m);
  }
  return out;
}

const detail = (m: { phone?: string | null; email?: string | null }) => m.phone || m.email || "";
const initial = (n: string) => n.trim().charAt(0).toUpperCase() || "?";

export default function PeopleCard({
  pending,
  busy,
  error,
  onConfirm,
  onCancel,
  onPicks,
}: {
  pending: AssistantPending;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
  /** Called whenever the picks change, so a spoken "yes" confirms exactly what the card shows. */
  onPicks: (contacts: PickedContact[], ready: boolean) => void;
}) {
  const people = pending.people ?? [];
  const [matches, setMatches] = useState<Record<number, Match[]>>({});
  const [choice, setChoice] = useState<Record<number, Choice>>({});
  const [typed, setTyped] = useState<Record<number, string>>({});
  const [looking, setLooking] = useState(Platform.OS !== "web");

  // Look each name up once. One match is picked for you (and shown); two or more, you choose.
  useEffect(() => {
    let live = true;
    (async () => {
      const found: Record<number, Match[]> = {};
      const picked: Record<number, Choice> = {};
      for (const [i, p] of people.entries()) {
        if (!p.needsContact) continue;
        try {
          found[i] = await findInContacts(p.name);
        } catch {
          found[i] = [];
        }
        if (found[i].length === 1) picked[i] = { phone: found[i][0].phone, email: found[i][0].email, from: "contacts" };
      }
      if (!live) return;
      setMatches(found);
      setChoice(picked);
      setLooking(false);
    })();
    return () => {
      live = false;
    };
  }, [pending.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const typedChoice = (v: string): Choice => {
    const t = v.trim();
    if (!t) return null;
    return t.includes("@") ? { email: t, from: "typed" } : { phone: t, from: "typed" };
  };
  const chosen = (i: number) => choice[i] ?? typedChoice(typed[i] ?? "");
  const missing = people.filter((p, i) => p.needsContact && !chosen(i));

  const picks: PickedContact[] = people.flatMap((p, i) => {
    const c = p.needsContact ? chosen(i) : null;
    return c ? [{ index: i, phone: c.phone, email: c.email }] : [];
  });
  const ready = !looking && missing.length === 0;
  const key = JSON.stringify(picks) + ready;
  useEffect(() => {
    onPicks(picks, ready);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickFromPhone = async (i: number) => {
    try {
      const c = await chooseFromContacts();
      if (c) setChoice((x) => ({ ...x, [i]: { phone: c.phone, email: c.email, from: "contacts" } }));
    } catch {
      // Permission refused or no number: they can still type one.
    }
  };

  return (
    <View style={[s.card, { borderColor: colors.primary, borderWidth: 2 }]}>
      <Text style={{ fontSize: 13, fontWeight: "700", color: colors.muted, letterSpacing: 0.5, textTransform: "uppercase" }}>
        Check this, then say yes
      </Text>
      {pending.title ? <Text style={[s.h1, { fontSize: 24, marginTop: 6 }]}>{pending.title}</Text> : null}
      {!pending.title ? <Text style={[s.body, { fontWeight: "700", marginTop: 6 }]}>{pending.summary}</Text> : null}

      <View style={{ marginTop: 10, gap: 10 }}>
        {people.map((p, i) => {
          const c = p.needsContact ? chosen(i) : { phone: p.phone ?? undefined, email: p.email ?? undefined, from: "typed" as const };
          const options = matches[i] ?? [];
          const several = p.needsContact && options.length > 1;
          const none = p.needsContact && !looking && options.length === 0;
          return (
            <View key={i}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: c ? colors.assignedBg : colors.unassignedBg, alignItems: "center", justifyContent: "center" }}>
                  <Text style={{ fontWeight: "800", color: c ? colors.assignedText : colors.text }}>{initial(p.name)}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[s.body, { fontWeight: "700" }]}>{p.name}</Text>
                  {c ? (
                    <Text style={[s.muted, { fontSize: 13 }]}>
                      {!p.needsContact ? detail(c) : c.from === "contacts" ? `${detail(c)} · from your contacts` : "Will be invited at what you typed"}
                    </Text>
                  ) : looking && p.needsContact ? (
                    <Text style={[s.muted, { fontSize: 13 }]}>Looking in your contacts…</Text>
                  ) : several ? (
                    <Text style={{ fontSize: 13, color: colors.danger, fontWeight: "700" }}>
                      {options.length} people called {p.name} in your contacts: which one?
                    </Text>
                  ) : (
                    <Text style={{ fontSize: 13, color: colors.danger, fontWeight: "700" }}>Not in your contacts: add a number or email</Text>
                  )}
                </View>
              </View>
              {several ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8, marginLeft: 48 }}>
                  {options.map((m, j) => {
                    const on = c?.from === "contacts" && detail(c) === detail(m);
                    return (
                      <Pressable
                        key={j}
                        onPress={() => setChoice((x) => ({ ...x, [i]: { phone: m.phone, email: m.email, from: "contacts" } }))}
                        style={[s.chip, { marginTop: 0, minHeight: 40, justifyContent: "center", borderColor: colors.primary, backgroundColor: on ? colors.assignedBg : colors.card }]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: on }}
                      >
                        <Text style={{ color: colors.primary, fontWeight: "700" }}>{m.name}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}
              {none && !(c && c.from === "contacts") ? (
                <View style={{ marginTop: 8, marginLeft: 48, gap: 6 }}>
                  <TextInput
                    style={[s.input, { marginBottom: 0, paddingVertical: 8 }]}
                    value={typed[i] ?? ""}
                    onChangeText={(v) => setTyped((x) => ({ ...x, [i]: v }))}
                    placeholder="Phone number or email"
                    placeholderTextColor={colors.muted}
                    autoCapitalize="none"
                    keyboardType="email-address"
                    accessibilityLabel={`Phone number or email for ${p.name}`}
                  />
                  {Platform.OS !== "web" ? (
                    <Pressable onPress={() => pickFromPhone(i)} hitSlop={6} accessibilityRole="button">
                      <Text style={{ color: colors.primary, fontWeight: "700" }}>Choose from contacts</Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        })}
      </View>

      {error ? <Text style={[s.error, { marginTop: 10, marginBottom: 0 }]}>{error}</Text> : null}
      <Pressable
        onPress={onConfirm}
        disabled={busy || looking || missing.length > 0}
        style={[s.button, { marginTop: 14, backgroundColor: colors.accent, opacity: busy || looking || missing.length ? 0.45 : 1 }]}
        accessibilityRole="button"
      >
        <Text style={[s.buttonText, { color: colors.onAccent }]}>
          {missing.length ? `Pick ${missing.map((p) => p.name).join(", ")} first` : pending.starts === "bill" ? "Yes, start bill and invite" : pending.title ? "Yes, create trip and invite" : "Yes, invite"}
        </Text>
      </Pressable>
      <Pressable onPress={onCancel} disabled={busy} hitSlop={6} style={{ alignSelf: "center", marginTop: 10 }} accessibilityRole="button">
        <Text style={{ color: colors.primary, fontWeight: "700" }}>Cancel</Text>
      </Pressable>
      <Text style={[s.muted, { fontSize: 13, marginTop: 6, textAlign: "center" }]}>
        Your contacts stay on this phone. Only the people you invite are sent.
      </Text>
    </View>
  );
}
