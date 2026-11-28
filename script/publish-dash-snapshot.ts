import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import { existsSync } from "node:fs";
import { validateSnapshot, type DashSnapshot } from "../shared/dash-snapshot";
import { assertPublishAllowed, assertPublishingResources, estimatedDash, sameOrNewerDay, validatePublishDirectory } from "./snapshot/publisher";

const publish = process.argv.includes("--publish");
if (process.argv.some((arg) => arg === "--prune" || arg === "--gc")) throw new Error("Automatic deletion is deliberately disabled");
const dir = path.resolve("dist/dash-site-snapshot");
const cli = path.resolve(process.env.DASH_SITES_CLI || "generated-artifacts/dash-sites-tools/packages/cli/bundle/dash-sites.mjs");
const node = process.env.DASH_SITES_NODE || process.execPath;
const name = "dashstats2";
if (!existsSync(cli)) throw new Error("Install the pinned Dash Sites CLI first: node script/setup-dash-sites.mjs (Node 22+)");
const candidate = await validatePublishDirectory(dir, process.env.DASH_SITES_KEY);
if (publish && process.env.DASH_SITES_PUBLISH_ENABLED !== "true") throw new Error("Publishing is disabled");

function cliEnv(signing: boolean) {
  // Don't hand database passwords, session secrets or RPC credentials to the
  // CLI. The WIF is passed only as an environment secret, never as an argument.
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (signing) env.DASH_SITES_KEY = process.env.DASH_SITES_KEY;
  return env;
}

async function runCli(args: string[], signing = false, allowMissingSnapshot = false) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(node, [cli, ...args, "--network", "mainnet"], {
      env: cliEnv(signing), stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => { child.kill("SIGTERM"); }, 10 * 60_000);
    child.stdout.on("data", (value) => { stdout += value; });
    child.stderr.on("data", (value) => { stderr += value; });
    child.on("error", () => { clearTimeout(timer); reject(new Error("Could not start Dash Sites CLI")); });
    child.on("close", (code) => {
      clearTimeout(timer);
      // Raw SDK output is intentionally not logged: the signer must not be
      // exposed by an unexpected dependency error.
      if (code !== 0 && allowMissingSnapshot && /no file at \/data\/snapshot\.json(?:\s|$)/.test(stderr)) {
        resolve({ stdout: "", stderr: "" });
      } else if (code !== 0) reject(new Error("Dash Sites command failed; no automatic paid retry will be attempted"));
      else resolve({ stdout, stderr });
    });
  });
}

await mkdir("generated-artifacts", { recursive: true });
const lockPath = "generated-artifacts/dash-snapshot-publish.lock";
let locked = false;
try {
  await writeFile(lockPath, String(process.pid), { flag: "wx" });
  locked = true;
  // Resolve the name before a write, both to verify its owner and to detect an
  // already successful run after a timeout or scheduler retry.
  const resolved = JSON.parse((await runCli(["resolve", name])).stdout);
  if (resolved.status !== "ok") throw new Error("The existing Dash site could not be resolved; refusing to overwrite it");
  const identityId = process.env.DASH_SITES_IDENTITY_ID || resolved.ownerId;
  if (publish && resolved.ownerId !== process.env.DASH_SITES_IDENTITY_ID) {
    if (process.env.DASH_SITES_IDENTITY_ID) throw new Error("Configured identity does not own dashstats2; publishing refused");
  }
  const approvedEnv = { ...process.env, DASH_SITES_IDENTITY_ID: identityId };
  if (publish) assertPublishAllowed(approvedEnv, 0, candidate.capturedAt);
  let existing: DashSnapshot | null = null;
  const previous = (await runCli(["fetch", name, "/data/snapshot.json"], false, true)).stdout;
  if (previous) {
    const fetched: unknown = JSON.parse(previous);
    validateSnapshot(fetched);
    existing = fetched;
  }
  if (publish && sameOrNewerDay(existing, candidate)) {
    console.log("A snapshot for this UTC day or a newer day is already published; skipped without spending.");
  } else {
    const args = ["publish", dir, "--name", name, "--brotli"];
    const dry = await runCli([...args, "--dry-run"]);
    const estimate = estimatedDash(dry.stderr);
    const plan = JSON.parse(dry.stdout);
    await writeFile("generated-artifacts/dash-snapshot-publish-plan.json", JSON.stringify({
      site: "https://dashstats2.dash.site/", capturedAt: candidate.capturedAt,
      estimatedMaximumUploadDash: estimate, content: plan.content, stats: plan.stats,
      note: "Conservative upload estimate, not a guaranteed hard spending limit. Key allowance is the on-chain limit. No old chunks are deleted.",
    }, null, 2));
    console.log(`Conservative full-upload estimate: ${estimate} DASH. Unchanged chunks are reused. No deletions are enabled.`);
    if (publish) {
      assertPublishAllowed(approvedEnv, estimate, candidate.capturedAt);
      // whoami is read-only. Verify real identity funds separately from the
      // wallet's permission to spend them, before uploading even one chunk.
      const account = JSON.parse((await runCli(["whoami", "--identity", identityId], true)).stdout);
      assertPublishingResources(account, identityId, estimate);
      // Resolve result format can change across SDK versions; the CLI signer
      // itself enforces that this identity owns dashstats2.
      await runCli([...args, "--identity", identityId], true);
      // A write is not blindly retried. Verify the exact snapshot bytes via the
      // proof-checking reader. A failure exits so the operator can investigate.
      const remote = (await runCli(["fetch", name, "/data/snapshot.json"])).stdout;
      const local = await readFile(path.join(dir, "data/snapshot.json"), "utf8");
      if (remote !== local) throw new Error("Publish returned but snapshot verification did not match; check before retrying");
      console.log("Verified the new snapshot at https://dashstats2.dash.site/.");
    } else {
      console.log("Dry run only. No Platform state transitions were submitted.");
    }
  }
} finally {
  if (locked) await unlink(lockPath);
}
