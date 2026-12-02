import { describe, it, expect } from "vitest";
import { updateChannel, isDead, isRegionLocked, prune, K, L, CADENCE_MS } from "../src/streak";
import type { ChannelState, StateMap } from "../src/types";

const at = (iso: string): Date => new Date(iso);

describe("updateChannel", () => {
  it("DEAD_SIGNAL increments; INCONCLUSIVE holds; ALIVE resets", () => {
    let s: ChannelState | undefined = undefined;
    s = updateChannel(s, "DEAD_SIGNAL", at("2026-06-13T00:00:00Z"), CADENCE_MS);
    expect(s.failStreak).toBe(1);
    s = updateChannel(s, "INCONCLUSIVE", at("2026-06-14T00:00:00Z"), CADENCE_MS);
    expect(s.failStreak).toBe(1);
    s = updateChannel(s, "DEAD_SIGNAL", at("2026-06-15T00:00:00Z"), CADENCE_MS);
    expect(s.failStreak).toBe(2);
    s = updateChannel(s, "ALIVE", at("2026-06-16T00:00:00Z"), CADENCE_MS);
    expect(s.failStreak).toBe(0); // resurrection
  });

  it("resets streak when a channel re-enters after an absence > 2x cadence", () => {
    const prev: ChannelState = { failStreak: 2, lastChecked: "2026-06-01T00:00:00Z", lastSeen: "2026-06-01T00:00:00Z" };
    // returns 12 days later, still dead this run
    const s = updateChannel(prev, "DEAD_SIGNAL", at("2026-06-13T00:00:00Z"), CADENCE_MS);
    expect(s.failStreak).toBe(1); // reset to 0 then +1, NOT 3
  });
});

describe("isDead", () => {
  it("lists at K", () => {
    expect(isDead({ failStreak: K, lastChecked: "", lastSeen: "" })).toBe(true);
    expect(isDead({ failStreak: K - 1, lastChecked: "", lastSeen: "" })).toBe(false);
  });
});

describe("prune", () => {
  it("drops channels not seen within 30 days", () => {
    const state: StateMap = {
      fresh: { failStreak: 1, lastChecked: "", lastSeen: "2026-06-12T00:00:00Z" },
      stale: { failStreak: 1, lastChecked: "", lastSeen: "2026-04-01T00:00:00Z" },
    };
    const out = prune(state, at("2026-06-13T00:00:00Z"));
    expect(Object.keys(out)).toEqual(["fresh"]);
  });
});

describe("lock streak", () => {
  const d = (n: number): Date => at(`2026-12-${String(n).padStart(2, "0")}T03:00:00Z`);
  it("three lock runs reach the threshold; two do not", () => {
    let s = updateChannel(undefined, "INCONCLUSIVE", at("2026-12-01T03:00:00Z"), CADENCE_MS, true);
    s = updateChannel(s, "INCONCLUSIVE", at("2026-12-02T03:00:00Z"), CADENCE_MS, true);
    expect(s.lockStreak).toBe(2);
    expect(isRegionLocked(s)).toBe(false);
    s = updateChannel(s, "INCONCLUSIVE", at("2026-12-03T03:00:00Z"), CADENCE_MS, true);
    expect(s.lockStreak).toBe(3);
    expect(isRegionLocked(s)).toBe(true);
    expect(L).toBe(3);
  });
  it("an ALIVE run resets the lock streak to zero", () => {
    let s = updateChannel(undefined, "INCONCLUSIVE", d(1), CADENCE_MS, true);
    s = updateChannel(s, "INCONCLUSIVE", d(2), CADENCE_MS, true);
    s = updateChannel(s, "ALIVE", d(3), CADENCE_MS, false);
    expect(s.lockStreak).toBe(0);
    s = updateChannel(s, "INCONCLUSIVE", d(4), CADENCE_MS, true);
    expect(s.lockStreak).toBe(1);
  });
  it("a non-lock inconclusive run (429/timeout) leaves it unchanged", () => {
    let s = updateChannel(undefined, "INCONCLUSIVE", d(1), CADENCE_MS, true);
    s = updateChannel(s, "INCONCLUSIVE", d(2), CADENCE_MS, true);
    s = updateChannel(s, "INCONCLUSIVE", d(3), CADENCE_MS, false);
    expect(s.lockStreak).toBe(2);
    s = updateChannel(s, "INCONCLUSIVE", d(4), CADENCE_MS, true);
    expect(s.lockStreak).toBe(3);
  });
  it("a dead signal leaves it unchanged and the dead streak counts separately", () => {
    let s = updateChannel(undefined, "INCONCLUSIVE", d(1), CADENCE_MS, true);
    s = updateChannel(s, "INCONCLUSIVE", d(2), CADENCE_MS, true);
    s = updateChannel(s, "DEAD_SIGNAL", d(3), CADENCE_MS, false);
    expect(s.lockStreak).toBe(2);
    s = updateChannel(s, "INCONCLUSIVE", d(4), CADENCE_MS, true);
    expect(s.lockStreak).toBe(3);
    expect(s.failStreak).toBe(1);
  });
  it("a lock run never touches the dead streak", () => {
    let s = updateChannel(undefined, "INCONCLUSIVE", d(1), CADENCE_MS, true);
    s = updateChannel(s, "INCONCLUSIVE", d(2), CADENCE_MS, true);
    s = updateChannel(s, "INCONCLUSIVE", d(3), CADENCE_MS, true);
    expect(s.failStreak).toBe(0);
  });
  it("lockRun with a non-INCONCLUSIVE verdict is ignored", () => {
    const s = updateChannel(undefined, "DEAD_SIGNAL", d(1), CADENCE_MS, true);
    expect(s.lockStreak).toBe(0);
  });
  it("state written before this change reads as zero", () => {
    const old: ChannelState = { failStreak: 1, lastChecked: "2026-12-01T03:00:00.000Z", lastSeen: "2026-12-01T03:00:00.000Z" };
    expect(isRegionLocked(old)).toBe(false);
    expect(updateChannel(old, "INCONCLUSIVE", at("2026-12-02T03:00:00Z"), CADENCE_MS, true).lockStreak).toBe(1);
  });
  it("re-entry after an absence resets the lock streak too", () => {
    const prev: ChannelState = { failStreak: 0, lockStreak: 2, lastChecked: "2026-11-20T03:00:00.000Z", lastSeen: "2026-11-20T03:00:00.000Z" };
    const s = updateChannel(prev, "INCONCLUSIVE", at("2026-12-02T03:00:00Z"), CADENCE_MS, true);
    expect(s.lockStreak).toBe(1);
  });
});
