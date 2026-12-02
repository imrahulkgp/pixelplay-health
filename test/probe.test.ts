import { describe, it, expect } from "vitest";
import { probeStream, probeChannel, isLockRun, type FetchFn } from "../src/probe";
import type { Stream } from "../src/types";

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000
media.m3u8`;
const MEDIA = `#EXTM3U
#EXTINF:6.0,
seg0.ts`;

// Build a FetchFn from a url->response table. Missing urls throw ENOTFOUND.
function mockFetch(table: Record<string, { status: number; body?: string }>): FetchFn {
  return async (url: string) => {
    const r = table[url];
    if (!r) {
      const e: any = new Error("dns"); e.cause = { code: "ENOTFOUND" }; throw e;
    }
    return {
      status: r.status,
      url,
      text: async () => r.body ?? "",
    };
  };
}

describe("probeStream", () => {
  it("alive manifest + alive segment -> ALIVE", async () => {
    const fetchFn = mockFetch({
      "https://h/master.m3u8": { status: 200, body: MASTER },
      "https://h/media.m3u8": { status: 200, body: MEDIA },
      "https://h/seg0.ts": { status: 200 },
    });
    const r = await probeStream({ channel: "x", url: "https://h/master.m3u8" }, fetchFn);
    expect(r.verdict).toBe("ALIVE");
  });

  it("alive manifest + 404 segment -> DEAD_SIGNAL (orphaned media) + false-alive flagged", async () => {
    const fetchFn = mockFetch({
      "https://h/master.m3u8": { status: 200, body: MASTER },
      "https://h/media.m3u8": { status: 200, body: MEDIA },
      "https://h/seg0.ts": { status: 404 },
    });
    const r = await probeStream({ channel: "x", url: "https://h/master.m3u8" }, fetchFn);
    expect(r.verdict).toBe("DEAD_SIGNAL");
    expect(r.segment).toBe("dead");
  });

  it("alive manifest + 403 segment -> ALIVE (geo, infra up)", async () => {
    const fetchFn = mockFetch({
      "https://h/master.m3u8": { status: 200, body: MASTER },
      "https://h/media.m3u8": { status: 200, body: MEDIA },
      "https://h/seg0.ts": { status: 403 },
    });
    const r = await probeStream({ channel: "x", url: "https://h/master.m3u8" }, fetchFn);
    expect(r.verdict).toBe("ALIVE");
    expect(r.segment).toBe("na");
  });

  it("manifest 404 -> DEAD_SIGNAL", async () => {
    const fetchFn = mockFetch({ "https://h/m.m3u8": { status: 404 } });
    const r = await probeStream({ channel: "x", url: "https://h/m.m3u8" }, fetchFn);
    expect(r.verdict).toBe("DEAD_SIGNAL");
  });

  it("manifest 403 -> INCONCLUSIVE", async () => {
    const fetchFn = mockFetch({ "https://h/m.m3u8": { status: 403 } });
    const r = await probeStream({ channel: "x", url: "https://h/m.m3u8" }, fetchFn);
    expect(r.verdict).toBe("INCONCLUSIVE");
  });

  it("DNS failure -> DEAD_SIGNAL", async () => {
    const fetchFn = mockFetch({});
    const r = await probeStream({ channel: "x", url: "https://missing/m.m3u8" }, fetchFn);
    expect(r.verdict).toBe("DEAD_SIGNAL");
  });

  it("media-playlist URL (no master) hops straight to the segment -> ALIVE", async () => {
    const fetchFn = mockFetch({
      "https://h/media.m3u8": { status: 200, body: MEDIA },
      "https://h/seg0.ts": { status: 200 },
    });
    const r = await probeStream({ channel: "x", url: "https://h/media.m3u8" }, fetchFn);
    expect(r.verdict).toBe("ALIVE");
    expect(r.segment).toBe("ok");
  });

  it("variant playlist body read aborts mid-stream -> segment 'na' (fail-safe), not a thrown rejection", async () => {
    const fetchFn: FetchFn = async (url) => {
      if (url === "https://h/master.m3u8") return { status: 200, url, text: async () => MASTER };
      if (url === "https://h/media.m3u8") {
        return { status: 200, url, text: async () => { throw new DOMException("aborted", "TimeoutError"); } };
      }
      throw new Error(`unexpected url: ${url}`);
    };
    const r = await probeStream({ channel: "x", url: "https://h/master.m3u8" }, fetchFn);
    expect(r.verdict).toBe("ALIVE");
    expect(r.segment).toBe("na");
  });
});

describe("soft 404s (2xx carrying an error string)", () => {
  const URL_M3U8 = "https://cdn09jtedge.indihometv.com/joss/133/crimeinvestigation/index.m3u8";

  it("marks the real-world case dead instead of inconclusive", async () => {
    // Crime + Investigation Asia, verbatim: 200 OK, mpegurl content-type,
    // body "No route". Before this it returned INCONCLUSIVE, so the channel
    // never reached deadProviderIDs and the app kept offering it to users who
    // then blamed geo-blocking.
    const fetchFn = mockFetch({ [URL_M3U8]: { status: 200, body: "No route" } });
    const r = await probeStream({ url: URL_M3U8 } as any, fetchFn);
    expect(r.verdict).toBe("DEAD_SIGNAL");
  });

  it("closes the false-ALIVE on non-.m3u8 URLs", async () => {
    // The worse half: any other extension reported ALIVE outright.
    const url = "https://cdn.example/live/123.ts";
    const fetchFn = mockFetch({ [url]: { status: 200, body: "No route" } });
    const r = await probeStream({ url } as any, fetchFn);
    expect(r.verdict).toBe("DEAD_SIGNAL");
  });

  it("still reports a healthy stream alive", async () => {
    const base = "https://cdn.example/live";
    const fetchFn = mockFetch({
      [`${base}/index.m3u8`]: { status: 200, body: MASTER },
      [`${base}/media.m3u8`]: { status: 200, body: MEDIA },
      [`${base}/seg0.ts`]: { status: 200 },
    });
    const r = await probeStream({ url: `${base}/index.m3u8` } as any, fetchFn);
    expect(r.verdict).toBe("ALIVE");
  });

  it("an ISP block page stays inconclusive, not dead", async () => {
    // One hostile network must never be able to condemn the catalogue.
    const fetchFn = mockFetch({
      [URL_M3U8]: { status: 200, body: "<html><body>Blocked by your provider</body></html>" },
    });
    const r = await probeStream({ url: URL_M3U8 } as any, fetchFn);
    expect(r.verdict).toBe("INCONCLUSIVE");
  });

  it("a soft error on the variant hop is dead too", async () => {
    const base = "https://cdn.example/live";
    const fetchFn = mockFetch({
      [`${base}/index.m3u8`]: { status: 200, body: MASTER },
      [`${base}/media.m3u8`]: { status: 200, body: "No route" },
    });
    const r = await probeStream({ url: `${base}/index.m3u8` } as any, fetchFn);
    expect(r.verdict).toBe("DEAD_SIGNAL");
  });
});

describe("probeChannel lockRun", () => {
  const s = (url: string): Stream => ({ channel: "x", url });
  type Entry = { status: number; body?: string } | { throws: string; code?: string };
  function table(t: Record<string, Entry>): FetchFn {
    return async (url: string) => {
      const r = t[url];
      if (!r) { const e: any = new Error("dns"); e.cause = { code: "ENOTFOUND" }; throw e; }
      if ("throws" in r) {
        const e: any = new Error(r.throws); e.name = r.throws;
        if (r.code) e.cause = { code: r.code };
        throw e;
      }
      return { status: r.status, url, text: async () => r.body ?? "" };
    };
  }
  const A = "https://h/1.m3u8", B = "https://h/2.m3u8", C = "https://h/3.m3u8", D = "https://h/4.m3u8";

  it("all probed streams 403/451/456 at the manifest -> lockRun", async () => {
    const f = table({ [A]: { status: 403 }, [B]: { status: 451 }, [C]: { status: 456 } });
    const r = await probeChannel([s(A), s(B), s(C)], f);
    expect(r.verdict).toBe("INCONCLUSIVE");
    expect(r.lockRun).toBe(true);
  });
  it("a 403 mixed with a 429 is not a lock run", async () => {
    const r = await probeChannel([s(A), s(B)], table({ [A]: { status: 403 }, [B]: { status: 429 } }));
    expect(r.lockRun).toBe(false);
  });
  it("a 403 mixed with a timeout is not a lock run", async () => {
    const r = await probeChannel([s(A), s(B)], table({ [A]: { status: 403 }, [B]: { throws: "TimeoutError" } }));
    expect(r.lockRun).toBe(false);
  });
  it("a 403 mixed with a reset is not a lock run", async () => {
    const r = await probeChannel([s(A), s(B)], table({ [A]: { status: 403 }, [B]: { throws: "Error", code: "ECONNRESET" } }));
    expect(r.lockRun).toBe(false);
  });
  it("a 403 mixed with a dead signal is not a lock run", async () => {
    const r = await probeChannel([s(A), s(B)], table({ [A]: { status: 403 }, [B]: { status: 404 } }));
    expect(r.lockRun).toBe(false);
  });
  it("a 403 mixed with an alive stream is ALIVE, not a lock run", async () => {
    const r = await probeChannel([s(A), s(B)], table({
      [A]: { status: 403 },
      [B]: { status: 200, body: MEDIA },
      "https://h/seg0.ts": { status: 200 },
    }));
    expect(r.verdict).toBe("ALIVE");
    expect(r.lockRun).toBe(false);
  });
  it("all 429 is not a lock run", async () => {
    const r = await probeChannel([s(A), s(B)], table({ [A]: { status: 429 }, [B]: { status: 429 } }));
    expect(r.lockRun).toBe(false);
  });
  it("a 2xx manifest whose segment answers 403 stays ALIVE", async () => {
    const r = await probeChannel([s(A)], table({ [A]: { status: 200, body: MEDIA }, "https://h/seg0.ts": { status: 403 } }));
    expect(r.verdict).toBe("ALIVE");
    expect(r.lockRun).toBe(false);
  });
  it("only probed streams count", async () => {
    const f = table({ [A]: { status: 403 }, [B]: { status: 403 }, [C]: { status: 403 }, [D]: { status: 200, body: MEDIA }, "https://h/seg0.ts": { status: 200 } });
    const r = await probeChannel([s(A), s(B), s(C), s(D)], f, 3);
    expect(r.lockRun).toBe(true);
  });
  it("no streams is not a lock run", async () => {
    const r = await probeChannel([], table({}));
    expect(r.lockRun).toBe(false);
    expect(isLockRun([])).toBe(false);
  });
  it("manifestStatus is recorded on the stream result", async () => {
    const r = await probeStream(s(A), table({ [A]: { status: 451 } }));
    expect(r.manifestStatus).toBe(451);
  });
});
