import React from "react";
import { Pressable, Text, View } from "react-native";
import type { Member } from "../api";
import { colors, s } from "../ui";

/** Tap people on or off. Used for "who was there" and "split among". */
export default function PeoplePicker({
  people,
  selected,
  onChange,
  meId,
  single,
}: {
  people: Member[];
  selected: string[];
  onChange: (ids: string[]) => void;
  meId?: string;
  /** Pick exactly one (e.g. who paid). */
  single?: boolean;
}) {
  const all = people.every((p) => selected.includes(p.id));
  const toggle = (id: string) => {
    if (single) return onChange([id]);
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  };
  return (
    <View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {people.map((p) => {
          const on = selected.includes(p.id);
          return (
            <Pressable
              key={p.id}
              onPress={() => toggle(p.id)}
              accessibilityRole={single ? "radio" : "checkbox"}
              accessibilityState={{ checked: on }}
              style={{
                paddingVertical: 9,
                paddingHorizontal: 14,
                borderRadius: 999,
                borderWidth: 1.5,
                borderColor: on ? colors.accent : colors.border,
                backgroundColor: on ? colors.accent : colors.card,
              }}
            >
              <Text style={{ fontWeight: on ? "700" : "500", color: on ? colors.onAccent : colors.text }}>
                {on ? "✓ " : ""}
                {p.id === meId ? "Me" : p.name}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {!single && people.length > 2 ? (
        <Pressable onPress={() => onChange(all ? [] : people.map((p) => p.id))} hitSlop={8} style={{ marginTop: 10 }}>
          <Text style={{ color: colors.primary, fontWeight: "600" }}>{all ? "Clear" : "Everyone"}</Text>
        </Pressable>
      ) : null}
      {!single ? <Text style={[s.muted, { marginTop: 6 }]}>{selected.length} of {people.length} selected</Text> : null}
    </View>
  );
}
