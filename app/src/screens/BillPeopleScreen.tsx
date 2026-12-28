import React, { useEffect, useState } from "react";
import { ScrollView, Text } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { api, type Member } from "../api";
import { useAuth } from "../auth";
import PeoplePicker from "../components/PeoplePicker";
import type { RootStack } from "../navigation";
import { Button, s } from "../ui";

/** Change who was there for a bill. Items shared with "everyone" follow this list. */
export default function BillPeopleScreen({ route, navigation }: NativeStackScreenProps<RootStack, "BillPeople">) {
  const { id } = route.params;
  const { user } = useAuth();
  const [tripMembers, setTripMembers] = useState<Member[]>([]);
  const [people, setPeople] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.getBill(id).then(
      (b) => {
        setTripMembers(b.tripMembers);
        setPeople(b.members.map((m) => m.id));
      },
      (e) => setError((e as Error).message),
    );
  }, [id]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.setBillPeople(id, people);
      navigation.goBack();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content}>
      {error ? <Text style={s.error}>{error}</Text> : null}
      <Text style={[s.muted, { marginBottom: 12 }]}>
        Only people who were there can be given items. Anything shared with everyone is split among them.
      </Text>
      <PeoplePicker people={tripMembers} selected={people} onChange={setPeople} meId={user?.id} />
      <Button title="Save" onPress={save} loading={busy} disabled={people.length === 0} style={{ marginTop: 24 }} />
    </ScrollView>
  );
}
