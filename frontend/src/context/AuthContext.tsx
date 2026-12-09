import React, { createContext, useContext, useEffect, useState } from "react";
import { apiGet, apiPost, getStoredToken, setStoredToken } from "../lib/api";
import type { UserProfile } from "../types/api";

export const DEMO_ROLE_ACCOUNTS = [
  { username: "admin_ananya", label: "Network Administrator (Dr. Ananya Sharma)" },
  { username: "hosp_vikram", label: "Hospital Administrator (Vikram Rao)" },
  { username: "pharm_meera", label: "Pharmacist (Meera Nair)" },
  { username: "scm_arjun", label: "Supply Chain Manager (Arjun Deshmukh)" },
];

interface AuthContextValue {
  user: UserProfile | null;
  loading: boolean;
  error: string | null;
  switchRole: (username: string) => Promise<void>;
  retrySession: () => void;
  hasPermission: (perm: string) => boolean;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: true,
  error: null,
  switchRole: async () => {},
  retrySession: () => {},
  hasPermission: () => false,
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const bootstrapSession = async () => {
    setLoading(true);
    setError(null);
    const token = getStoredToken();
    if (token) {
      try {
        const res = await apiGet<UserProfile>("/api/auth/me");
        setUser(res.data);
        setLoading(false);
        return;
      } catch {
        setStoredToken(null);
      }
    }
    try {
      const lastUser = localStorage.getItem("medisync_ai_role_user") || "admin_ananya";
      const res = await apiPost<{ access_token: string; user: UserProfile }>("/api/auth/demo-login", {
        username: lastUser,
      });
      setStoredToken(res.access_token);
      setUser(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not connect to MediSync AI backend.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    bootstrapSession();
  }, []);

  const switchRole = async (username: string) => {
    const res = await apiPost<{ access_token: string; user: UserProfile }>("/api/auth/demo-login", {
      username,
    });
    localStorage.setItem("medisync_ai_role_user", username);
    setStoredToken(res.access_token);
    setUser(res.user);
  };

  const hasPermission = (perm: string) => Boolean(user?.permissions.includes(perm));

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        error,
        switchRole,
        retrySession: () => {
          void bootstrapSession();
        },
        hasPermission,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
