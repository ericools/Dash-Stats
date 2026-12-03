import { SNAPSHOT_RANGES, SNAPSHOT_WINDOW_MS, validateSnapshot, type DashSnapshot } from "../../shared/dash-snapshot";

const MAX_RESPONSE_BYTES = 2_000_000;
async function fetchJson(origin: string, endpoint: string, fetcher: typeof fetch) {
  // Retry reads only. A failed collection never replaces a published snapshot.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetcher(`${origin}${endpoint}`, { signal: AbortSignal.timeout(30_000), headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (!res.headers.get("content-type")?.includes("application/json")) throw new Error("Expected JSON");
      const text = await res.text();
      if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) throw new Error("Response exceeds size limit");
      return JSON.parse(text);
    } catch {
      if (attempt === 2) throw new Error(`Snapshot collection failed for ${endpoint}; nothing will be published`);
      await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 1000));
    }
  }
}

export async function captureSnapshot(
  originValue: string,
  fetcher: typeof fetch = fetch,
  now = Date.now,
  wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
): Promise<DashSnapshot> {
  const url = new URL(originValue);
  if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new Error("Snapshot source must be a public HTTPS origin");
  }
  const origin = url.origin;
  // HTTP 200 can still contain an incomplete dashboard while upstream nodes
  // recover. Retry the complete read/validation phase, never a paid upload.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await collectSnapshot(origin, fetcher, now);
    } catch (error) {
      if (attempt === 2) throw error;
      console.warn(`Snapshot collection attempt ${attempt + 1} was incomplete; retrying reads only.`);
      await wait((attempt + 1) * 5_000);
    }
  }
  throw new Error("Snapshot collection exhausted; nothing will be published");
}

async function collectSnapshot(origin: string, fetcher: typeof fetch, now: () => number): Promise<DashSnapshot> {
  const dashboards = {} as DashSnapshot["dashboards"];
  const shieldedHistory = {} as DashSnapshot["shieldedHistory"];
  // Fetch all ranges before fixing the capture boundary, so the latest epoch's
  // 'now' timestamp is never after the snapshot's timestamp.
  const [ranges, supply, sankey, dexStats] = await Promise.all([
    Promise.all(SNAPSHOT_RANGES.map(async (range) => ({
      range,
      dashboard: await fetchJson(origin, `/api/dashboard?range=${range}`, fetcher),
      history: await fetchJson(origin, `/api/shielded-pool/history?range=${range}`, fetcher),
    }))),
    fetchJson(origin, "/api/supply", fetcher),
    fetchJson(origin, "/api/sankey", fetcher),
    fetchJson(origin, "/api/dex-stats", fetcher),
  ]);
  const capturedAt = now();
  for (const { range, dashboard, history } of ranges) {
    const days = range === "day" ? 1 : range === "week" ? 7 : 30;
    const since = capturedAt - days * 86400_000;
    const trim = (points: any[]) => Array.isArray(points)
      ? points.filter((p) => typeof p?.t === "number" && p.t >= since && p.t <= capturedAt)
      : points;
    // Exclude gas history and server/backfill internals: the UI never uses them.
    const { platformGasSeries: _gas, backfillProgress: _backfill, coreBlocksCached: _count, ...compact } = dashboard;
    dashboards[range] = {
      ...compact,
      coreFeeSeries: trim(dashboard.coreFeeSeries),
      platformFeeSeries: trim(dashboard.platformFeeSeries),
    };
    shieldedHistory[range] = { ...history, points: trim(history.points) };
  }
  const snapshot: DashSnapshot = { version: 1, capturedAt, windowStart: capturedAt - SNAPSHOT_WINDOW_MS, dashboards, shieldedHistory, supply, sankey, dexStats };
  validateSnapshot(snapshot);
  return snapshot;
}
