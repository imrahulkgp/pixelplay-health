import { readFile, writeFile } from "node:fs/promises";
import { fetchCatalog, fetchHomeIndex } from "./catalog";
import { runProbe } from "./run";
import { createRealFetch } from "./realFetch";
import type { StateMap } from "./types";

// Artifacts live at the ROOT of the orphan `data` branch: GitHub Pages serves a branch from
// its root, so these resolve to https://<user>.github.io/pixelplay-health/dead.json.
const STATE_PATH = "state.json";
const DEAD_PATH = "dead.json";
const STATUS_PATH = "status.json";
const TIMEOUT_MS = Number(process.env.PROBE_TIMEOUT_MS) || 10_000; // env-tunable; cloud vantage may need >10s

const realFetch = createRealFetch(TIMEOUT_MS);

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try { return JSON.parse(await readFile(path, "utf8")) as T; } catch { return fallback; }
}

// Defense in depth: a rejection/exception that escapes main()'s own try/catch
// should still leave a trace in the step log rather than exiting silently.
process.on("unhandledRejection", (reason) => console.error("[probe] unhandledRejection:", reason));
process.on("uncaughtException", (err) => console.error("[probe] uncaughtException:", err));

async function main(): Promise<void> {
  console.log(`[probe] start ${new Date().toISOString()}`);
  const { streams, blocked } = await fetchCatalog(realFetch);
  console.log(`[probe] catalog: ${streams.length} streams, ${blocked.size} blocked`);
  const homes = await fetchHomeIndex(realFetch);
  const prevState = await readJson<StateMap>(STATE_PATH, {});
  const now = new Date();
  const r = await runProbe(streams, blocked, prevState, realFetch, now, { homes });
  console.log(`[probe] runProbe done ${new Date().toISOString()}`);

  // status.json always publishes (observability). On a low-confidence run we keep BOTH the
  // last-good dead.json AND the last-good state.json — persisting a degraded-vantage streak map
  // would let a poisoned streak list channels on the next good run, defeating the tripwire.
  await writeFile(STATUS_PATH, JSON.stringify({ ...r.metrics, homesFetched: homes !== null }, null, 2));
  if (r.publishDead) {
    await writeFile(STATE_PATH, JSON.stringify(r.state));
    await writeFile(DEAD_PATH, JSON.stringify(r.dead));
    console.log(`dead.json: ${r.dead.deadProviderIDs.length} dead | region-locked ${r.dead.regionLockedProviderIDs?.length ?? "n/a"} | inconclusive ${(r.metrics.inconclusiveRate * 100).toFixed(1)}%`);
  } else {
    console.log(`LOW CONFIDENCE (inconclusive ${(r.metrics.inconclusiveRate * 100).toFixed(1)}%) — kept last-good dead.json + state.json`);
  }
}

main().catch((e) => { console.error("probe run failed:", e); process.exit(1); });
