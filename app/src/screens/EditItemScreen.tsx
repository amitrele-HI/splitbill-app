import React, { useState } from "react";
import { ScrollView, Text } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { api } from "../api";
import type { RootStack } from "../navigation";
import { Button, Field, money, parseMoney, s } from "../ui";

/** Add an item by hand (missed by the scan, or no receipt photo at all). */
export default function EditItemScreen({ route, navigation }: NativeStackScreenProps<RootStack, "EditItem">) {
  const { billId, receiptId } = route.params;
  const [desc, setDesc] = useState("");
  const [price, setPrice] = useState("");
  const [qty, setQty] = useState("1");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const cents = parseMoney(price);
    const quantity = Number(qty);
    if (cents === null || !desc.trim()) {
      setError("Enter a name and a valid price");
      return;
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      setError("Quantity must be a whole number from 1 to 99");
      return;
    }
    setBusy(true);
    try {
      let rid = receiptId;
      // Tax/tip live on a receipt, so create an empty manual one if this is the first item.
      if (!rid) {
        const t = await api.addManualReceipt(billId);
        rid = t.receipts[t.receipts.length - 1]?.id;
      }
      await api.addItem(billId, desc.trim(), cents, quantity, rid);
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
      <Field label="Item" value={desc} onChangeText={setDesc} placeholder="Margherita pizza" autoFocus />
      <Field label="How many were ordered?" value={qty} onChangeText={setQty} keyboardType="number-pad" />
      <Field
        label={Number(qty) > 1 ? `Price for all ${qty} ($)` : "Price ($)"}
        value={price}
        onChangeText={setPrice}
        keyboardType="decimal-pad"
        placeholder="18.50"
      />
      {Number(qty) > 1 && parseMoney(price) ? (
        <Text style={[s.muted, { marginTop: -6, marginBottom: 12 }]}>
          {money(Math.round(parseMoney(price)! / Number(qty)))} each. People then claim how many they had.
        </Text>
      ) : null}
      <Button title="Add item" onPress={save} loading={busy} />
    </ScrollView>
  );
}
