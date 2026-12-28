import React, { useState } from "react";
import { ScrollView, Text } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { api, type Contact } from "../api";
import ContactListEditor from "../components/ContactListEditor";
import type { RootStack } from "../navigation";
import { Button, Field, s, SectionTitle } from "../ui";

export default function NewTripScreen({ route, navigation }: NativeStackScreenProps<RootStack, "NewTrip">) {
  const single = route.params?.kind === "bill";
  const [title, setTitle] = useState("");
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      if (single) {
        const b = await api.createSingleBill(title.trim(), contacts);
        navigation.replace("Bill", { id: b.id, title: b.title });
      } else {
        const t = await api.createTrip(title.trim(), contacts);
        navigation.replace("Trip", { id: t.id, title: t.title });
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      {error ? <Text style={s.error}>{error}</Text> : null}
      {single ? (
        <>
          <Field label="What's the bill for?" value={title} onChangeText={setTitle} placeholder="Dinner at Rosie's" />
          <Text style={[s.muted, { marginBottom: 4 }]}>Next you'll take a picture of the itemized receipt, then say who had what.</Text>
          <SectionTitle>Who was there?</SectionTitle>
          <Text style={[s.muted, { marginBottom: 12 }]}>
            They'll get a text or email. When it's settled, each person gets a link to pay their share, no app needed.
          </Text>
        </>
      ) : (
        <>
          <Field label="Where are you going?" value={title} onChangeText={setTitle} placeholder="Lake Tahoe, July 4th week" />
          <Text style={[s.muted, { marginBottom: 4 }]}>
            Add bills as you go: scan receipts, or log the rental and groceries. Nobody pays anybody until the trip is over,
            then one settle-up covers everything.
          </Text>
          <SectionTitle>Who's coming?</SectionTitle>
          <Text style={[s.muted, { marginBottom: 12 }]}>
            They'll get a text or email with a link to download SplitBill. Anyone on the trip can invite more people later.
          </Text>
        </>
      )}
      <ContactListEditor contacts={contacts} onChange={setContacts} />
      <Button title={single ? "Start bill" : "Start trip"} onPress={create} loading={busy} disabled={!title.trim()} style={{ marginTop: 24 }} />
    </ScrollView>
  );
}
