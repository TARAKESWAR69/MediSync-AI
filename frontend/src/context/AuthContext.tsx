import React, { createContext, useContext, useEffect, useState } from "react";
import { ApiError, apiGet, apiPost, getStoredToken, setStoredToken } from "../lib/api";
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

const USER_CACHE_KEY = "medisync_ai_cached_user";

function getCachedUser(): UserProfile | null {
  try {
    const raw = localStorage.getItem(USER_CACHE_KEY);
    return raw ? (JSON.parse(raw) as UserProfile) : null;
  } catch {
    localStorage.removeItem(USER_CACHE_KEY);
    return null;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(() => getStoredToken() ? getCachedUser() : null);
  const [loading, setLoading] = useState(() => !getStoredToken() || !getCachedUser());
  const [error, setError] = useState<string | null>(null);

  const bootstrapSession = async () => {
    if (!user) setLoading(true);
    setError(null);
    const token = getStoredToken();
    if (token) {
      try {
        const res = await apiGet<UserProfile>("/api/auth/me");
        setUser(res.data);
        localStorage.setItem(USER_CACHE_KEY, JSON.stringify(res.data));
        setLoading(false);
        return;
      } catch (err) {
        if (err instanceof ApiError && err.status !== 401 && err.status !== 403) {
          setLoading(false);
          return;
        }
        setStoredToken(null);
        localStorage.removeItem(USER_CACHE_KEY);
        setUser(null);
      }
    }
    try {
      const lastUser = localStorage.getItem("medisync_ai_role_user") || "admin_ananya";
      const res = await apiPost<{ access_token: string; user: UserProfile }>("/api/auth/demo-login", {
        username: lastUser,
      });
      setStoredToken(res.access_token);
      setUser(res.user);
      localStorage.setItem(USER_CACHE_KEY, JSON.stringify(res.user));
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
    localStorage.setItem(USER_CACHE_KEY, JSON.stringify(res.user));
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

