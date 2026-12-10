import { afterEach, expect, it, vi } from "vitest";
import { apiGet, getCachedApiData, isApiCacheFresh, setStoredToken } from "../lib/api";

afterEach(() => {
  setStoredToken(null);
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("discards a late response from the previous account", async () => {
  let finishFirst!: (response: Response) => void;
  const fetchMock = vi.fn()
    .mockImplementationOnce(() => new Promise<Response>((resolve) => { finishFirst = resolve; }))
    .mockResolvedValueOnce(Response.json({ facility: "current" }));
  vi.stubGlobal("fetch", fetchMock);
  setStoredToken("first");
  const previous = apiGet("/inventory");
  setStoredToken("second");
  await apiGet("/inventory");
  finishFirst(Response.json({ facility: "previous" }));
  await expect(previous).rejects.toMatchObject({ status: 401 });
  expect(getCachedApiData("/inventory")).toEqual({ facility: "current" });
});

it("preserves the age of a saved snapshot when offline", async () => {
  const cachedAt = "2020-01-01T00:00:00.000Z";
  localStorage.setItem("medisync_ai_cache_v1:/stock", JSON.stringify({ data: 42, cachedAt }));
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
  await expect(apiGet("/stock")).resolves.toEqual({ data: 42, fromCache: true, cachedAt });
  expect(isApiCacheFresh("/stock")).toBe(false);
});
