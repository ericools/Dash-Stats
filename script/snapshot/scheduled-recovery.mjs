import { pathToFileURL } from "node:url";

// Recovery schedules may retry failed reads, not a potentially partial paid
// write. Examine publishing jobs, not just overall results (a successful dry
// run or unrelated pull-request check cannot clear a failed upload).
export async function assertScheduledRecoverySafe(api) {
  const { workflow_runs: runs } = await api("/actions/workflows/daily-dash-snapshot.yml/runs?per_page=100");
  for (const run of runs) {
    if (!["schedule", "workflow_dispatch"].includes(run.event) || run.status !== "completed") continue;
    const { jobs } = await api(`/actions/runs/${run.id}/jobs?per_page=100`);
    const step = jobs.flatMap((job) => job.steps || [])
      .find((entry) => entry.name === "Publish the approved snapshot");
    if (step?.conclusion === "success") return;
    if (step && ["failure", "cancelled", "timed_out"].includes(step.conclusion)) {
      throw new Error("A previous paid publishing step failed. Inspect the stored site and funds before an explicitly authorized manual retry.");
    }
    // An interrupted job may not have recorded the final step status.
    if (step && step.conclusion !== "skipped" && step.status !== "pending") {
      throw new Error("A previous publishing step has an uncertain result; manual inspection is required.");
    }
  }
  // Do not resume automatically merely because old evidence fell off the page.
  throw new Error("No successful publication was found in the recent history; verify the site before a manual publication.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!repo || !token) throw new Error("GitHub read access is required for the recovery safeguard");
  const api = async (path) => {
    const response = await fetch(`https://api.github.com/repos/${repo}${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Cannot verify previous publishing results: HTTP ${response.status}`);
    return response.json();
  };
  await assertScheduledRecoverySafe(api);
  console.log("Previous publishing results checked; read-only recovery is safe.");
}
