import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { SNAPSHOT_WINDOW_MS } from "../../shared/dash-snapshot";

test("publisher command estimates without signing, verifies writes, and skips a repeated day", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "dash-publisher-command-"));
  const capturedAt = Date.now();
  const snapshot: any = {
    version: 1, capturedAt, windowStart: capturedAt - SNAPSHOT_WINDOW_MS,
    dashboards: {}, shieldedHistory: {},
    supply: { totalSupply: 100, generatedAt: capturedAt },
    sankey: { monthlyCoreFees: 1, generatedAt: capturedAt },
    dexStats: { maya: {}, nearIntents: {} },
  };
  for (const range of ["day", "week", "month"]) {
    snapshot.dashboards[range] = {
      range, coreHeight: 10, platformStatus: { tenderdashHeight: 10 },
      totals: { totalCoreFees: 1, totalPlatformFeesDash: 1 },
      coreFeeSeries: [{ t: capturedAt - 1000, fees: 1 }],
      platformFeeSeries: [{ t: capturedAt - 1000, fees: 1 }],
    };
    snapshot.shieldedHistory[range] = { points: [] };
  }
  try {
    await mkdir(path.join(cwd, "dist/dash-site-snapshot/data"), { recursive: true });
    await writeFile(path.join(cwd, "dist/dash-site-snapshot/index.html"), "<html></html>");
    await writeFile(path.join(cwd, "dist/dash-site-snapshot/data/snapshot.json"), JSON.stringify(snapshot));
    const fake = path.join(cwd, "fake-cli.mjs");
    await writeFile(fake, `
      import fs from "node:fs";
      const args = process.argv.slice(2);
      fs.appendFileSync("commands.jsonl",JSON.stringify({args,signed:Boolean(process.env.DASH_SITES_KEY)})+"\\n");
      if(args[0]==="resolve") console.log(JSON.stringify({status:"ok",ownerId:"test-public-id"}));
      else if(args[0]==="fetch") {
        if(!fs.existsSync("published.json")) { console.error("dash-sites: no file at /data/snapshot.json"); process.exit(1); }
        process.stdout.write(fs.readFileSync("published.json"));
      } else if(args[0]==="whoami") {
        console.log(JSON.stringify({identityId:"test-public-id",bound:true,balance:fs.existsSync("low-funds")?"0.00001 DASH":"1.00000 DASH",remainingBudget:"3.00000 DASH",expiresAt:new Date(Date.now()+86400000).toISOString()}));
      } else if(args.includes("--dry-run")) {
        console.error("estimated cost if nothing is stored yet: 0.005 DASH");
        console.log(JSON.stringify({content:"test-content",stats:{files:2}}));
      } else {
        if(!process.env.DASH_SITES_KEY) process.exit(2);
        fs.copyFileSync("dist/dash-site-snapshot/data/snapshot.json","published.json");
        console.log(JSON.stringify({revision:2}));
      }
    `);
    const root = process.cwd();
    const env = {
      PATH: process.env.PATH,
      DASH_SITES_CLI: fake,
      DASH_SITES_KEY: "non-secret-test-placeholder",
      DASH_SITES_PUBLISH_ENABLED: "true",
      DASH_SITES_MAX_COST_DASH: "0.01",
    };
    const run = (mode: string) => spawnSync(process.execPath, [
      "--import", path.join(root, "node_modules/tsx/dist/loader.mjs"),
      path.join(root, "script/publish-dash-snapshot.ts"), mode,
    ], { cwd, env, encoding: "utf8" });
    const dry = run("--dry-run");
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /Dry run only/);
    let commands = (await readFile(path.join(cwd, "commands.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(commands.some((command) => command.signed), false);
    await writeFile(path.join(cwd, "low-funds"), "");
    const blocked = run("--publish");
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /credit top-up/);
    commands = (await readFile(path.join(cwd, "commands.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(commands.some((command) => command.signed && command.args[0] === "publish"), false);
    await rm(path.join(cwd, "low-funds"));
    const paid = run("--publish");
    assert.equal(paid.status, 0, paid.stderr);
    assert.match(paid.stdout, /Verified the new snapshot/);
    const retry = run("--publish");
    assert.equal(retry.status, 0, retry.stderr);
    assert.match(retry.stdout, /skipped without spending/);
    commands = (await readFile(path.join(cwd, "commands.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(commands.filter((command) => command.signed && command.args[0] === "publish").length, 1);
    assert.equal(paid.stdout.includes("non-secret-test-placeholder"), false);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
