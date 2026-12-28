import React, { useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { api, type Member } from "../api";
import { useAuth } from "../auth";
import PeoplePicker from "../components/PeoplePicker";
import type { RootStack } from "../navigation";
import { Button, Field, s, SectionTitle } from "../ui";

/** Start a bill on the trip: name it, say who was there, then scan the receipt. */
export default function NewBillScreen({ route, navigation }: NativeStackScreenProps<RootStack, "NewBill">) {
  const { tripId } = route.params;
  const { user } = useAuth();
  const [members, setMembers] = useState<Member[]>([]);
  const [people, setPeople] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.getTrip(tripId).then(
      (t) => {
        setMembers(t.members);
        setPeople(t.members.map((m) => m.id));
      },
      (e) => setError((e as Error).message),
    );
  }, [tripId]);

  const create = async (scan?: "camera" | "library") => {
    setBusy(true);
    setError(null);
    try {
      const b = await api.createBill(tripId, title.trim(), people);
      navigation.replace("Bill", { id: b.id, title: b.title, scan });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const ready = !!title.trim() && people.length > 0;
  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      {error ? <Text style={s.error}>{error}</Text> : null}
      <Field label="What was it?" value={title} onChangeText={setTitle} placeholder="Dinner at Rosie's" autoFocus />
      <SectionTitle>Who was there?</SectionTitle>
      <Text style={[s.muted, { marginBottom: 10 }]}>Only these people can be given items from this bill.</Text>
      <PeoplePicker people={members} selected={people} onChange={setPeople} meId={user?.id} />
      <View style={{ marginTop: 24, gap: 10 }}>
        <Button title="📷 Take a photo of the receipt" onPress={() => create("camera")} loading={busy} disabled={!ready} />
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Button title="Choose a photo" variant="secondary" onPress={() => create("library")} disabled={!ready || busy} style={{ flex: 1 }} />
          <Button title="Type items in" variant="secondary" onPress={() => create()} disabled={!ready || busy} style={{ flex: 1 }} />
        </View>
      </View>
    </ScrollView>
  );
}
