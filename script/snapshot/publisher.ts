import { readdir, readFile, lstat } from "node:fs/promises";
import path from "node:path";
import { validateSnapshot, type DashSnapshot } from "../../shared/dash-snapshot";

export function estimatedDash(stderr: string): number {
  const match = stderr.match(/estimated cost if nothing is stored yet:\s*(\d+(?:\.\d+)?)\s*DASH\b/i);
  if (!match || !Number.isFinite(Number(match[1]))) throw new Error("CLI returned no usable fee estimate; paid publishing refused");
  return Number(match[1]);
}

export function assertPublishAllowed(env: NodeJS.ProcessEnv, estimate: number, capturedAt: number, now = Date.now()) {
  if (env.DASH_SITES_PUBLISH_ENABLED !== "true") throw new Error("Publishing is disabled; approve costs before enabling it");
  if (!env.DASH_SITES_IDENTITY_ID || !env.DASH_SITES_KEY) throw new Error("The identity ID and secure publishing key are required");
  const maxCost = Number(env.DASH_SITES_MAX_COST_DASH);
  if (!Number.isFinite(maxCost) || maxCost <= 0) throw new Error("Set an approved positive DASH_SITES_MAX_COST_DASH");
  if (estimate > maxCost) throw new Error("The conservative fee estimate exceeds the approved per-run limit");
  if (capturedAt > now + 60_000 || now - capturedAt > 2 * 3600_000) throw new Error("Snapshot is not fresh enough to publish");
}

export function sameOrNewerDay(existing: DashSnapshot | null, candidate: DashSnapshot) {
  if (!existing) return false;
  return Math.floor(existing.capturedAt / 86400_000) >= Math.floor(candidate.capturedAt / 86400_000);
}

export function assertPublishingResources(account: Record<string, unknown>, identityId: string, estimate: number, now = Date.now()) {
  const amount = (value: unknown) => {
    if (typeof value !== "string" || !/^\d+\.\d{5} DASH$/.test(value)) throw new Error("Could not verify publishing funds; paid update refused");
    return Number(value.slice(0, -5));
  };
  if (account.identityId !== identityId || account.bound !== true) throw new Error("Expected a restricted publishing key for this identity");
  const expiresAt = typeof account.expiresAt === "string" ? Date.parse(account.expiresAt) : NaN;
  if (!Number.isFinite(expiresAt) || expiresAt <= now + 5 * 60_000) throw new Error("Publishing grant has expired or is about to expire");
  const balance = amount(account.balance);
  const allowance = amount(account.remainingBudget);
  // The official formatter truncates to five decimals. Require a small
  // additional margin, rather than treating a truncated quote as exact.
  const required = estimate + 0.00001;
  if (balance < required) throw new Error(`Identity needs a Platform credit top-up: balance ${balance.toFixed(5)} DASH, conservative upload estimate ${estimate.toFixed(5)} DASH. The key allowance does not fund the identity. No paid write was started.`);
  if (allowance < required) throw new Error("Remaining key allowance is below the conservative upload estimate; no paid write was started");
}

export async function validatePublishDirectory(dir: string, secret?: string) {
  const data: unknown = JSON.parse(await readFile(path.join(dir, "data/snapshot.json"), "utf8"));
  validateSnapshot(data);
  const files: string[] = [];
  async function visit(current: string) {
    for (const name of await readdir(current)) {
      const file = path.join(current, name);
      const info = await lstat(file);
      if (info.isSymbolicLink()) throw new Error("Symbolic links are not allowed in the publish directory");
      if (name.startsWith(".")) throw new Error("Hidden files are not allowed in the publish directory");
      if (info.isDirectory()) await visit(file);
      else {
        const relative = path.relative(dir, file).replaceAll("\\", "/");
        if (!(relative === "index.html" || relative === "data/snapshot.json" || /^assets\/[^/]+\.(js|css)$/.test(relative))) {
          throw new Error("Unexpected file in publish directory; refusing to upload");
        }
        const bytes = await readFile(file);
        if (secret && bytes.includes(Buffer.from(secret))) throw new Error("Signing material found in site files; refusing to upload");
        if (info.size > 3_000_000) throw new Error("Unexpectedly large site file");
        files.push(relative);
      }
    }
  }
  await visit(dir);
  if (!files.includes("index.html")) throw new Error("Publish directory is missing index.html");
  return data;
}
