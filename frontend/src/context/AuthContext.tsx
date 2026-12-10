import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { ApiError, apiGet, apiPost, getStoredToken, setStoredToken } from "../lib/api";
import type { UserProfile } from "../types/api";
import { storageGet, storageRemove, storageSet } from "../lib/storage";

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
    const raw = storageGet(USER_CACHE_KEY);
    return raw ? (JSON.parse(raw) as UserProfile) : null;
  } catch {
    storageRemove(USER_CACHE_KEY);
    return null;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(() => getStoredToken() ? getCachedUser() : null);
  const [loading, setLoading] = useState(() => !getStoredToken() || !getCachedUser());
  const [error, setError] = useState<string | null>(null);
  const bootstrapRequestRef = useRef<Promise<void> | null>(null);

  const bootstrapSession = () => {
    if (bootstrapRequestRef.current) return bootstrapRequestRef.current;
    const request = (async () => {
      if (!user) setLoading(true);
      setError(null);
      const token = getStoredToken();
      if (token) {
        try {
          const res = await apiGet<UserProfile>("/api/auth/me");
          setUser(res.data);
          storageSet(USER_CACHE_KEY, JSON.stringify(res.data));
          setLoading(false);
          return;
        } catch (err) {
          if (getStoredToken() !== token) return;
          if (err instanceof ApiError && err.status !== 401 && err.status !== 403) {
            setLoading(false);
            return;
          }
          setStoredToken(null);
          storageRemove(USER_CACHE_KEY);
          setUser(null);
        }
      }
      try {
        const lastUser = storageGet("medisync_ai_role_user") || "admin_ananya";
        const res = await apiPost<{ access_token: string; user: UserProfile }>("/api/auth/demo-login", {
          username: lastUser,
        });
        setStoredToken(res.access_token);
        setUser(res.user);
        storageSet(USER_CACHE_KEY, JSON.stringify(res.user));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not connect to MediSync AI backend.");
      } finally {
        setLoading(false);
      }
    })();
    bootstrapRequestRef.current = request;
    const clearRequest = () => {
      if (bootstrapRequestRef.current === request) bootstrapRequestRef.current = null;
    };
    void request.then(clearRequest, clearRequest);
    return request;
  };

  useEffect(() => {
    bootstrapSession();
  }, []);

  const switchRole = async (username: string) => {
    const res = await apiPost<{ access_token: string; user: UserProfile }>("/api/auth/demo-login", {
      username,
    });
    storageSet("medisync_ai_role_user", username);
    setStoredToken(res.access_token);
    setUser(res.user);
    storageSet(USER_CACHE_KEY, JSON.stringify(res.user));
  };

  // Cached profiles can outlive API schema changes and omit permissions.
  // Treat those stale profiles as having no elevated permissions instead of
  // throwing during render and leaving the application blank.
  const hasPermission = (perm: string) => Boolean(user?.permissions?.includes(perm));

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

