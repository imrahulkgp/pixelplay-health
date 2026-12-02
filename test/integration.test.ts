import { describe, it, expect } from "vitest";
import { runProbe } from "../src/run";
import type { Stream, StateMap } from "../src/types";
import type { FetchFn } from "../src/probe";
import { buildHomeIndex } from "../src/home";

const MEDIA = `#EXTM3U\n#EXTINF:6.0,\nseg0.ts`;

function mockFetch(table: Record<string, { status: number; body?: string }>): FetchFn {
  return async (url: string) => {
    const r = table[url];
    if (!r) { const e: any = new Error("dns"); e.cause = { code: "ENOTFOUND" }; throw e; }
    return { status: r.status, url, text: async () => r.body ?? "" };
  };
}

const aliveTable = {
  "https://h/a.m3u8": { status: 200, body: MEDIA },
  "https://h/seg0.ts": { status: 200 },
};

describe("runProbe (orchestrator)", () => {
  it("lists a hard-dead channel only after K consecutive dead runs", async () => {
    const streams: Stream[] = [{ channel: "dead.xx", url: "https://gone/x.m3u8" }];
    const fetchFn = mockFetch({}); // everything DNS-dead
    let state: StateMap = {};
    let day = new Date("2026-06-13T03:00:00Z");

    let r = await runProbe(streams, new Set(), state, fetchFn, day);
    expect(r.dead.deadProviderIDs).toEqual([]); // streak 1 < K
    state = r.state;

    day = new Date("2026-06-14T03:00:00Z");
    r = await runProbe(streams, new Set(), state, fetchFn, day);
    expect(r.dead.deadProviderIDs).toEqual(["dead.xx"]); // streak 2 == K
  });

  it("resurrects: a listed dead channel drops off the moment it probes alive", async () => {
    const streams: Stream[] = [{ channel: "back.xx", url: "https://h/a.m3u8" }];
    // pre-seed as already-listed dead
    let state: StateMap = { "back.xx": { failStreak: 2, lastChecked: "2026-06-12T03:00:00Z", lastSeen: "2026-06-12T03:00:00Z" } };
    const fetchFn = mockFetch(aliveTable);
    const r = await runProbe(streams, new Set(), state, fetchFn, new Date("2026-06-13T03:00:00Z"));
    expect(r.dead.deadProviderIDs).toEqual([]); // alive -> streak 0 -> dropped
    expect(r.state["back.xx"]!.failStreak).toBe(0);
  });

  it("ignores blocklisted channels entirely", async () => {
    const streams: Stream[] = [{ channel: "blk.xx", url: "https://gone/x.m3u8" }];
    const r = await runProbe(streams, new Set(["blk.xx"]), {}, mockFetch({}), new Date());
    expect(r.dead.deadProviderIDs).toEqual([]);
    expect(r.state["blk.xx"]).toBeUndefined();
  });

  it("low-confidence run does NOT overwrite the dead list", async () => {
    // 100% inconclusive (all 403) -> inconclusiveRate 1.0 >= tripwire
    const streams: Stream[] = Array.from({ length: 5 }, (_, i) => ({ channel: `c${i}.xx`, url: `https://h/${i}.m3u8` }));
    const table = Object.fromEntries(streams.map((s) => [s.url, { status: 403 }]));
    const r = await runProbe(streams, new Set(), {}, mockFetch(table), new Date());
    expect(r.metrics.lowConfidence).toBe(true);
    expect(r.publishDead).toBe(false); // caller must keep last-good dead.json
  });

  it("soft deadline: channels not reached this run carry forward prevState untouched and are excluded from metrics", async () => {
    const streams: Stream[] = Array.from({ length: 5 }, (_, i) => ({ channel: `c${i}.xx`, url: `https://h/${i}.m3u8` }));
    const table = Object.fromEntries(streams.map((s) => [s.url, { status: 200, body: MEDIA }]));
    const prevState: StateMap = Object.fromEntries(
      streams.map((s, i) => [s.channel as string, { failStreak: i, lastChecked: "2026-06-01T00:00:00.000Z", lastSeen: "2026-06-01T00:00:00.000Z" }]),
    );

    let t = 0;
    const clock = () => t;
    const fetchFn = mockFetch(table);
    const tickingFetch: FetchFn = async (...args) => { t += 1; return fetchFn(...args); };

    const now = new Date("2026-06-15T03:00:00Z");
    const r = await runProbe(streams, new Set(), prevState, tickingFetch, now, { concurrency: 1, deadlineMs: 3, clock });

    const updated = Object.values(r.state).filter((s) => s.lastChecked === now.toISOString());
    const carried = Object.values(r.state).filter((s) => s.lastChecked !== now.toISOString());
    // Each channel makes 2 fetches (manifest + segment hop). The deadline check runs
    // before each channel starts: t=0 (< 3) starts channel 1 (-> t=2), t=2 (< 3) starts
    // channel 2 (-> t=4), t=4 (>= 3) stops -- so 2 channels complete, 3 carry forward.
    expect(updated.length).toBe(2);
    expect(carried.length).toBe(3);
    for (const s of carried) expect(s).toEqual({ failStreak: expect.any(Number), lastChecked: "2026-06-01T00:00:00.000Z", lastSeen: "2026-06-01T00:00:00.000Z" });
    expect(r.metrics.sampled).toBe(2); // skipped channels don't count toward metrics
  });
});

describe("region-locked", () => {
  const homes = buildHomeIndex([{ id: "BBCOne.uk", country: "UK" }], []);
  const filler: Stream[] = ["a", "b", "c"].map((n) => ({ channel: `${n}.fr`, url: "https://h/a.m3u8" }));
  const days = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].map((d) => new Date(`${d}T03:00:00Z`));
  type Beh = "403" | "429" | "timeout" | "alive";
  const stream = (u: string): Stream => ({ channel: "BBCOne.uk", url: u });
  function fetchFor(beh: Beh | Beh[]): FetchFn {
    const behs = Array.isArray(beh) ? beh : [beh];
    const alive = mockFetch(aliveTable);
    return async (url: string, ...rest: any[]) => {
      if (url.startsWith("https://x")) {
        const b = behs[Number(url.slice("https://x".length, "https://x".length + 1))] ?? behs[0]!;
        if (b === "alive") return alive("https://h/a.m3u8", ...(rest as []));
        if (b === "timeout") { const e: any = new Error("t"); e.name = "TimeoutError"; throw e; }
        return { status: Number(b), url, text: async () => "" };
      }
      return alive(url, ...(rest as []));
    };
  }
  async function runDays(plan: (Beh | Beh[])[], urls = ["https://x0/m.m3u8"]) {
    let state: StateMap = {};
    const rs = [];
    for (let i = 0; i < plan.length; i++) {
      const r = await runProbe([...filler, ...urls.map(stream)], new Set(), state, fetchFor(plan[i]!), days[i]!, { homes });
      state = r.state;
      rs.push(r);
    }
    return rs;
  }
  it("a 403 channel is listed on the third run, not the second", async () => {
    const rs = await runDays(["403", "403", "403"]);
    expect(rs[1]!.dead.regionLockedProviderIDs).toEqual([]);
    expect(rs[2]!.dead.regionLockedProviderIDs).toEqual([{ id: "BBCOne.uk", countries: ["GB", "GG", "GI", "IM", "JE"] }]);
    expect(rs[2]!.metrics.regionLockedCount).toBe(1);
    expect(rs[2]!.publishDead).toBe(true);
  });
  it("three 429 runs never list it", async () => {
    const rs = await runDays(["429", "429", "429"]);
    expect(rs[2]!.dead.regionLockedProviderIDs).toEqual([]);
    expect(rs[2]!.state["BBCOne.uk"]!.lockStreak).toBe(0);
  });
  it("three timeout runs never list it", async () => {
    const rs = await runDays(["timeout", "timeout", "timeout"]);
    expect(rs[2]!.dead.regionLockedProviderIDs).toEqual([]);
    expect(rs[2]!.state["BBCOne.uk"]!.lockStreak).toBe(0);
  });
  it("three mixed 403 + 429 runs never list it", async () => {
    const rs = await runDays([["403", "429"], ["403", "429"], ["403", "429"]], ["https://x0/m.m3u8", "https://x1/m.m3u8"]);
    expect(rs[2]!.dead.regionLockedProviderIDs).toEqual([]);
  });
  it("an ALIVE run between lock runs restarts the count", async () => {
    const rs = await runDays(["403", "403", "alive", "403"]);
    expect(rs[3]!.dead.regionLockedProviderIDs).toEqual([]);
    expect(rs[3]!.state["BBCOne.uk"]!.lockStreak).toBe(1);
  });
});
