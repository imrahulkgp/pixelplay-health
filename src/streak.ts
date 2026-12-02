import type { Verdict, ChannelState, StateMap } from "./types";

export const K = 2; // consecutive DEAD_SIGNAL runs to list
export const L = 3; // consecutive lock runs to call a channel region-locked
export const CADENCE_MS = 24 * 60 * 60 * 1000; // daily
export const PRUNE_DAYS = 30;

export function updateChannel(
  prev: ChannelState | undefined,
  verdict: Verdict,
  now: Date,
  cadenceMs: number = CADENCE_MS,
  lockRun: boolean = false,
): ChannelState {
  const nowISO = now.toISOString();
  let failStreak = prev?.failStreak ?? 0;
  let lockStreak = prev?.lockStreak ?? 0;
  // Re-entry-after-absence reset: stale lastSeen means it was gone; evaluate fresh.
  if (prev && now.getTime() - new Date(prev.lastSeen).getTime() > 2 * cadenceMs) {
    failStreak = 0;
    lockStreak = 0;
  }
  if (verdict === "ALIVE") {
    failStreak = 0;
    lockStreak = 0;
  }
  else if (verdict === "DEAD_SIGNAL") failStreak += 1;
  // INCONCLUSIVE: failStreak unchanged; a lock run (only ever INCONCLUSIVE) extends the lock streak
  if (lockRun && verdict === "INCONCLUSIVE") lockStreak += 1;
  return { failStreak, lockStreak, lastChecked: nowISO, lastSeen: nowISO };
}

export function isDead(s: ChannelState, k: number = K): boolean {
  return s.failStreak >= k;
}

export function isRegionLocked(s: ChannelState, l: number = L): boolean {
  return (s.lockStreak ?? 0) >= l;
}

export function prune(state: StateMap, now: Date, days: number = PRUNE_DAYS): StateMap {
  const cutoff = now.getTime() - days * 24 * 60 * 60 * 1000;
  const out: StateMap = {};
  for (const [id, s] of Object.entries(state)) {
    if (new Date(s.lastSeen).getTime() >= cutoff) out[id] = s;
  }
  return out;
}
