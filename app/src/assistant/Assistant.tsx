// The voice assistant (AI version): a mic button on every signed-in screen that opens a panel
// for talking to the app. It adds to the screens, it doesn't replace them.
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Alert, Modal, Pressable, ScrollView, Text, TextInput, View, type ScrollViewInstance } from "react-native";
import { createNavigationContainerRef } from "@react-navigation/native";
import { api, type AssistantContext, type AssistantPending, type AssistantReply, type PickedContact } from "../api";
import { useAuth } from "../auth";
import type { RootStack } from "../navigation";
import { colors, s } from "../ui";
import PeopleCard from "./PeopleCard";
import { speak, speechAvailable, stopSpeaking, useListener } from "./voice";

export const navigationRef = createNavigationContainerRef<RootStack>();

/** Tap one to try it. These are the instructions shown when the panel opens. */
const EXAMPLES = [
  "New bill for dinner at Rosie's with Joe, Sarah and Pete",
  "Take a picture of the receipt",
  "On this receipt Joe had the pasta, Sarah the salad and Pete had the burger. We all shared the pitcher of beer",
  "Joe paid, with an 18 percent tip",
  "Add the cabin, $1,500, paid by me",
  "Invite Maria, her number is 415 555 0123",
  "Create a new trip called Lake Tahoe and include Joe, Sarah and Pete",
  "Who still has items to claim on this bill?",
];

// Only a plain yes or no answers a confirmation. "Yes, but change Joe's number" is a new request.
const YES = /^(yes|yeah|yep|yup|sure|ok|okay|confirm|confirmed|correct|do it|go ahead|please do|yes please|yes do it|that's right)$/;
const NO = /^(no|nope|cancel|stop|don't|do not|never mind|nevermind|no thanks|forget it)$/;
const UNDO = /^(undo|undo that|take that back|put it back)$/;
const plain = (t: string) => t.toLowerCase().replace(/[’]/g, "'").replace(/[.,!?]+/g, "").replace(/\s+/g, " ").trim();

type Action = { ok: boolean; summary: string; undoId?: string; undone?: boolean };
type Line = { role: "user" | "assistant"; text: string; actions?: Action[] };

// Screens re-load when the assistant changes something.
const RefreshContext = createContext(0);

/** Lets a screen open the voice panel, e.g. the big mic on the home screen. `listen` starts the mic. */
const ControlsContext = createContext<{ openAssistant: (listen?: boolean) => void }>({ openAssistant: () => {} });
export const useAssistant = () => useContext(ControlsContext);

/**
 * Start a bill from a receipt photo, on this trip or (from home) on its own: the bill screen opens
 * the camera, and the bill is named after the place and date on the receipt.
 */
export async function scanNewReceipt(tripId?: string) {
  const b = tripId ? await api.createBill(tripId, "Receipt") : await api.createSingleBill("Receipt", []);
  if (navigationRef.isReady()) navigationRef.navigate("Bill", { id: b.id, title: b.title, scan: "camera" });
}
export function useAssistantRefresh(load: () => void) {
  const version = useContext(RefreshContext);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    load();
  }, [version, load]);
}

/** What the user is looking at, so "this receipt" or "this trip" means something. */
function currentContext(): AssistantContext {
  if (!navigationRef.isReady()) return {};
  const route = navigationRef.getCurrentRoute();
  const p = (route?.params ?? {}) as Record<string, string | undefined>;
  switch (route?.name) {
    case "Trip":
      return { screen: "Trip", tripId: p.id };
    case "Bill":
      return { screen: "Bill", billId: p.id };
    case "BillPeople":
    case "Payers":
      return { screen: route.name, billId: p.id };
    case "AssignItem":
    case "EditItem":
      return { screen: route.name, billId: p.billId };
    case "Invite":
    case "NewBill":
    case "QuickExpense":
    case "RecordPayment":
      return { screen: route.name, tripId: p.tripId };
    default:
      return { screen: route?.name };
  }
}

export function AssistantProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [version, setVersion] = useState(0);
  const [open, setOpen] = useState(false);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [unavailableMessage, setUnavailableMessage] = useState<string | null>(null);
  const [listenOnOpen, setListenOnOpen] = useState(false);
  // Which screen is showing: home has its own big mic, and a trip gets a camera button.
  const [route, setRoute] = useState<{ name?: string; tripId?: string }>({});
  useEffect(() => {
    const update = () => {
      const r = navigationRef.isReady() ? navigationRef.getCurrentRoute() : undefined;
      setRoute({ name: r?.name, tripId: r?.name === "Trip" ? (r.params as { id?: string } | undefined)?.id : undefined });
    };
    update();
    return navigationRef.addListener("state", update);
  }, []);
  const openAssistant = useCallback((listen = false) => {
    setListenOnOpen(listen);
    setOpen(true);
  }, []);
  const [cameraBusy, setCameraBusy] = useState(false);

  // Checked each time the panel opens: the assistant can be switched off or hit its daily limit.
  useEffect(() => {
    if (!user || (!open && available !== null)) return;
    api.assistantStatus().then(
      (r) => {
        setAvailable(r.available);
        setUnavailableMessage(r.available ? null : (r.message ?? null));
      },
      () => setAvailable(false),
    );
  }, [user, open]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <ControlsContext.Provider value={{ openAssistant }}>
    <RefreshContext.Provider value={version}>
      {children}
      {user ? (
        <>
          {route.tripId ? (
            <Pressable
              onPress={async () => {
                if (cameraBusy) return;
                setCameraBusy(true);
                try {
                  await scanNewReceipt(route.tripId!);
                } catch (e) {
                  Alert.alert("Can't add a receipt", (e as Error).message);
                } finally {
                  setCameraBusy(false);
                }
              }}
              accessibilityRole="button"
              accessibilityLabel="Scan a receipt"
              style={({ pressed }) => ({
                position: "absolute",
                right: 90,
                bottom: 30,
                width: 52,
                height: 52,
                borderRadius: 26,
                backgroundColor: colors.card,
                borderWidth: 1.5,
                borderColor: colors.border,
                alignItems: "center",
                justifyContent: "center",
                opacity: pressed || cameraBusy ? 0.7 : 1,
                elevation: 4,
              })}
            >
              <CameraGlyph color={colors.text} size={24} />
            </Pressable>
          ) : null}
          {route.name !== "Trips" ? (
          <Pressable
            onPress={() => openAssistant(false)}
            accessibilityRole="button"
            accessibilityLabel="Open voice assistant"
            style={({ pressed }) => ({
              position: "absolute",
              right: 18,
              bottom: 26,
              width: 60,
              height: 60,
              borderRadius: 30,
              backgroundColor: colors.text,
              alignItems: "center",
              justifyContent: "center",
              opacity: pressed ? 0.85 : 1,
              shadowColor: "#000",
              shadowOpacity: 0.2,
              shadowRadius: 8,
              shadowOffset: { width: 0, height: 3 },
              elevation: 6,
            })}
          >
            <MicGlyph color="#fff" size={26} />
          </Pressable>
          ) : null}
          <AssistantPanel
            visible={open}
            listenOnOpen={listenOnOpen}
            available={available}
            unavailableMessage={unavailableMessage}
            onClose={() => setOpen(false)}
            onChanged={() => setVersion((v) => v + 1)}
          />
        </>
      ) : null}
    </RefreshContext.Provider>
    </ControlsContext.Provider>
  );
}

function AssistantPanel({
  visible,
  listenOnOpen,
  available,
  unavailableMessage,
  onClose,
  onChanged,
}: {
  visible: boolean;
  listenOnOpen: boolean;
  available: boolean | null;
  unavailableMessage: string | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [lines, setLines] = useState<Line[]>([]);
  const [pending, setPending] = useState<AssistantPending | null>(null);
  // Contacts picked on a people card, so "yes" out loud sends the same as the button.
  const picks = useRef<{ contacts: PickedContact[]; ready: boolean }>({ contacts: [], ready: true });
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scroll = useRef<ScrollViewInstance>(null);
  const canListen = speechAvailable();

  const say = useCallback(
    (text: string) => {
      if (!muted) speak(text);
    },
    [muted],
  );

  const handle = useCallback(
    (r: AssistantReply) => {
      // A pending action is shown once, in its confirm card, not also as a chat bubble.
      if (!r.pending || r.actions.length) {
        setLines((l) => [...l, { role: "assistant", text: r.pending ? "" : r.reply, actions: r.actions }]);
      }
      picks.current = { contacts: [], ready: !r.pending?.people?.some((p) => p.needsContact) };
      setConfirmError(null);
      setPending(r.pending ?? null);
      say(r.pending ? `${r.pending.summary} ${r.pending.people?.some((p) => p.needsContact) ? "Check the names, then say yes." : "Say yes or no."}` : r.reply);
      if (r.actions.some((a) => a.ok)) onChanged();
      if (r.navigate && navigationRef.isReady()) {
        // Opening the camera: close the panel first so the camera can show.
        if (r.navigate.scan) onClose();
        navigationRef.navigate(r.navigate.screen, { id: r.navigate.id, title: r.navigate.title, scan: r.navigate.scan } as never);
      }
    },
    [onChanged, say, onClose],
  );

  const confirm = useCallback(
    async (accept: boolean) => {
      if (!pending) return;
      if (accept && !picks.current.ready) {
        const msg = "Pick everyone's contact on the card first.";
        setConfirmError(msg);
        say(msg);
        return;
      }
      setBusy(true);
      setError(null);
      setConfirmError(null);
      try {
        handle(await api.assistantConfirm(pending.id, accept, accept ? picks.current.contacts : []));
      } catch (e) {
        const msg = (e as Error).message;
        // Still missing a contact: keep the card so they can pick it.
        if (/^Pick a contact/.test(msg)) setConfirmError(msg);
        else {
          setPending(null);
          setError(msg);
        }
      } finally {
        setBusy(false);
      }
    },
    [pending, handle],
  );

  // Put back what a voice change did. Runs on the server without the AI.
  const undo = useCallback(
    async (undoId: string) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        const r = await api.assistantUndo(undoId);
        setLines((l) =>
          l.map((line) => (line.actions?.some((a) => a.undoId === undoId) ? { ...line, actions: line.actions.map((a) => (a.undoId === undoId ? { ...a, undone: true } : a)) } : line)),
        );
        handle(r);
      } catch (e) {
        const msg = (e as Error).message;
        setError(msg);
        say(msg);
      } finally {
        setBusy(false);
      }
    },
    [busy, handle, say],
  );

  const send = useCallback(
    async (text: string) => {
      const t = text.trim();
      if (!t || busy) return;
      setError(null);
      const p = plain(t);
      // While something waits for a yes, a plain "yes" or "no" answers it directly, without the model.
      if (pending && YES.test(p)) {
        setLines((l) => [...l, { role: "user", text: t }]);
        return confirm(true);
      }
      if (pending && NO.test(p)) {
        setLines((l) => [...l, { role: "user", text: t }]);
        return confirm(false);
      }
      // "Undo" takes back the latest voice change that can still be undone.
      if (UNDO.test(p)) {
        const last = lines.flatMap((l) => l.actions ?? []).filter((a) => a.undoId && !a.undone).at(-1);
        setLines((l) => [...l, { role: "user", text: t }]);
        if (last?.undoId) return undo(last.undoId);
        const msg = "There's nothing I can undo right now.";
        setLines((l) => [...l, { role: "assistant", text: msg }]);
        say(msg);
        return;
      }
      const history = lines.filter((l) => l.text).slice(-10).map((l) => ({ role: l.role, text: l.text.slice(0, 1000) }));
      // Anything else replaces the waiting request; tell the AI what was on the card so it can redo it with the change.
      if (pending) history.push({ role: "assistant", text: `${pending.summary} (Not confirmed. The user said something else instead.)` });
      setLines((l) => [...l, { role: "user", text: t }]);
      setPending(null);
      setBusy(true);
      try {
        handle(await api.assistantTurn(t, currentContext(), history));
      } catch (e) {
        const msg = (e as Error).message;
        setError(msg);
        say(msg);
      } finally {
        setBusy(false);
      }
    },
    [busy, pending, lines, confirm, undo, handle, say],
  );

  const mic = useListener(send);

  useEffect(() => {
    if (!visible) {
      stopSpeaking();
      if (mic.listening) mic.stop();
    } else if (listenOnOpen && canListen && available !== false && !mic.listening) {
      // Opened from a big mic: start listening straight away.
      mic.start();
    }
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 50);
  }, [lines, pending, mic.interim]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: "rgba(14,34,56,0.35)", justifyContent: "flex-end" }}>
        <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close voice assistant" />
        <View
          style={{
            backgroundColor: colors.bg,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            maxHeight: "88%",
            minHeight: "62%",
            paddingTop: 14,
          }}
        >
          {/* Header */}
          <View style={[s.row, { paddingHorizontal: 20, marginBottom: 6 }]}>
            <Text style={[s.body, { fontWeight: "800", fontSize: 19, flex: 1 }]}>
              Voice assistant <Text style={{ color: colors.assignedText, fontSize: 13 }}> AI</Text>
            </Text>
            <Pressable
              onPress={() => {
                setMuted((m) => !m);
                stopSpeaking();
              }}
              hitSlop={8}
              style={{ marginRight: 18 }}
              accessibilityLabel={muted ? "Read replies aloud" : "Stop reading replies aloud"}
            >
              <Text style={{ color: colors.primary, fontWeight: "700" }}>{muted ? "Sound off" : "Sound on"}</Text>
            </Pressable>
            <Pressable onPress={onClose} hitSlop={8} accessibilityLabel="Close">
              <Text style={{ color: colors.primary, fontWeight: "700" }}>Done</Text>
            </Pressable>
          </View>

          <ScrollView ref={scroll} contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 12 }} keyboardShouldPersistTaps="handled">
            {available === false ? (
              <View style={[s.card, { borderColor: colors.unassigned }]}>
                <Text style={s.body}>{unavailableMessage ?? "The voice assistant isn't available right now. Everything still works on the screens."}</Text>
              </View>
            ) : null}

            {lines.length === 0 ? (
              <View>
                <Text style={[s.body, { fontWeight: "700", marginTop: 6 }]}>Use your voice to interact.</Text>
                <Text style={[s.muted, { marginTop: 4, marginBottom: 10 }]}>
                  Tap the microphone and talk. I can start trips and invite people, add bills and expenses, say who had what on a
                  receipt, and who paid. For example:
                </Text>
                {EXAMPLES.map((e) => (
                  <Pressable key={e} onPress={() => setTyped(e)} accessibilityRole="button" accessibilityLabel={`Example: ${e}`}>
                    <View style={[s.card, { paddingVertical: 10, marginBottom: 8 }]}>
                      <Text style={[s.body, { fontSize: 15 }]}>“{e}”</Text>
                    </View>
                  </Pressable>
                ))}
                <Text style={[s.muted, { fontSize: 13, marginTop: 2 }]}>
                  I'll always ask before inviting anyone, settling up, or saying someone else paid. Every change I make has an Undo
                  button (or just say "undo"), and shows on the trip for everyone. Deleting or editing your profile stays on the screens.
                </Text>
              </View>
            ) : null}

            {lines.map((l, i) => (
              <View key={i} style={{ alignItems: l.role === "user" ? "flex-end" : "flex-start", marginBottom: 8 }}>
                <View
                  style={{
                    maxWidth: "88%",
                    backgroundColor: l.role === "user" ? colors.accent : colors.card,
                    borderRadius: 16,
                    paddingVertical: 9,
                    paddingHorizontal: 13,
                    borderWidth: l.role === "user" ? 0 : 1,
                    borderColor: colors.border,
                  }}
                >
                  {l.text ? <Text style={[s.body, { color: colors.text, fontSize: 15 }]}>{l.text}</Text> : null}
                  {l.actions?.filter((a) => a.summary).map((a, j) => (
                    <View key={j} style={{ flexDirection: "row", alignItems: "flex-start", marginTop: 4, gap: 10 }}>
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 13,
                          color: a.undone ? colors.muted : a.ok ? colors.assignedText : colors.danger,
                          fontWeight: "600",
                          textDecorationLine: a.undone ? "line-through" : "none",
                        }}
                      >
                        {a.ok ? "✓ " : "✕ "}
                        {a.summary}
                      </Text>
                      {a.undoId && !a.undone ? (
                        <Pressable onPress={() => undo(a.undoId!)} disabled={busy} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Undo: ${a.summary}`}>
                          <Text style={{ fontSize: 13, fontWeight: "800", color: colors.primary }}>Undo</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ))}
                </View>
              </View>
            ))}

            {pending?.kind === "people" ? (
              <PeopleCard
                pending={pending}
                busy={busy}
                error={confirmError}
                onConfirm={() => confirm(true)}
                onCancel={() => confirm(false)}
                onPicks={(contacts, ready) => {
                  picks.current = { contacts, ready };
                }}
              />
            ) : pending ? (
              <View style={[s.card, { borderColor: colors.primary, borderWidth: 2 }]}>
                <Text style={[s.body, { fontWeight: "700" }]}>{pending.summary}</Text>
                <View style={[s.row, { marginTop: 12, gap: 10 }]}>
                  <Pressable onPress={() => confirm(true)} disabled={busy} style={[s.button, { flex: 1, backgroundColor: colors.accent }]} accessibilityRole="button">
                    <Text style={[s.buttonText, { color: colors.onAccent }]}>Yes, do it</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => confirm(false)}
                    disabled={busy}
                    style={[s.button, { flex: 1, backgroundColor: colors.card, borderWidth: 1.5, borderColor: colors.accent }]}
                    accessibilityRole="button"
                  >
                    <Text style={[s.buttonText, { color: colors.primary }]}>Cancel</Text>
                  </Pressable>
                </View>
                <Text style={[s.muted, { fontSize: 13, marginTop: 8 }]}>Or say “yes” or “no”.</Text>
              </View>
            ) : null}

            {busy ? <Text style={[s.muted, { marginTop: 4 }]}>Working on it…</Text> : null}
            {mic.interim ? <Text style={[s.body, { marginTop: 6, color: colors.muted, fontStyle: "italic" }]}>{mic.interim}</Text> : null}
            {error || mic.error ? <Text style={[s.error, { marginTop: 6 }]}>{error ?? mic.error}</Text> : null}
          </ScrollView>

          {/* Talk / type */}
          <View style={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 26, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.bg }}>
            <View style={{ alignItems: "center", marginBottom: 10 }}>
              <Pressable
                onPress={() => (mic.listening ? mic.stop() : mic.start())}
                disabled={!canListen || busy || available === false}
                accessibilityRole="button"
                accessibilityLabel={mic.listening ? "Stop listening" : "Talk"}
                style={{
                  width: 76,
                  height: 76,
                  borderRadius: 38,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: mic.listening ? colors.danger : colors.text,
                  opacity: !canListen || available === false ? 0.35 : 1,
                  borderWidth: mic.listening ? 6 : 0,
                  borderColor: "rgba(217,72,95,0.25)",
                }}
              >
                <MicGlyph color="#fff" size={32} />
              </Pressable>
              <Text style={[s.muted, { marginTop: 6, fontSize: 13 }]}>
                {!canListen ? "Voice isn't available in this browser. Type instead." : mic.listening ? "Listening… tap to stop" : "Tap to talk"}
              </Text>
            </View>
            <View style={[s.row, { gap: 8 }]}>
              <TextInput
                style={[s.input, { flex: 1, marginBottom: 0 }]}
                value={typed}
                onChangeText={setTyped}
                placeholder="Or type here"
                placeholderTextColor={colors.muted}
                onSubmitEditing={() => {
                  send(typed);
                  setTyped("");
                }}
                returnKeyType="send"
                accessibilityLabel="Type a request"
              />
              <Pressable
                onPress={() => {
                  send(typed);
                  setTyped("");
                }}
                disabled={!typed.trim() || busy || available === false}
                style={[s.button, { backgroundColor: colors.accent, opacity: !typed.trim() || busy ? 0.4 : 1, paddingHorizontal: 20 }]}
                accessibilityRole="button"
                accessibilityLabel="Send"
              >
                <Text style={[s.buttonText, { color: colors.onAccent }]}>Send</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

/** A simple camera drawn with views. */
export function CameraGlyph({ color, size }: { color: string; size: number }) {
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <View style={{ position: "absolute", top: size * 0.14, width: size * 0.34, height: size * 0.16, borderTopLeftRadius: 3, borderTopRightRadius: 3, backgroundColor: color }} />
      <View style={{ width: size * 0.92, height: size * 0.62, marginTop: size * 0.12, borderRadius: size * 0.12, borderWidth: size * 0.09, borderColor: color, alignItems: "center", justifyContent: "center" }}>
        <View style={{ width: size * 0.3, height: size * 0.3, borderRadius: size * 0.15, borderWidth: size * 0.08, borderColor: color }} />
      </View>
    </View>
  );
}

/** A simple microphone drawn with views, so no icon font is needed. */
export function MicGlyph({ color, size }: { color: string; size: number }) {
  const w = size * 0.42;
  return (
    <View style={{ alignItems: "center", width: size, height: size }}>
      <View style={{ width: w, height: size * 0.6, borderRadius: w / 2, backgroundColor: color }} />
      <View
        style={{
          position: "absolute",
          top: size * 0.3,
          width: size * 0.7,
          height: size * 0.42,
          borderBottomLeftRadius: size * 0.35,
          borderBottomRightRadius: size * 0.35,
          borderWidth: size * 0.08,
          borderTopWidth: 0,
          borderColor: color,
        }}
      />
      <View style={{ position: "absolute", top: size * 0.72, width: size * 0.08, height: size * 0.18, backgroundColor: color }} />
      <View style={{ position: "absolute", top: size * 0.88, width: size * 0.4, height: size * 0.08, borderRadius: 2, backgroundColor: color }} />
    </View>
  );
}
