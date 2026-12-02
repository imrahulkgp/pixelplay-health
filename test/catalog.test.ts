import { describe, it, expect } from "vitest";
import { groupByChannel, fetchJson, fetchHomeIndex } from "../src/catalog";
import { homeCountriesFor } from "../src/home";
import type { Stream } from "../src/types";
import type { FetchFn } from "../src/probe";

describe("groupByChannel", () => {
  const streams: Stream[] = [
    { channel: "cnn.us", url: "https://a/1.m3u8" },
    { channel: "cnn.us", url: "https://a/2.m3u8" },
    { channel: "bbc.uk", url: "https://b/1.m3u8" },
    { channel: null, url: "https://c/unlinked.m3u8" }, // unlinked -> dropped
    { channel: "blocked.xx", url: "https://d/1.m3u8" }, // blocklisted -> dropped
  ];
  it("groups linked, non-blocked channels and drops the rest", () => {
    const out = groupByChannel(streams, new Set(["blocked.xx"]));
    expect(Object.keys(out).sort()).toEqual(["bbc.uk", "cnn.us"]);
    expect(out["cnn.us"]!.length).toBe(2);
  });
});

describe("fetchJson retry/backoff (injected sleep keeps the test instant)", () => {
  const noSleep = async () => {};
  // returns the i-th status (clamped), so [429,429,200] = fail, fail, succeed
  function seqFetch(statuses: number[], body = "[]"): FetchFn {
    let i = 0;
    return async (url: string) => {
      const status = statuses[Math.min(i++, statuses.length - 1)]!;
      return { status, url, text: async () => body };
    };
  }
  it("retries past 429s then succeeds", async () => {
    const out = await fetchJson<number[]>("u", seqFetch([429, 429, 200], "[1,2]"), noSleep);
    expect(out).toEqual([1, 2]);
  });
  it("throws after 4 failed attempts (persistent 429)", async () => {
    await expect(fetchJson("u", seqFetch([429]), noSleep)).rejects.toThrow();
  });
});

describe("fetchHomeIndex", () => {
  const noSleep = async () => {};
  function mock(data: { channels: unknown; feeds: unknown }, feedsStatus = 200): FetchFn {
    return async (url: string) => {
      const isFeeds = url.endsWith("/feeds.json");
      const status = isFeeds ? feedsStatus : 200;
      return { status, url, text: async () => JSON.stringify(isFeeds ? data.feeds : data.channels) };
    };
  }
  it("builds the home index from channels.json and feeds.json", async () => {
    const idx = await fetchHomeIndex(mock({ channels: [{ id: "BBCOne.uk", country: "UK" }], feeds: [{ channel: "BBCOne.uk", broadcast_area: ["c/IE"] }] }), noSleep, 1);
    expect(idx).not.toBeNull();
    expect(homeCountriesFor("BBCOne.uk", idx!)).toEqual(["GB", "GG", "GI", "IE", "IM", "JE"]);
  });
  const ch = [{ id: "A.uk", country: "UK" }, { id: "B.de", country: "DE" }];
  const fd = [{ channel: "A.uk", broadcast_area: ["c/GB"] }, { channel: "B.de", broadcast_area: ["c/DE"] }];
  it("accepts whole metadata at the floor", async () => {
    expect(await fetchHomeIndex(mock({ channels: ch, feeds: fd }), noSleep, 2)).not.toBeNull();
  });
  it("returns null for empty feeds", async () => {
    expect(await fetchHomeIndex(mock({ channels: ch, feeds: [] }), noSleep, 1)).toBeNull();
  });
  it("returns null for empty channels", async () => {
    expect(await fetchHomeIndex(mock({ channels: [], feeds: fd }), noSleep, 1)).toBeNull();
  });
  it("returns null when feeds lack broadcast_area", async () => {
    expect(await fetchHomeIndex(mock({ channels: ch, feeds: [{ channel: "A.uk" }, { channel: "B.de" }] }), noSleep, 1)).toBeNull();
  });
  it("returns null when channels lack country", async () => {
    expect(await fetchHomeIndex(mock({ channels: [{ id: "A.uk" }, { id: "B.de" }], feeds: fd }), noSleep, 1)).toBeNull();
  });
  it("returns null below the production floor", async () => {
    expect(await fetchHomeIndex(mock({ channels: ch, feeds: fd }), noSleep)).toBeNull();
  });
  it("returns null when a value is not an array", async () => {
    expect(await fetchHomeIndex(mock({ channels: { a: 1 }, feeds: fd }), noSleep, 1)).toBeNull();
  });
  it("fails open to null when feeds.json keeps failing", async () => {
    expect(await fetchHomeIndex(mock({ channels: [], feeds: [] }, 404), noSleep)).toBeNull();
  });
  it("fails open to null when a body is not valid JSON", async () => {
    const bad: FetchFn = async (url: string) => ({ status: 200, url, text: async () => "<html>" });
    expect(await fetchHomeIndex(bad, noSleep)).toBeNull();
  });
});
