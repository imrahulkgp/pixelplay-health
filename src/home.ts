import { ISO_3166_ALPHA2 } from "./iso3166";

export interface IptvChannel { id: string; country?: string | null }
export interface IptvFeed { channel: string; broadcast_area?: string[] | null }
export interface HomeIndex {
  countryOf: Map<string, string | null>;
  areasOf: Map<string, string[]>;
}

/** Trim, uppercase, UK -> GB (iptv-org writes the UK as "UK"), then must be an assigned ISO alpha-2 code. */
export function toIsoAlpha2(code: string | null | undefined): string | null {
  if (typeof code !== "string") return null;
  let c = code.trim().toUpperCase();
  if (c === "UK") c = "GB";
  return ISO_3166_ALPHA2.has(c) ? c : null;
}

/** c/XX, s/XX-..., ct/XX... give a code (null when invalid); r/ and unknown prefixes give "WIDE". */
export function countryFromBroadcastArea(area: string): string | null | "WIDE" {
  const a = typeof area === "string" ? area.trim() : "";
  const slash = a.indexOf("/");
  const prefix = slash < 0 ? "" : a.slice(0, slash).toLowerCase();
  const rest = slash < 0 ? "" : a.slice(slash + 1);
  if (prefix === "c" || prefix === "s" || prefix === "ct") return toIsoAlpha2(rest.slice(0, 2));
  return "WIDE";
}

function idSuffixCountry(id: string): string | null {
  const dot = id.lastIndexOf(".");
  return dot < 0 ? null : toIsoAlpha2(id.slice(dot + 1));
}

export function buildHomeIndex(channels: IptvChannel[], feeds: IptvFeed[]): HomeIndex {
  const countryOf = new Map<string, string | null>();
  for (const ch of channels) {
    if (!ch || typeof ch.id !== "string") continue;
    const given = typeof ch.country === "string" && ch.country.trim() !== "";
    // Present but invalid (e.g. XK) stays null: not published. Empty falls back to the id suffix.
    countryOf.set(ch.id, given ? toIsoAlpha2(ch.country) : idSuffixCountry(ch.id));
  }
  const areasOf = new Map<string, string[]>();
  for (const f of feeds) {
    if (!f || typeof f.channel !== "string") continue;
    const list = areasOf.get(f.channel) ?? [];
    for (const a of f.broadcast_area ?? []) list.push(a);
    areasOf.set(f.channel, list);
  }
  return { countryOf, areasOf };
}

/** Dependent territories count as home: a channel homed on the parent is expected to serve them. */
export const TERRITORIES: Readonly<Record<string, readonly string[]>> = {
  FR: ["RE", "GP", "MQ", "GF", "YT", "PM", "BL", "MF", "NC", "PF", "WF"],
  GB: ["JE", "GG", "IM", "GI"],
  DK: ["FO", "GL"],
  NL: ["AW", "CW", "SX", "BQ"],
  NO: ["SJ"],
  AU: ["CX", "CC", "NF"],
  NZ: ["CK", "NU", "TK"],
  FI: ["AX"],
};

export function homeCountriesFor(id: string, index: HomeIndex): string[] {
  const out = new Set<string>();
  for (const area of index.areasOf.get(id) ?? []) {
    const c = countryFromBroadcastArea(area);
    if (c === "WIDE" || c === null) return []; // regional, unknown or invalid evidence blocks publication
    out.add(c);
  }
  const own = index.countryOf.has(id) ? index.countryOf.get(id) : idSuffixCountry(id);
  if (!own) return []; // own country invalid (or no valid id suffix): not published
  out.add(own);
  for (const parent of [...out]) for (const t of TERRITORIES[parent] ?? []) out.add(t);
  return [...out].sort();
}
