import { storageGet, storageKeys, storageRemove, storageSet } from "./storage";

const API_BASE = import.meta.env.VITE_API_BASE_URL || "";
const TOKEN_KEY = "medisync_ai_token";
const CACHE_PREFIX = "medisync_ai_cache_v1:";
const API_REQUEST_TIMEOUT_MS = 20_000;

interface MemoryCacheEntry {
  data: unknown;
  fetchedAt: number;
}

const memoryCache = new Map<string, MemoryCacheEntry>();
const inflightGets = new Map<string, Promise<FetchResult<unknown>>>();

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function getStoredToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return memoryToken;
  }
}

let memoryToken: string | null = null;

export function setStoredToken(token: string | null): void {
  const existingToken = getStoredToken();
  if (existingToken !== token) {
    memoryCache.clear();
    inflightGets.clear();
    for (const key of storageKeys()) {
      if (key.startsWith(CACHE_PREFIX)) storageRemove(key);
    }
  }
  memoryToken = token;
  if (token) {
    storageSet(TOKEN_KEY, token);
  } else {
    storageRemove(TOKEN_KEY);
  }
}

function readCache(path: string): MemoryCacheEntry | undefined {
  let entry = memoryCache.get(path);
  if (!entry) {
    try {
      const raw = storageGet(`${CACHE_PREFIX}${path}`);
      if (raw) {
        const cached = JSON.parse(raw) as CachedEnvelope<unknown>;
        const fetchedAt = Date.parse(cached.cachedAt);
        if (!("data" in cached) || !Number.isFinite(fetchedAt)) throw new Error("Invalid cache timestamp");
        entry = { data: cached.data, fetchedAt };
        memoryCache.set(path, entry);
      }
    } catch {
      storageRemove(`${CACHE_PREFIX}${path}`);
    }
  }
  return entry;
}

export function getCachedApiData<T>(path: string, maxAgeMs = Infinity): T | undefined {
  const entry = readCache(path);
  if (!entry) return undefined;
  if (maxAgeMs !== Infinity && Date.now() - entry.fetchedAt > maxAgeMs) {
    return undefined;
  }
  return entry.data as T;
}

export function isApiCacheFresh(path: string, maxAgeMs = 30_000): boolean {
  const entry = memoryCache.get(path);
  if (!entry) return false;
  return Date.now() - entry.fetchedAt <= maxAgeMs;
}

export function invalidateApiCache(prefix?: string): void {
  if (!prefix) {
    memoryCache.clear();
    inflightGets.clear();
    return;
  }
  for (const key of Array.from(memoryCache.keys())) {
    if (key.startsWith(prefix)) {
      memoryCache.delete(key);
    }
  }
  for (const key of Array.from(inflightGets.keys())) {
    if (key.startsWith(prefix)) {
      inflightGets.delete(key);
    }
  }
}

export function prefetchApiGet<T>(path: string): Promise<void> {
  if (isApiCacheFresh(path) || inflightGets.has(path)) {
    return Promise.resolve();
  }
  return apiGet<T>(path)
    .then(() => undefined)
    .catch(() => undefined);
}

interface CachedEnvelope<T> {
  cachedAt: string;
  data: T;
}

export interface FetchResult<T> {
  data: T;
  fromCache: boolean;
  cachedAt?: string;
}

export async function apiGet<T>(path: string): Promise<FetchResult<T>> {
  const existing = inflightGets.get(path);
  if (existing) {
    return existing as Promise<FetchResult<T>>;
  }

  const token = getStoredToken();
  function checkSession() {
    if (token !== getStoredToken()) throw new ApiError(401, "The active session changed.");
  }
  const requestPromise = (async (): Promise<FetchResult<T>> => {
    const url = `${API_BASE}${path}`;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), API_REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      if (!res.ok) {
        let detail = `Request failed (${res.status})`;
        try {
          const body = await res.json();
          detail = body.detail || detail;
        } catch {
          // ignore parse error
        }
        throw new ApiError(res.status, detail);
      }
      const data = (await res.json()) as T;
      checkSession();
      memoryCache.set(path, { data, fetchedAt: Date.now() });
      try {
        const env: CachedEnvelope<T> = { cachedAt: new Date().toISOString(), data };
        storageSet(`${CACHE_PREFIX}${path}`, JSON.stringify(env));
      } catch {
        // Ignore quota errors on cache write
      }
      window.dispatchEvent(new CustomEvent("medisync-connectivity", { detail: { stale: false } }));
      return { data, fromCache: false };
    } catch (err) {
      checkSession();
      if (err instanceof ApiError) {
        throw err;
      }
      // Network unreachable: serve read-only cached snapshot if available and mark stale clearly
      const cached = readCache(path);
      if (cached) {
        const cachedAt = new Date(cached.fetchedAt).toISOString();
        window.dispatchEvent(
          new CustomEvent("medisync-connectivity", {
            detail: { stale: true, cachedAt },
          })
        );
        return { data: cached.data as T, fromCache: true, cachedAt };
      }
      window.dispatchEvent(new CustomEvent("medisync-connectivity", { detail: { stale: true } }));
      throw new ApiError(0, "Network unreachable and no cached snapshot is available for this view.");
    } finally {
      window.clearTimeout(timeout);
    }
  })().finally(() => {
    if (inflightGets.get(path) === requestPromise) inflightGets.delete(path);
  });

  inflightGets.set(path, requestPromise as Promise<FetchResult<unknown>>);
  return requestPromise;
}

export async function apiPost<T>(path: string, body?: unknown, method: "POST" | "PUT" = "POST"): Promise<T> {
  if (!navigator.onLine) {
    throw new ApiError(0, "Offline mode: write operations are disabled until connectivity returns.");
  }
  const token = getStoredToken();
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), API_REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    if (controller.signal.aborted) {
      throw new ApiError(0, "The server took too long to respond. Check your connection and retry.");
    }
    throw err;
  } finally {
    window.clearTimeout(timeout);
  }

  if (!res.ok) {
    let detail = `Operation failed (${res.status})`;
    try {
      const errBody = await res.json();
      detail = errBody.detail || detail;
    } catch {
      // ignore
    }
    throw new ApiError(res.status, detail);
  }
  return (await res.json()) as T;
}

