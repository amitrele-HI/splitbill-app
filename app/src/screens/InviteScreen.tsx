import React, { useState } from "react";
import { ScrollView, Text } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { api, type Contact } from "../api";
import ContactListEditor from "../components/ContactListEditor";
import type { RootStack } from "../navigation";
import { Button, s } from "../ui";

export default function InviteScreen({ route, navigation }: NativeStackScreenProps<RootStack, "Invite">) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const { tripId, householdId } = route.params;
      if (householdId) await api.inviteToHousehold(householdId, contacts);
      else if (tripId) await api.invite(tripId, contacts);
      navigation.goBack();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      {error ? <Text style={s.error}>{error}</Text> : null}
      <ContactListEditor contacts={contacts} onChange={setContacts} />
      <Button
        title={`Send ${contacts.length || ""} invite${contacts.length === 1 ? "" : "s"}`}
        onPress={send}
        loading={busy}
        disabled={contacts.length === 0}
        style={{ marginTop: 24 }}
      />
    </ScrollView>
  );
}
