// Quick pay: one button that pays the person you owe the best way you both use. The app picks
// (see ../quickPay.ts); if that way doesn't work on this phone, it moves on to the next one.
import React, { useMemo, useState } from "react";
import { Alert, Linking, Platform, Pressable, Text, View } from "react-native";
import type { Member } from "../api";
import { payLinks, requestLinks } from "../payLinks";
import { hasPaySetup, METHOD_NAME, noOptionReason, otherWays, preferredWay, quickPayOptions, type Method } from "../quickPay";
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
  onSetup,
}: {
  payer: Member;
  payee: Member;
  amountCents: number;
  note: string;
  /** Mark the payment as made, saying how. */
  onPaid: (method?: Method) => void;
  /** Open your payment settings (shown when you haven't set up Quick pay). */
  onSetup?: () => void;
}) {
  const quick = useMemo(() => quickPayOptions(payer, payee, Platform.OS), [payer, payee]);
  // Every way you could pay, so you can always choose: the Quick pay picks first, then ways the
  // person hasn't set up but that can still reach them.
  const options = useMemo(() => [...quick, ...otherWays(payer, payee, Platform.OS)], [quick, payer, payee]);
  // With no Quick pay pick, nothing is chosen until you tap a way.
  const [i, setI] = useState<number | null>(quick.length ? 0 : null);
  const [tried, setTried] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [manual, setManual] = useState<{ text: string } | null>(null);

  const pick = (n: number) => {
    setI(n);
    setTried(false);
    setManual(null);
  };

  const setupLink =
    onSetup && !hasPaySetup(payer) ? (
      <Pressable onPress={onSetup} hitSlop={6} accessibilityRole="button" style={{ marginTop: 8 }}>
        <Text style={{ color: colors.primary, fontWeight: "700", fontSize: 14 }}>⚙ Set up Quick pay: how you like to pay and get paid</Text>
      </Pressable>
    ) : null;

  /** One tap per way to pay. */
  const chips = (label: string) =>
    options.length > (i === null ? 0 : 1) ? (
      <View style={{ marginTop: 8 }}>
        <Text style={[s.muted, { fontSize: 13 }]}>{label}</Text>
        <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap", marginTop: 2 }}>
          {options.map((o, n) =>
            n === i ? null : (
              <Pressable
                key={o.method}
                onPress={() => pick(n)}
                style={[s.chip, { borderColor: colors.primary, paddingVertical: 6, paddingHorizontal: 12 }]}
                accessibilityRole="button"
                accessibilityLabel={`Pay with ${METHOD_NAME[o.method]}`}
              >
                <Text style={{ color: colors.primary, fontWeight: "700", fontSize: 14 }}>{METHOD_NAME[o.method]}</Text>
              </Pressable>
            ),
          )}
        </View>
      </View>
    ) : null;

  if (i === null) {
    const reason = noOptionReason(payer, payee, Platform.OS);
    const body = `Hi ${payee.name}, how do you want me to pay you ${money(amountCents)} for ${note}? You can set it in SplitBill under Settings.`;
    const askUrl = payee.phone ? `sms:${payee.phone}${Platform.OS === "ios" ? "&" : "?"}body=${encodeURIComponent(body)}` : `mailto:${payee.email}?body=${encodeURIComponent(body)}`;
    return (
      <View style={{ marginTop: 6 }}>
        <Text style={s.muted}>{reason}</Text>
        <Pressable onPress={() => open(askUrl)} style={[s.chip, { borderColor: colors.primary, alignSelf: "flex-start", paddingVertical: 6, paddingHorizontal: 12 }]} accessibilityRole="button">
          <Text style={{ color: colors.primary, fontWeight: "700" }}>Ask {payee.name}</Text>
        </Pressable>
        {chips("Or pay with")}
        {setupLink}
      </View>
    );
  }

  const current = options[Math.min(i, options.length - 1)];
  // "Didn't work" moves through the Quick pay picks only; the other ways are there to choose.
  const next = i + 1 < quick.length ? options[i + 1] : undefined;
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
          {current.tier === 4 ? "Pay" : "Quick pay"} {money(amountCents)} · {METHOD_NAME[current.method]}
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

      {chips("Or pay with")}
      {setupLink}
    </View>
  );
}

/**
 * Ask someone who owes you to pay, your preferred way: a Venmo request when you both use Venmo,
 * otherwise a text (or email) with a link that pays you.
 */
export function RequestPay({
  me,
  from,
  amountCents,
  note,
  onSetup,
}: {
  me: Member;
  from: Member;
  amountCents: number;
  note: string;
  onSetup?: () => void;
}) {
  const method = preferredWay(me);
  if (!method || !hasPaySetup(me)) {
    return onSetup ? (
      <Pressable onPress={onSetup} hitSlop={6} accessibilityRole="button" style={{ marginTop: 4 }}>
        <Text style={{ color: colors.primary, fontWeight: "700", fontSize: 14 }}>⚙ Set up how you get paid, to request it</Text>
      </Pressable>
    ) : null;
  }
  const request = async () => {
    const r = requestLinks(method, { me, from, amountCents, note });
    if (r.app || r.web) {
      const ok = Platform.OS === "web" ? (await open(r.web)) || (await open(r.app)) : (await open(r.app)) || (await open(r.web));
      if (ok) return;
    }
    const body = encodeURIComponent(
      r.message ?? `Hi ${from.name}, you owe me ${money(amountCents)} for ${note}. Could you pay me on ${METHOD_NAME[method]}? Thanks!`,
    );
    const url = from.phone ? `sms:${from.phone}${Platform.OS === "ios" ? "&" : "?"}body=${body}` : from.email ? `mailto:${from.email}?body=${body}` : null;
    if (!(await open(url ?? undefined))) Alert.alert("Can't open messages", `Ask ${from.name} to pay you ${money(amountCents)} on ${METHOD_NAME[method]}.`);
  };
  return (
    <Pressable
      onPress={request}
      accessibilityRole="button"
      accessibilityLabel={`Request ${money(amountCents)} from ${from.name} with ${METHOD_NAME[method]}`}
      style={({ pressed }) => [s.chip, { borderColor: colors.primary, alignSelf: "flex-start", paddingVertical: 7, paddingHorizontal: 12, marginTop: 4, opacity: pressed ? 0.8 : 1 }]}
    >
      <Text style={{ color: colors.primary, fontWeight: "800", fontSize: 14 }}>
        Request {money(amountCents)} · {METHOD_NAME[method]}
      </Text>
    </Pressable>
  );
}
