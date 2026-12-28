import React, { useState } from "react";
import { Alert, Platform, Pressable, Text, View } from "react-native";
import { Contact as DeviceContact, requestPermissionsAsync } from "expo-contacts";
import type { Contact } from "../api";
import { Button, Card, colors, Field, s } from "../ui";

/** Prefer a mobile number when a contact has several. */
export function pickPhone(phones: { label?: string; number?: string }[]): string | undefined {
  const withNumber = phones.filter((p) => p.number);
  return (withNumber.find((p) => /mobile|cell|iphone/i.test(p.label ?? "")) ?? withNumber[0])?.number;
}

/** Open the phone's contact picker and turn the chosen contact into an invitee. */
export async function chooseFromContacts(): Promise<Contact | null> {
  const picked = await DeviceContact.presentPicker();
  if (!picked) return null;
  const read = async () => {
    const [name, phones, emails] = await Promise.all([picked.getFullName(), picked.getPhones(), picked.getEmails()]);
    return { name, phone: pickPhone(phones), email: emails.find((e) => e.address)?.address };
  };
  let details;
  try {
    details = await read();
  } catch {
    // Some Android versions need contacts permission to read the picked contact's details.
    const perm = await requestPermissionsAsync();
    if (!perm.granted) throw new Error("Allow contacts access to invite people from your contacts.");
    details = await read();
  }
  if (!details.phone && !details.email) {
    throw new Error(`${details.name || "That contact"} has no phone number or email.`);
  }
  const c: Contact = {};
  if (details.name) c.name = details.name;
  if (details.phone) c.phone = details.phone;
  if (details.email) c.email = details.email;
  return c;
}

/** Collects a list of people to invite, each by phone number or email, typed in or picked from contacts. */
export default function ContactListEditor({
  contacts,
  onChange,
}: {
  contacts: Contact[];
  onChange: (c: Contact[]) => void;
}) {
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");

  const add = () => {
    const v = contact.trim();
    if (!v) return;
    const entry: Contact = v.includes("@") ? { email: v } : { phone: v };
    if (name.trim()) entry.name = name.trim();
    onChange([...contacts, entry]);
    setName("");
    setContact("");
  };

  return (
    <View>
      {contacts.map((c, i) => (
        <Card key={i} style={{ paddingVertical: 10 }}>
          <View style={s.row}>
            <View style={{ flex: 1 }}>
              <Text style={s.body}>{c.name || c.email || c.phone}</Text>
              {c.name ? <Text style={s.muted}>{[c.phone, c.email].filter(Boolean).join(" · ")}</Text> : null}
            </View>
            <Pressable onPress={() => onChange(contacts.filter((_, j) => j !== i))} hitSlop={10}>
              <Text style={{ color: colors.danger, fontWeight: "600" }}>Remove</Text>
            </Pressable>
          </View>
        </Card>
      ))}
      {Platform.OS !== "web" ? (
        <Button
          title="Choose from contacts"
          onPress={async () => {
            try {
              const c = await chooseFromContacts();
              if (c) onChange([...contacts, c]);
            } catch (e) {
              Alert.alert("Couldn't add contact", (e as Error).message);
            }
          }}
          style={{ marginBottom: 16 }}
        />
      ) : null}
      <Text style={[s.muted, { marginBottom: 8 }]}>Or type it in:</Text>
      <Field label="Name (optional)" value={name} onChangeText={setName} placeholder="Sam" />
      <Field
        label="Phone or email"
        value={contact}
        onChangeText={setContact}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        placeholder="(415) 555-0100 or sam@example.com"
        onSubmitEditing={add}
      />
      <Button title="+ Add person" variant="secondary" onPress={add} disabled={!contact.trim()} />
    </View>
  );
}
