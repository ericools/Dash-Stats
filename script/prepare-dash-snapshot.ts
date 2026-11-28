import { mkdir, writeFile } from "node:fs/promises";
import { buildDashSite } from "./build-dash-site";
import { captureSnapshot } from "./snapshot/capture";

const origin = process.argv[2];
if (!origin) throw new Error("Usage: npm run snapshot:prepare -- https://published-replit-origin");
const snapshot = await captureSnapshot(origin);
await mkdir("generated-artifacts", { recursive: true });
await writeFile("generated-artifacts/dash-snapshot.json", JSON.stringify(snapshot));
await buildDashSite(origin, snapshot);
console.log(`Captured ${new Date(snapshot.capturedAt).toISOString()}; retained window begins ${new Date(snapshot.windowStart).toISOString()}.`);
