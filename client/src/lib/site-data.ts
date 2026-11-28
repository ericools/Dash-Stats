import { siteApi } from "./site-api";
import { snapshotResponse, validateSnapshot, type DashSnapshot } from "@shared/dash-snapshot";

export const SNAPSHOT_MODE = import.meta.env.VITE_DASH_SNAPSHOT === "true";
let cached: DashSnapshot | null = null;
let loadedAt = 0;
let inFlight: Promise<DashSnapshot> | null = null;

async function storedSnapshot(force = false): Promise<DashSnapshot> {
  if (!force && cached && Date.now() - loadedAt < 50_000) return cached;
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const res = await fetch(new URL("./data/snapshot.json", document.baseURI), {
      cache: "no-cache",
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Stored snapshot unavailable (HTTP ${res.status})`);
    const value: unknown = await res.json();
    validateSnapshot(value);
    cached = value;
    loadedAt = Date.now();
    return value;
  })();
  try {
    return await inFlight;
  } catch (error) {
    // Retain the last successfully read snapshot in this open tab. Never change
    // its capture date or pretend a failed read refreshed it.
    if (cached) return cached;
    throw error;
  } finally {
    inFlight = null;
  }
}

export async function fetchSiteData<T = any>(endpoint: string, force = false): Promise<T> {
  if (SNAPSHOT_MODE) return snapshotResponse(await storedSnapshot(force), endpoint) as T;
  const res = await fetch(siteApi(endpoint), { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
