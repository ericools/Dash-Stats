// Run in a Node 22+ build environment. This installs the official publisher
// outside the upload directory, pinned to reviewed upstream source.
import { spawnSync } from "node:child_process";
import { mkdirSync, existsSync } from "node:fs";
import path from "node:path";

const revision = "e69aa9cd41d299c13bde7c193fe013ab8b83df1f";
const destination = path.resolve("generated-artifacts/dash-sites-tools");
if (Number(process.versions.node.split(".")[0]) < 22) throw new Error("The official Dash Sites tool needs Node 22+. Use a Node 22+ scheduled build; the existing web app can remain on Node 20.");
mkdirSync(destination, { recursive: true });
const env = {};
for (const key of ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS"]) {
  if (process.env[key]) env[key] = process.env[key];
}
function run(command, args, cwd = destination) {
  const result = spawnSync(command, args, { cwd, env, stdio: "inherit" });
  if (result.status !== 0) throw new Error("Official publisher setup failed");
}
if (!existsSync(path.join(destination, ".git"))) run("git", ["init"]);
run("git", ["fetch", "--depth", "1", "https://github.com/PastaPastaPasta/dash-sites.git", revision]);
run("git", ["checkout", "--detach", "FETCH_HEAD"]);
run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]);
run("npx", ["--no-install", "tsc", "-b", "packages/core", "packages/gateway", "packages/cli"]);
run("npm", ["run", "bundle", "-w", "@dash-sites/cli"]);
console.log(`Official publisher ready at ${destination}/packages/cli/bundle/dash-sites.mjs`);
