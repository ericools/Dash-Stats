import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { readFile } from "node:fs/promises";
import { validateSnapshot, snapshotResponse, snapshotIsStale, SNAPSHOT_WINDOW_MS, type DashSnapshot } from "../../shared/dash-snapshot";
import { captureSnapshot } from "./capture";
import { assertPublishAllowed, assertPublishingResources, estimatedDash, sameOrNewerDay, validatePublishDirectory } from "./publisher";

const now = Date.UTC(2026, 10, 28, 21);
function fixture(): DashSnapshot {
  const snapshot = {
    version: 1, capturedAt: now, windowStart: now - SNAPSHOT_WINDOW_MS,
    dashboards: {}, shieldedHistory: {},
    supply: { totalSupply: 12_000_000, generatedAt: now },
    sankey: { monthlyCoreFees: 1, generatedAt: now },
    dexStats: { maya: {}, nearIntents: {} },
  } as unknown as DashSnapshot;
  for (const range of ["day", "week", "month"] as const) {
    snapshot.dashboards[range] = {
      range, coreHeight: 100, platformStatus: { tenderdashHeight: 10 },
      totals: { totalCoreFees: 1, totalPlatformFeesDash: 2 },
      coreFeeSeries: [{ t: now - 60_000, fees: 1 }],
      platformFeeSeries: [{ t: now - 60_000, fees: 2 }],
    };
    snapshot.shieldedHistory[range] = { points: [] };
  }
  return snapshot;
}

test("a first-time reader can use an old snapshot without any external data", () => {
  const snapshot = fixture();
  validateSnapshot(snapshot);
  for (const endpoint of ["/api/supply", "/api/sankey", "/api/dex-stats", "/api/shielded-pool/history?range=month"]) {
    assert.equal(typeof snapshotResponse(snapshot, endpoint), "object");
  }
  const month = snapshotResponse(snapshot, "/api/dashboard?range=month");
  assert.equal(month.snapshotCapturedAt, now);
  // Reading does not move the window forward, even a year after publishing.
  assert.equal(snapshot.windowStart, now - SNAPSHOT_WINDOW_MS);
  assert.equal(snapshotIsStale(now, now + 365 * 86400_000), true);
  assert.equal(snapshotIsStale(now, now + 24 * 3600_000), false);
  assert.throws(() => snapshotResponse(snapshot, "/api/dashboard?range=year"), /Only Day/);
  assert.throws(() => snapshotResponse(snapshot, "/api/private"), /not included/);
});

test("rejects incomplete captures and history older than the selected window", () => {
  const snapshot = fixture();
  snapshot.dashboards.month.coreFeeSeries[0].t = now - SNAPSHOT_WINDOW_MS - 1;
  assert.throws(() => validateSnapshot(snapshot), /fee history/);
  snapshot.dashboards.month.coreFeeSeries = [];
  assert.throws(() => validateSnapshot(snapshot), /dashboard/);
  const invalid = fixture();
  invalid.dashboards.day.platformStatus = null;
  assert.throws(() => validateSnapshot(invalid), /dashboard/);
});

test("collector trims old data and strips unused gas and backfill fields", async () => {
  const data = fixture();
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    const value = structuredClone(snapshotResponse(data, url.pathname + url.search));
    if (url.pathname === "/api/dashboard") {
      value.coreFeeSeries.push({ t: now - 40 * 86400_000, fees: 50 });
      value.platformGasSeries = [{ irrelevant: true }];
      value.backfillProgress = { running: true };
    }
    return Response.json(value);
  };
  const snapshot = await captureSnapshot("https://example.com", fetcher, () => now);
  validateSnapshot(snapshot);
  assert.equal(snapshot.dashboards.month.coreFeeSeries.length, 1);
  assert.equal("platformGasSeries" in snapshot.dashboards.month, false);
  assert.equal("backfillProgress" in snapshot.dashboards.month, false);
  await assert.rejects(() => captureSnapshot("http://example.com", fetcher), /HTTPS/);
});

test("collector retries an incomplete HTTP 200 dashboard before building a snapshot", async () => {
  const data = fixture();
  let dayReads = 0;
  const waits: number[] = [];
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    const value = structuredClone(snapshotResponse(data, url.pathname + url.search));
    if (url.pathname === "/api/dashboard" && url.searchParams.get("range") === "day") {
      dayReads++;
      if (dayReads === 1) value.platformStatus = null;
    }
    return Response.json(value);
  };
  const snapshot = await captureSnapshot("https://example.com", fetcher, () => now, async (ms) => { waits.push(ms); });
  validateSnapshot(snapshot);
  assert.equal(dayReads, 2);
  assert.deepEqual(waits, [5_000]);
  assert.equal(snapshot.dashboards.day.platformStatus.tenderdashHeight, 10);
});

test("collector stops after bounded read retries and names the incomplete field", async () => {
  const data = fixture();
  let dayReads = 0;
  const waits: number[] = [];
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    const value = structuredClone(snapshotResponse(data, url.pathname + url.search));
    if (url.pathname === "/api/dashboard" && url.searchParams.get("range") === "day") {
      dayReads++;
      // A nonempty response can still become empty after enforcing retention.
      value.coreFeeSeries = [{ t: now - 2 * 86400_000, fees: 1 }];
    }
    return Response.json(value);
  };
  await assert.rejects(
    captureSnapshot("https://example.com", fetcher, () => now, async (ms) => { waits.push(ms); }),
    /Missing or invalid day dashboard: coreFeeSeries/,
  );
  assert.equal(dayReads, 3);
  assert.deepEqual(waits, [5_000, 10_000]);
});

test("paid updates require explicit enablement, a key, approved estimate, and fresh data", () => {
  const env = {
    DASH_SITES_PUBLISH_ENABLED: "true",
    DASH_SITES_IDENTITY_ID: "test-public-id",
    DASH_SITES_KEY: "non-secret-test-placeholder",
    DASH_SITES_MAX_COST_DASH: "0.01",
  };
  assert.doesNotThrow(() => assertPublishAllowed(env, 0.005, now, now));
  assert.throws(() => assertPublishAllowed({}, 0.005, now, now), /disabled/);
  assert.throws(() => assertPublishAllowed({ ...env, DASH_SITES_KEY: "" }, 0.005, now, now), /key/);
  assert.throws(() => assertPublishAllowed(env, 0.02, now, now), /exceeds/);
  assert.throws(() => assertPublishAllowed(env, 0.005, now - 3 * 3600_000, now), /fresh/);
  assert.equal(estimatedDash("estimated cost if nothing is stored yet: 0.0023 DASH"), 0.0023);
  assert.throws(() => estimatedDash("no cost estimate available"), /refused/);
  assert.equal(sameOrNewerDay(fixture(), fixture()), true);
  assert.equal(sameOrNewerDay(null, fixture()), false);
});

test("real identity funds and restricted allowance are checked before any upload", () => {
  const account = { identityId: "owner", bound: true, balance: "0.10000 DASH", remainingBudget: "3.00000 DASH", expiresAt: new Date(now + 86_400_000).toISOString() };
  assert.doesNotThrow(() => assertPublishingResources(account, "owner", 0.0724, now));
  assert.throws(() => assertPublishingResources({ ...account, balance: "0.00526 DASH" }, "owner", 0.0724, now), /top-up/);
  assert.throws(() => assertPublishingResources({ ...account, remainingBudget: "0.00100 DASH" }, "owner", 0.0724, now), /allowance/);
  assert.throws(() => assertPublishingResources({ ...account, bound: false }, "owner", 0.0724, now), /restricted/);
  assert.throws(() => assertPublishingResources({ ...account, identityId: "wrong" }, "owner", 0.0724, now), /identity/);
  assert.throws(() => assertPublishingResources({ ...account, expiresAt: new Date(now).toISOString() }, "owner", 0.0724, now), /expired/);
  assert.throws(() => assertPublishingResources({ ...account, balance: "unknown" }, "owner", 0.0724, now), /verify/);
});

test("upload allowlist rejects accidental secrets, images and symlinks", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "dash-snapshot-test-"));
  try {
    await mkdir(path.join(dir, "data"));
    await writeFile(path.join(dir, "data/snapshot.json"), JSON.stringify(fixture()));
    await writeFile(path.join(dir, "index.html"), "<html></html>");
    assert.equal((await validatePublishDirectory(dir)).capturedAt, now);
    await writeFile(path.join(dir, ".env"), "must-not-upload");
    await assert.rejects(() => validatePublishDirectory(dir), /Hidden/);
    await rm(path.join(dir, ".env"));
    await writeFile(path.join(dir, "index.html"), "non-secret-test-placeholder");
    await assert.rejects(() => validatePublishDirectory(dir, "non-secret-test-placeholder"), /Signing material/);
    await writeFile(path.join(dir, "index.html"), "<html></html>");
    await symlink(path.join(dir, "index.html"), path.join(dir, "alias.html"));
    await assert.rejects(() => validatePublishDirectory(dir), /Symbolic/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("snapshot browser data path is same-origin and does not silently call Replit", async () => {
  const code = await readFile("client/src/lib/site-data.ts", "utf8");
  assert.match(code, /if \(SNAPSHOT_MODE\) return snapshotResponse/);
  assert.match(code, /new URL\("\.\/data\/snapshot\.json", document\.baseURI\)/);
});
