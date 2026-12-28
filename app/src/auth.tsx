import React, { createContext, useContext, useEffect, useState } from "react";
import { Platform } from "react-native";
import * as SecureStoreNative from "expo-secure-store";
import { api, setAuthToken, type User } from "./api";

const KEY = "vacationsplit.token";

// SecureStore is native-only; fall back to localStorage for the web build.
const SecureStore =
  Platform.OS === "web"
    ? {
        getItemAsync: async (k: string) => globalThis.localStorage?.getItem(k) ?? null,
        setItemAsync: async (k: string, v: string) => globalThis.localStorage?.setItem(k, v),
        deleteItemAsync: async (k: string) => globalThis.localStorage?.removeItem(k),
      }
    : SecureStoreNative;

interface AuthState {
  user: User | null;
  loading: boolean;
  signIn: (token: string, user: User) => Promise<void>;
  signOut: () => Promise<void>;
  updateUser: (u: User) => void;
}

const AuthContext = createContext<AuthState>(null!);
export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const token = await SecureStore.getItemAsync(KEY);
        if (token) {
          setAuthToken(token);
          setUser(await api.me());
        }
      } catch {
        setAuthToken(null);
        await SecureStore.deleteItemAsync(KEY).catch(() => {});
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const signIn = async (token: string, u: User) => {
    setAuthToken(token);
    await SecureStore.setItemAsync(KEY, token);
    setUser(u);
  };
  const signOut = async () => {
    setAuthToken(null);
    await SecureStore.deleteItemAsync(KEY);
    setUser(null);
  };

  return <AuthContext.Provider value={{ user, loading, signIn, signOut, updateUser: setUser }}>{children}</AuthContext.Provider>;
}
