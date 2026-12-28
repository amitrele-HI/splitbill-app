import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AuthProvider } from "./src/auth";
import Navigation from "./src/navigation";
import { AssistantProvider } from "./src/assistant/Assistant";

export default function App() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <AssistantProvider>
          <Navigation />
        </AssistantProvider>
        <StatusBar style="dark" />
      </AuthProvider>
    </SafeAreaProvider>
  );
}
