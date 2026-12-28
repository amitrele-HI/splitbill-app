import React, { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, Text } from "react-native";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";
import { Button, colors, Field, s } from "../ui";

type Stage = "contact" | "code";

export default function SignInScreen() {
  const { signIn } = useAuth();
  const [stage, setStage] = useState<Stage>("contact");
  const [contact, setContact] = useState("");
  const [code, setCode] = useState("");
  const [isNew, setIsNew] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [devCode, setDevCode] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const sendCode = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.requestCode(contact);
      setIsNew(false);
      setDevCode(r.devCode);
      setStage("code");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.verify(isNew ? { contact, code, name, email, phone } : { contact, code });
      await signIn(r.token, r.user);
    } catch (e) {
      // New here: the server only says so (and shares what the invite told it) after the code checks out.
      if (e instanceof ApiError && e.status === 422 && e.data.needsProfile) {
        const p = (e.data.prefill ?? {}) as { name?: string; email?: string | null; phone?: string | null };
        setName(p.name ?? "");
        // Show the contact they just verified as they typed it; the server normalizes it.
        const byEmail = contact.includes("@");
        setEmail(byEmail ? contact.trim() : (p.email ?? ""));
        setPhone(byEmail ? (p.phone ?? "") : contact.trim());
        setIsNew(true);
      } else {
        setError((e as Error).message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={[s.content, { paddingTop: 80 }]} keyboardShouldPersistTaps="handled">
        <Text style={s.h1}>VacationSplit <Text style={{ color: colors.primary }}>AI</Text></Text>
        <Text style={[s.muted, { marginBottom: 28, marginTop: 4 }]}>Split trip costs with friends and monthly bills with roommates. Tap the mic and just say what happened.</Text>
        {error ? <Text style={s.error}>{error}</Text> : null}

        {stage === "contact" ? (
          <>
            <Field
              label="Phone number or email"
              value={contact}
              onChangeText={setContact}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              placeholder="(415) 555-0100 or you@example.com"
            />
            <Button title="Send code" onPress={sendCode} loading={busy} disabled={!contact.trim()} />
          </>
        ) : (
          <>
            <Text style={[s.body, { marginBottom: 12 }]}>We sent a 6-digit code to {contact}.</Text>
            {devCode ? <Text style={[s.muted, { marginBottom: 12 }]}>Dev mode code: {devCode}</Text> : null}
            <Field label="Code" value={code} onChangeText={setCode} keyboardType="number-pad" maxLength={6} />
            {isNew ? (
              <>
                <Text style={[s.body, { fontWeight: "600", marginVertical: 8 }]}>Create your account</Text>
                <Field label="Name" value={name} onChangeText={setName} placeholder="Your name" />
                <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
                <Field label="Phone" value={phone} onChangeText={setPhone} keyboardType="phone-pad" />
              </>
            ) : null}
            <Button
              title={isNew ? "Create account" : "Sign in"}
              onPress={verify}
              loading={busy}
              disabled={code.length < 6 || (isNew && (!name.trim() || !email.trim() || !phone.trim()))}
            />
            <Button
              title="Use a different number or email"
              variant="secondary"
              onPress={() => setStage("contact")}
              style={{ marginTop: 10 }}
            />
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
