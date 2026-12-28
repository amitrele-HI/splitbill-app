import React, { useState } from "react";
import { ScrollView, Text } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { api, type Contact } from "../api";
import ContactListEditor from "../components/ContactListEditor";
import type { RootStack } from "../navigation";
import { Button, Field, s, SectionTitle } from "../ui";

/** Roommates sharing a place: monthly bills, one-off expenses, and a settle-up at the end of each month. */
export default function NewHouseholdScreen({ navigation }: NativeStackScreenProps<RootStack, "NewHousehold">) {
  const [title, setTitle] = useState("");
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const h = await api.createHousehold(title.trim(), contacts);
      navigation.replace("Household", { id: h.id, title: h.title });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      {error ? <Text style={s.error}>{error}</Text> : null}
      <Field label="What do you call your place?" value={title} onChangeText={setTitle} placeholder="Apartment 4B" />
      <Text style={[s.muted, { marginBottom: 4 }]}>
        Add the bills that come every month, like rent and utilities, and who pays each one. Log groceries and other
        one-offs as they happen. At the end of the month, one settle-up evens everyone out.
      </Text>
      <SectionTitle>Who lives there?</SectionTitle>
      <Text style={[s.muted, { marginBottom: 12 }]}>
        They'll get a text or email with a link to download VacationSplit. You can add roommates later too.
      </Text>
      <ContactListEditor contacts={contacts} onChange={setContacts} />
      <Button title="Set up home" onPress={create} loading={busy} disabled={!title.trim()} style={{ marginTop: 24 }} />
    </ScrollView>
  );
}
