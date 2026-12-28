import React from "react";
import { ActivityIndicator, View } from "react-native";
import { NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { useAuth } from "./auth";
import { navigationRef } from "./assistant/Assistant";
import AssignItemScreen from "./screens/AssignItemScreen";
import BillPeopleScreen from "./screens/BillPeopleScreen";
import BillScreen from "./screens/BillScreen";
import EditItemScreen from "./screens/EditItemScreen";
import HouseholdScreen from "./screens/HouseholdScreen";
import InviteScreen from "./screens/InviteScreen";
import NewHouseholdScreen from "./screens/NewHouseholdScreen";
import RecurringScreen from "./screens/RecurringScreen";
import NewBillScreen from "./screens/NewBillScreen";
import NewTripScreen from "./screens/NewTripScreen";
import PayersScreen from "./screens/PayersScreen";
import ProfileScreen from "./screens/ProfileScreen";
import QuickExpenseScreen from "./screens/QuickExpenseScreen";
import RecordPaymentScreen from "./screens/RecordPaymentScreen";
import SignInScreen from "./screens/SignInScreen";
import TripScreen from "./screens/TripScreen";
import TripsScreen from "./screens/TripsScreen";
import { colors } from "./ui";

export type RootStack = {
  SignIn: undefined;
  Trips: undefined;
  /** Start a trip, or (`kind: "bill"`) a bill on its own. */
  NewTrip: { kind?: "bill" } | undefined;
  Trip: { id: string; title?: string };
  /** Invite to a trip, or to a shared home (`householdId`). */
  Invite: { tripId?: string; householdId?: string };
  NewHousehold: undefined;
  Household: { id: string; title?: string };
  /** Add a monthly bill, or edit one (`id`). */
  Recurring: { householdId: string; id?: string };
  NewBill: { tripId: string };
  QuickExpense: { tripId: string };
  RecordPayment: { tripId: string };
  /** `scan` opens the camera or photo library as soon as the bill is created. */
  Bill: { id: string; title?: string; scan?: "camera" | "library" };
  BillPeople: { id: string };
  AssignItem: { billId: string; itemId: string };
  EditItem: { billId: string; receiptId?: string };
  Payers: { id: string };
  Profile: undefined;
};

const Stack = createNativeStackNavigator<RootStack>();

export default function Navigation() {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
        <ActivityIndicator />
      </View>
    );
  }
  const modal = { presentation: "modal" as const };
  return (
    <NavigationContainer
      ref={navigationRef}
      documentTitle={{ formatter: (options) => (typeof options?.title === "string" && options.title ? `${options.title} · SplitBill` : "SplitBill") }}
    >
      <Stack.Navigator
        screenOptions={{
          headerTintColor: colors.primary,
          headerStyle: { backgroundColor: colors.bg },
          headerShadowVisible: false,
          headerTitleStyle: { fontWeight: "800", color: colors.text },
          contentStyle: { backgroundColor: colors.bg },
        }}
      >
        {user ? (
          <>
            <Stack.Screen name="Trips" component={TripsScreen} options={{ title: "SplitBill" }} />
            <Stack.Screen name="NewTrip" component={NewTripScreen} options={({ route }) => ({ title: route.params?.kind === "bill" ? "New bill" : "New trip" })} />
            <Stack.Screen name="NewHousehold" component={NewHouseholdScreen} options={{ title: "New shared home" }} />
            <Stack.Screen name="Household" component={HouseholdScreen} options={({ route }) => ({ title: route.params.title ?? "Home" })} />
            <Stack.Screen name="Recurring" component={RecurringScreen} options={{ title: "Monthly bill", ...modal }} />
            <Stack.Screen name="Trip" component={TripScreen} options={({ route }) => ({ title: route.params.title ?? "Trip" })} />
            <Stack.Screen name="Bill" component={BillScreen} options={({ route }) => ({ title: route.params.title ?? "Bill" })} />
            <Stack.Screen name="Invite" component={InviteScreen} options={{ title: "Invite people", ...modal }} />
            <Stack.Screen name="NewBill" component={NewBillScreen} options={{ title: "New bill", ...modal }} />
            <Stack.Screen name="QuickExpense" component={QuickExpenseScreen} options={{ title: "Quick expense", ...modal }} />
            <Stack.Screen name="RecordPayment" component={RecordPaymentScreen} options={{ title: "Record a payment", ...modal }} />
            <Stack.Screen name="BillPeople" component={BillPeopleScreen} options={{ title: "Who was there?", ...modal }} />
            <Stack.Screen name="AssignItem" component={AssignItemScreen} options={{ title: "Assign item", ...modal }} />
            <Stack.Screen name="EditItem" component={EditItemScreen} options={{ title: "Add item", ...modal }} />
            <Stack.Screen name="Payers" component={PayersScreen} options={{ title: "Who paid?", ...modal }} />
            <Stack.Screen name="Profile" component={ProfileScreen} options={{ title: "Settings", ...modal }} />
          </>
        ) : (
          <Stack.Screen name="SignIn" component={SignInScreen} options={{ headerShown: false }} />
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}
