import assert from "node:assert/strict";
import { test } from "node:test";
import { assertScheduledRecoverySafe } from "./scheduled-recovery.mjs";

function history(entries) {
  return async (path) => {
    if (path.includes("/workflows/")) return {
      workflow_runs: entries.map((entry, id) => ({ id, status: "completed", event: "schedule", ...entry })),
    };
    const id = Number(path.match(/\/runs\/(\d+)/)[1]);
    return { jobs: [{ steps: entries[id].steps || [] }] };
  };
}
const published = { steps: [{ name: "Publish the approved snapshot", conclusion: "success" }] };
const failedUpload = { steps: [{ name: "Publish the approved snapshot", conclusion: "failure" }] };
const failedRead = { steps: [{ name: "Publish the approved snapshot", conclusion: "skipped" }] };

test("scheduled recovery can retry failed collection after a verified publication", async () => {
  await assertScheduledRecoverySafe(history([failedRead, failedRead, published]));
});

test("paid failures cannot be cleared by dry runs or pull-request checks", async () => {
  await assert.rejects(
    assertScheduledRecoverySafe(history([failedRead, { event: "pull_request", ...published }, failedUpload, published])),
    /previous paid publishing step failed/,
  );
});

test("a later successful manual publication clears an earlier paid failure", async () => {
  await assertScheduledRecoverySafe(history([{ event: "workflow_dispatch", ...published }, failedUpload]));
});

test("missing or uncertain publishing history stops unattended recovery", async () => {
  await assert.rejects(assertScheduledRecoverySafe(history([failedRead])), /No successful publication/);
  await assert.rejects(assertScheduledRecoverySafe(history([
    { steps: [{ name: "Publish the approved snapshot", status: "in_progress", conclusion: null }] }, published,
  ])), /uncertain result/);
});
