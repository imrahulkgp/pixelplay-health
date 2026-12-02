import type { Stream } from "./types";
import { VLC_UA, type FetchFn } from "./probe";
import { buildHomeIndex, type HomeIndex, type IptvChannel, type IptvFeed } from "./home";

const BASE = "https://iptv-org.github.io/api";

export type SleepFn = (ms: number) => Promise<void>;
const realSleep: SleepFn = (ms) => new Promise((res) => setTimeout(res, ms));

export async function fetchJson<T>(url: string, fetchFn: FetchFn, sleep: SleepFn = realSleep): Promise<T> {
  // Retry with backoff on 429/5xx/transient (resolves audit: input rate-limit).
  // `sleep` is injectable so tests don't wait on real timers.
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetchFn(url, { headers: { "User-Agent": VLC_UA } });
      if (r.status === 429 || r.status >= 500) { await r.text().catch(() => {}); throw new Error(`status ${r.status}`); }
      if (r.status < 200 || r.status >= 300) throw new Error(`status ${r.status}`);
      return JSON.parse(await r.text()) as T;
    } catch (e) {
      if (attempt === 3) throw e;
      await sleep(1000 * 2 ** attempt);
    }
  }
  throw new Error("unreachable");
}

interface BlocklistEntry { channel?: string }

export async function fetchCatalog(fetchFn: FetchFn): Promise<{ streams: Stream[]; blocked: Set<string> }> {
  const [streams, blocklist] = await Promise.all([
    fetchJson<Stream[]>(`${BASE}/streams.json`, fetchFn),
    fetchJson<BlocklistEntry[]>(`${BASE}/blocklist.json`, fetchFn),
  ]);
  const blocked = new Set(blocklist.map((b) => b.channel).filter((c): c is string => !!c));
  return { streams, blocked };
}

/** Home-country index for region-lock publication. Null on any failure: the probe then leaves
 *  regionLockedProviderIDs out of that run's dead.json (fail open) while the dead list publishes. */
export const HOME_INDEX_MIN_ENTRIES = 10_000;

/** A 200 with a truncated, empty or reshaped reply must not build a weaker index: it reads as a failure. */
function homeMetadataLooksWhole(channels: unknown, feeds: unknown, minEntries: number): boolean {
  if (!Array.isArray(channels) || !Array.isArray(feeds)) return false;
  if (channels.length < minEntries || feeds.length < minEntries) return false;
  const withCountry = channels.filter((c) => typeof c?.country === "string" && c.country.trim() !== "").length;
  const withAreas = feeds.filter((f) => Array.isArray(f?.broadcast_area) && f.broadcast_area.length > 0).length;
  return withCountry * 2 >= channels.length && withAreas * 2 >= feeds.length;
}

export async function fetchHomeIndex(fetchFn: FetchFn, sleep: SleepFn = realSleep, minEntries: number = HOME_INDEX_MIN_ENTRIES): Promise<HomeIndex | null> {
  try {
    const [channels, feeds] = await Promise.all([
      fetchJson<IptvChannel[]>(`${BASE}/channels.json`, fetchFn, sleep),
      fetchJson<IptvFeed[]>(`${BASE}/feeds.json`, fetchFn, sleep),
    ]);
    if (!homeMetadataLooksWhole(channels, feeds, minEntries)) throw new Error("channels.json or feeds.json is empty, short or missing expected fields");
    return buildHomeIndex(channels, feeds);
  } catch (e) {
    console.log(`[probe] home index unavailable, region-locked list skipped this run: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

export function groupByChannel(streams: Stream[], blocked: Set<string>): Record<string, Stream[]> {
  const out: Record<string, Stream[]> = {};
  for (const s of streams) {
    if (!s.channel || !s.url || blocked.has(s.channel)) continue;
    (out[s.channel] ??= []).push(s);
  }
  return out;
}
