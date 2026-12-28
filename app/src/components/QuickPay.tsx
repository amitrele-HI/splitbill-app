// Quick pay: one button that pays the person you owe the best way you both use. The app picks
// (see ../quickPay.ts); if that way doesn't work on this phone, it moves on to the next one.
import React, { useMemo, useState } from "react";
import { Alert, Linking, Platform, Pressable, Text, View } from "react-native";
import type { Member } from "../api";
import { payLinks } from "../payLinks";
import { METHOD_NAME, noOptionReason, quickPayOptions, type Method } from "../quickPay";
import { colors, money, s } from "../ui";

async function open(url: string | undefined): Promise<boolean> {
  if (!url) return false;
  try {
    await Linking.openURL(url);
    return true;
  } catch {
    return false;
  }
}

/** Ask before opening, when there's something to know first (Apple Cash happens in Messages). */
const ask = (title: string, text: string) =>
  new Promise<boolean>((resolve) => {
    if (Platform.OS === "web") return resolve(globalThis.confirm?.(`${title}\n\n${text}`) ?? true);
    Alert.alert(title, text, [
      { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
      { text: "Open", onPress: () => resolve(true) },
    ]);
  });

export default function QuickPay({
  payer,
  payee,
  amountCents,
  note,
  onPaid,
}: {
  payer: Member;
  payee: Member;
  amountCents: number;
  note: string;
  /** Mark the payment as made, saying how. */
  onPaid: (method?: Method) => void;
}) {
  const options = useMemo(() => quickPayOptions(payer, payee, Platform.OS), [payer, payee]);
  const [i, setI] = useState(0);
  const [tried, setTried] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [manual, setManual] = useState<{ text: string } | null>(null);
  const [showAll, setShowAll] = useState(false);

  const pick = (n: number) => {
    setI(n);
    setTried(false);
    setManual(null);
  };

  if (options.length === 0) {
    const reason = noOptionReason(payer, payee, Platform.OS);
    const body = `Hi ${payee.name}, how do you want me to pay you ${money(amountCents)} for ${note}? You can set it in VacationSplit under Profile.`;
    const askUrl = payee.phone ? `sms:${payee.phone}${Platform.OS === "ios" ? "&" : "?"}body=${encodeURIComponent(body)}` : `mailto:${payee.email}?body=${encodeURIComponent(body)}`;
    return (
      <View style={{ marginTop: 6 }}>
        <Text style={s.muted}>{reason}</Text>
        <Pressable onPress={() => open(askUrl)} style={[s.chip, { borderColor: colors.primary, alignSelf: "flex-start", paddingVertical: 6, paddingHorizontal: 12 }]} accessibilityRole="button">
          <Text style={{ color: colors.primary, fontWeight: "700" }}>Ask {payee.name}</Text>
        </Pressable>
      </View>
    );
  }

  const current = options[Math.min(i, options.length - 1)];
  const next = options[i + 1];
  const req = { payee, amountCents, note };

  const attempt = async () => {
    setNotice(null);
    const links = payLinks(current.method, req);
    if (links.manual) {
      setManual(links.manual);
      setTried(true);
      return;
    }
    if (links.hint && !(await ask(METHOD_NAME[current.method], links.hint))) return;
    // On a phone, try the app first. If it isn't installed, move on to the next way rather than
    // sending you to a website for something you don't use.
    let ok = false;
    if (Platform.OS === "web") ok = (await open(links.web)) || (await open(links.app));
    else ok = links.app ? await open(links.app) : await open(links.web);
    if (!ok) {
      if (next) {
        setNotice(`${METHOD_NAME[current.method]} isn't on this phone, so here's the next way.`);
        pick(i + 1);
      } else {
        setNotice(`${METHOD_NAME[current.method]} isn't on this phone, and there's no other way you both use.`);
      }
      return;
    }
    setTried(true);
  };

  return (
    <View style={{ marginTop: 8 }}>
      <Pressable
        onPress={attempt}
        accessibilityRole="button"
        accessibilityLabel={`Quick pay ${money(amountCents)} with ${METHOD_NAME[current.method]}`}
        style={({ pressed }) => [s.button, { backgroundColor: colors.accent, opacity: pressed ? 0.85 : 1, paddingVertical: 12 }]}
      >
        <Text style={[s.buttonText, { color: colors.onAccent }]}>
          Quick pay {money(amountCents)} · {METHOD_NAME[current.method]}
        </Text>
      </Pressable>
      <Text style={[s.muted, { fontSize: 13, marginTop: 4, textAlign: "center" }]}>{current.reason}</Text>
      {notice ? <Text style={[s.muted, { fontSize: 13, marginTop: 4, color: colors.owe, textAlign: "center" }]}>{notice}</Text> : null}

      {manual ? (
        <View style={[s.card, { marginTop: 8, marginBottom: 0, paddingVertical: 10 }]}>
          <Text style={[s.body, { fontSize: 15 }]}>{manual.text}</Text>
        </View>
      ) : null}

      {tried ? (
        <View style={{ marginTop: 8 }}>
          <Text style={[s.body, { fontWeight: "700", fontSize: 15, marginBottom: 6 }]}>Did it go through?</Text>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Pressable onPress={() => onPaid(current.method)} style={[s.chip, { borderColor: colors.assigned, backgroundColor: colors.assignedBg, paddingVertical: 7, paddingHorizontal: 12, marginTop: 0 }]} accessibilityRole="button">
              <Text style={{ color: colors.assignedText, fontWeight: "800" }}>Yes, I paid with {METHOD_NAME[current.method]}</Text>
            </Pressable>
            {next ? (
              <Pressable onPress={() => pick(i + 1)} style={[s.chip, { borderColor: colors.primary, paddingVertical: 7, paddingHorizontal: 12, marginTop: 0 }]} accessibilityRole="button">
                <Text style={{ color: colors.primary, fontWeight: "700" }}>Didn't work · try {METHOD_NAME[next.method]}</Text>
              </Pressable>
            ) : (
              <Text style={[s.muted, { fontSize: 13, alignSelf: "center" }]}>No other ways you both use.</Text>
            )}
          </View>
        </View>
      ) : null}

      {options.length > 1 ? (
        <View style={{ marginTop: 6 }}>
          <Pressable onPress={() => setShowAll((v) => !v)} hitSlop={6} accessibilityRole="button">
            <Text style={{ color: colors.primary, fontWeight: "600", fontSize: 13 }}>
              {showAll ? "Hide other ways" : `Other ways ${payee.name} takes (${options.length - 1})`}
            </Text>
          </Pressable>
          {showAll ? (
            <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
              {options.map((o, n) =>
                n === i ? null : (
                  <Pressable key={o.method} onPress={() => pick(n)} style={[s.chip, { borderColor: colors.border, paddingVertical: 5, paddingHorizontal: 10 }]} accessibilityRole="button">
                    <Text style={{ color: colors.text, fontSize: 13 }}>{METHOD_NAME[o.method]}</Text>
                  </Pressable>
                ),
              )}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
