import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parseAllowance, validateWalletGrant, sealSigningKey } from "./snapshot/wallet-grant.mjs";

// This command never writes a raw key/session or modifies Platform itself.
// Only the wallet can approve the request. Only GitHub-encrypted ciphertext
// is saved, outside both the web public directory and the Dash upload.
async function main() {
  if (Number(process.versions.node.split(".")[0]) < 22) throw new Error("Node 22+ required");
  const { values } = parseArgs({
    options: {
      "github-public-key": { type: "string" },
      "allowance-dash": { type: "string" },
      days: { type: "string" },
      check: { type: "boolean", default: false },
    },
  });
  const tools = path.resolve("generated-artifacts/dash-sites-tools");
  const load = (relative) => import(pathToFileURL(path.join(tools, relative)).href);
  const [{ networkConfig }, { connectSdk, EvoReader, EvoWriter }, connect, carrier, primitives] = await Promise.all([
    load("packages/core/dist/config.js"),
    load("packages/core/dist/evo.js"),
    load("packages/core/dist/connect.js"),
    load("packages/core/dist/vendor/app-connect/index.js"),
    load("packages/core/dist/vendor/app-connect/primitives.js"),
  ]);
  // The SDK exports only an ESM entry; require.resolve cannot resolve it.
  const sdkRoot = path.join(tools, "node_modules/@dashevo/evo-sdk");
  const sdkPackage = JSON.parse(await readFile(path.join(sdkRoot, "package.json"), "utf8"));
  const { PrivateKey } = await import(pathToFileURL(path.join(sdkRoot, sdkPackage.exports["."].import)).href);
  if (values.check) {
    for (const exported of [networkConfig, connectSdk, EvoReader, EvoWriter, connect.newWalletRequest,
      connect.awaitWalletGrant, carrier.buildAppConnectUri, carrier.appConnectRequestHash,
      primitives.decodeBase58, PrivateKey]) {
      if (typeof exported !== "function") throw new Error("Official wallet module is incompatible");
    }
    console.log("Official wallet modules loaded successfully. No connection request or key was created.");
    return;
  }
  const maxBudget = parseAllowance(values["allowance-dash"]);
  const days = Number(values.days);
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error("Choose a lifetime from 1 to 90 days");
  if (!values["github-public-key"]) throw new Error("Supply GitHub's public encryption key file");
  const repositoryKey = JSON.parse(await readFile(values["github-public-key"], "utf8"));
  if (repositoryKey.repository !== "ericools/Dash-Stats") throw new Error("Unexpected secret destination");
  // Fail before requesting wallet approval if the destination key is malformed.
  await sealSigningKey("1".repeat(51), repositoryKey);
  const config = networkConfig("mainnet");
  const sdk = await connectSdk(config);
  const reader = new EvoReader(sdk, config);
  const domain = (await reader.getDomain("dashstats2")).value;
  if (!domain?.ownerId) throw new Error("Could not prove the owner of dashstats2");
  const port = connect.connectPort(sdk);
  const clock = await port.chainClock();
  if (clock.protocolVersion < connect.APP_CONNECT_MIN_PROTOCOL) throw new Error("Network does not support App Connect");
  const directory = path.resolve("generated-artifacts/dash-wallet-connect");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const connectionFile = path.join(directory, "connection-id.txt");
  let connectionId;
  try {
    const saved = (await readFile(connectionFile, "utf8")).trim();
    if (!/^[0-9a-f]{32}$/.test(saved)) throw new Error("Invalid saved connection identifier");
    connectionId = Uint8Array.from(Buffer.from(saved, "hex"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    connectionId = new Uint8Array(randomBytes(16));
    await writeFile(connectionFile, Buffer.from(connectionId).toString("hex"), { mode: 0o600, flag: "wx" });
  }
  const pending = connect.newWalletRequest(config, { connectionId, chainNow: clock.timeMs });
  const abort = new AbortController();
  const stop = () => abort.abort();
  const timer = setTimeout(stop, 10 * 60_000);
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  let grant;
  let key;
  try {
    pending.request.label = "DashStats Publisher";
    pending.request.identityHint = primitives.decodeBase58(domain.ownerId);
    pending.request.authBindings[0].totalBudget = maxBudget;
    const maxExpiry = clock.timeMs + days * 86_400_000;
    pending.request.authBindings[0].expiresAt = maxExpiry;
    pending.uri = carrier.buildAppConnectUri(pending.request, "mainnet");
    pending.requestHash = carrier.appConnectRequestHash(pending.request);
    const details = {
      site: "https://dashstats2.dash.site/",
      repository: repositoryKey.repository,
      identityId: domain.ownerId,
      contractId: config.contractId,
      proposedAllowanceDash: values["allowance-dash"],
      proposedExpiresAt: new Date(maxExpiry).toISOString(),
      requestExpiresAt: new Date(pending.expiresAt).toISOString(),
      uri: pending.uri,
    };
    await writeFile(path.join(directory, "request.json"), JSON.stringify(details, null, 2), { mode: 0o600 });
    console.log(JSON.stringify(details, null, 2));
    console.log("Waiting for wallet approval. No private key will be displayed.");
    grant = await connect.awaitWalletGrant(port, pending, { signal: abort.signal });
    const fresh = await port.chainClock();
    validateWalletGrant(grant, { identityId: domain.ownerId, maxBudget, maxExpiry, now: fresh.timeMs });
    // This read-only signer check independently enforces the site's contract.
    const writer = await EvoWriter.on(sdk, config, { identityId: grant.identityId, privateKey: grant.privateKey });
    writer.forget();
    key = PrivateKey.fromBytes(grant.privateKey, "mainnet");
    const encrypted = await sealSigningKey(key.toWIF(), repositoryKey);
    const result = {
      repository: repositoryKey.repository,
      secretName: "DASH_SITES_KEY",
      ...encrypted,
      identityId: grant.identityId,
      keyId: grant.keyId,
      contractId: config.contractId,
      totalBudgetCredits: grant.totalBudget.toString(),
      remainingBudgetCredits: grant.remainingBudget.toString(),
      expiresAt: new Date(grant.expiresAt).toISOString(),
    };
    await writeFile(path.join(directory, "github-sealed-grant.json"), JSON.stringify(result, null, 2), { mode: 0o600, flag: "wx" });
    console.log("Wallet grant verified. GitHub-encrypted key is ready for installation; publishing is still disabled.");
  } finally {
    clearTimeout(timer);
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    pending.appEphemeralPriv.fill(0);
    grant?.privateKey.fill(0);
    key?.free();
  }
}

// Never print SDK exception messages/stacks: a dependency could include key
// material. Public validation failures can be diagnosed before a new request.
main().catch(() => {
  console.error("Wallet connection did not complete. No plaintext key was saved. Publishing remains disabled.");
  process.exitCode = 1;
});
