export const SNAPSHOT_RANGES = ["day", "week", "month"] as const;
export type SnapshotRange = typeof SNAPSHOT_RANGES[number];
export const SNAPSHOT_WINDOW_MS = 30 * 86400_000;
export const SNAPSHOT_STALE_MS = 36 * 3600_000;

export interface DashSnapshot {
  version: 1;
  capturedAt: number;
  windowStart: number;
  dashboards: Record<SnapshotRange, Record<string, any>>;
  shieldedHistory: Record<SnapshotRange, Record<string, any>>;
  supply: Record<string, any>;
  sankey: Record<string, any>;
  dexStats: Record<string, any>;
}

function record(value: unknown): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

// Shared by the collector, publisher and browser. Never silently accept an
// HTML error page, an empty capture, or history outside the retained window.
export function validateSnapshot(value: unknown): asserts value is DashSnapshot {
  if (!record(value) || value.version !== 1 || !finite(value.capturedAt) || !finite(value.windowStart) ||
      value.capturedAt <= 0 || value.windowStart !== value.capturedAt - SNAPSHOT_WINDOW_MS) {
    throw new Error("Invalid snapshot metadata");
  }
  if (!record(value.dashboards) || !record(value.shieldedHistory)) throw new Error("Snapshot ranges missing");
  for (const range of SNAPSHOT_RANGES) {
    const data = value.dashboards[range];
    const history = value.shieldedHistory[range];
    if (!record(data)) throw new Error(`Missing or invalid ${range} dashboard: response`);
    const checks: Array<[boolean, string]> = [
      [data.range === range, "range"],
      [record(data.totals) && finite(data.totals.totalCoreFees), "totalCoreFees"],
      [record(data.totals) && finite(data.totals.totalPlatformFeesDash), "totalPlatformFeesDash"],
      [finite(data.coreHeight) && data.coreHeight > 0, "coreHeight"],
      [record(data.platformStatus) && finite(data.platformStatus.tenderdashHeight) &&
        data.platformStatus.tenderdashHeight > 0, "platformStatus.tenderdashHeight"],
      [Array.isArray(data.coreFeeSeries) && data.coreFeeSeries.length > 0, "coreFeeSeries"],
      [Array.isArray(data.platformFeeSeries) && data.platformFeeSeries.length > 0, "platformFeeSeries"],
    ];
    const invalidFields = checks.filter(([valid]) => !valid).map(([, field]) => field);
    if (invalidFields.length) throw new Error(`Missing or invalid ${range} dashboard: ${invalidFields.join(", ")}`);
    const seconds = range === "day" ? 86400 : range === "week" ? 7 * 86400 : 30 * 86400;
    const since = value.capturedAt - seconds * 1000;
    // Aggregated bucket timestamps can precede the selected boundary by one
    // bucket. The collector removes them rather than retaining older history.
    for (const series of [data.coreFeeSeries, data.platformFeeSeries]) {
      for (const point of series) {
        if (!record(point) || !finite(point.t) || point.t < since || point.t > value.capturedAt ||
            !finite(point.fees) || point.fees < 0) throw new Error(`Invalid ${range} fee history`);
      }
    }
    if (!record(history) || !Array.isArray(history.points) ||
        history.points.some((p: any) => !record(p) || !finite(p.t) || p.t < since || p.t > value.capturedAt ||
          !finite(p.balanceDash) || p.balanceDash < 0)) throw new Error(`Invalid ${range} shielded history`);
  }
  for (const field of ["supply", "sankey", "dexStats"]) {
    if (!record(value[field])) throw new Error(`Missing snapshot ${field}`);
  }
  if (!finite(value.supply.totalSupply) || value.supply.totalSupply <= 0 ||
      !finite(value.supply.generatedAt) || !finite(value.sankey.generatedAt) ||
      !finite(value.sankey.monthlyCoreFees) || !record(value.dexStats.maya) || !record(value.dexStats.nearIntents)) {
    throw new Error("Invalid snapshot summary data");
  }
}

export function snapshotResponse(snapshot: DashSnapshot, requestPath: string): Record<string, any> {
  const url = new URL(requestPath, "https://snapshot.invalid");
  const range = (url.searchParams.get("range") || "month") as SnapshotRange;
  if (!SNAPSHOT_RANGES.includes(range)) throw new Error("Only Day, Week and Month are retained in this snapshot");
  switch (url.pathname) {
    case "/api/dashboard": return { ...snapshot.dashboards[range], snapshotCapturedAt: snapshot.capturedAt };
    case "/api/shielded-pool/history": return snapshot.shieldedHistory[range];
    case "/api/supply": return snapshot.supply;
    case "/api/sankey": return snapshot.sankey;
    case "/api/dex-stats": return snapshot.dexStats;
    default: throw new Error("Endpoint not included in the stored snapshot");
  }
}

export function snapshotIsStale(capturedAt: number, now = Date.now()): boolean {
  return now - capturedAt > SNAPSHOT_STALE_MS;
}
