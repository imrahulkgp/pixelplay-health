import type { StateMap } from "./types";
import { isDead, isRegionLocked } from "./streak";
import { homeCountriesFor, type HomeIndex } from "./home";

/** Country the probe runs from. A lock at home says nothing about a region lock, so such channels get no verdict. */
export const PROBE_VANTAGE = "US";

export interface RegionLockedEntry {
  id: string;
  countries: string[];
}

export interface DeadJson {
  schemaVersion: number;
  generatedAt: string;
  deadProviderIDs: string[];
  regionLockedProviderIDs?: RegionLockedEntry[];
}

/**
 * Emits RAW iptv-org provider ids (e.g. "cnn.us"), sorted. Consumers match these
 * against their own catalog (consumer-side matching is out of scope for this repo).
 * With a home index, also emits region-locked ids (never a dead one) with home countries.
 */
export function buildDeadJson(state: StateMap, now: Date, k?: number, homes?: HomeIndex | null): DeadJson {
  const deadProviderIDs = Object.entries(state)
    .filter(([, s]) => isDead(s, k))
    .map(([id]) => id)
    .sort();
  const out: DeadJson = { schemaVersion: 1, generatedAt: now.toISOString(), deadProviderIDs };
  if (homes) {
    out.regionLockedProviderIDs = Object.entries(state)
      .filter(([, s]) => isRegionLocked(s) && !isDead(s, k))
      .map(([id]) => ({ id, countries: homeCountriesFor(id, homes) }))
      .filter((e) => e.countries.length > 0 && !e.countries.includes(PROBE_VANTAGE))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  return out;
}
