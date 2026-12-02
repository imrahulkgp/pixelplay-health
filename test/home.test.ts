import { describe, it, expect } from "vitest";
import { ISO_3166_ALPHA2 } from "../src/iso3166";
import { toIsoAlpha2, countryFromBroadcastArea, buildHomeIndex, homeCountriesFor } from "../src/home";

describe("home countries", () => {
  it("the ISO set is the 249 assigned codes", () => {
    expect(ISO_3166_ALPHA2.size).toBe(249);
    expect(ISO_3166_ALPHA2.has("GB")).toBe(true);
    for (const c of ["UK", "XK", "EU", "ZZ"]) expect(ISO_3166_ALPHA2.has(c)).toBe(false);
  });
  it("UK becomes GB", () => {
    expect(toIsoAlpha2("UK")).toBe("GB");
    expect(toIsoAlpha2(" uk ")).toBe("GB");
    const idx = buildHomeIndex([{ id: "BBCOne.uk", country: "UK" }], [{ channel: "BBCOne.uk", broadcast_area: ["c/UK"] }]);
    expect(homeCountriesFor("BBCOne.uk", idx)).toEqual(["GB", "GG", "GI", "IM", "JE"]);
  });
  it("invalid codes are dropped", () => {
    expect(toIsoAlpha2("XK")).toBeNull();
    expect(toIsoAlpha2("")).toBeNull();
    expect(toIsoAlpha2(null)).toBeNull();
    expect(homeCountriesFor("Kosovo.xk", buildHomeIndex([{ id: "Kosovo.xk", country: "XK" }], []))).toEqual([]);
  });
  it("feed areas add countries: c/, s/, ct/", () => {
    const idx = buildHomeIndex([{ id: "BBCOne.uk", country: "UK" }],
      [{ channel: "BBCOne.uk", broadcast_area: ["c/IE", "s/GB-SCT", "ct/GBLON"] }]);
    expect(homeCountriesFor("BBCOne.uk", idx)).toEqual(["GB", "GG", "GI", "IE", "IM", "JE"]);
  });
  it("sorted and de-duplicated", () => {
    const idx = buildHomeIndex([{ id: "A.us", country: "US" }],
      [{ channel: "A.us", broadcast_area: ["c/US", "ct/USNYC", "s/US-CA", "c/CA"] }]);
    expect(homeCountriesFor("A.us", idx)).toEqual(["CA", "US"]);
  });
  it("a regional feed means not published", () => {
    const idx = buildHomeIndex([{ id: "A.fr", country: "FR" }], [{ channel: "A.fr", broadcast_area: ["c/FR", "r/EUR"] }]);
    expect(homeCountriesFor("A.fr", idx)).toEqual([]);
    expect(countryFromBroadcastArea("r/EUR")).toBe("WIDE");
  });
  it("an unknown area prefix means not published", () => {
    const idx = buildHomeIndex([{ id: "A.fr", country: "FR" }], [{ channel: "A.fr", broadcast_area: ["x/ABC"] }]);
    expect(homeCountriesFor("A.fr", idx)).toEqual([]);
  });
  it("the id suffix is used only when channels.json has no country", () => {
    const idx = buildHomeIndex([{ id: "Foo.uk", country: null }, { id: "Bar.uk", country: "US" }], []);
    expect(homeCountriesFor("Foo.uk", idx)).toEqual(["GB", "GG", "GI", "IM", "JE"]);
    expect(homeCountriesFor("Bar.uk", idx)).toEqual(["US"]);
    expect(homeCountriesFor("Baz.de", idx)).toEqual(["DE"]);
  });
  it("lowercase areas are accepted", () => {
    const idx = buildHomeIndex([{ id: "A.gb", country: "GB" }], [{ channel: "A.gb", broadcast_area: ["c/gb"] }]);
    expect(homeCountriesFor("A.gb", idx)).toEqual(["GB", "GG", "GI", "IM", "JE"]);
  });
  it("invalid area codes give null, not WIDE", () => {
    expect(countryFromBroadcastArea("c/XK")).toBeNull();
    expect(countryFromBroadcastArea("ct/USNYC")).toBe("US");
  });
  it("does not publish a channel whose own country is invalid", () => {
    const idx = buildHomeIndex([{ id: "TVArta.xk", country: "XK" }],
      [{ channel: "TVArta.xk", broadcast_area: ["c/RS", "c/XK"] }]);
    expect(homeCountriesFor("TVArta.xk", idx)).toEqual([]);
    const own = buildHomeIndex([{ id: "TVArta.xk", country: "XK" }], [{ channel: "TVArta.xk", broadcast_area: ["c/RS"] }]);
    expect(homeCountriesFor("TVArta.xk", own)).toEqual([]);
    expect(homeCountriesFor("Nope.xk", buildHomeIndex([], []))).toEqual([]);
  });
  it("an invalid code under a known area prefix blocks publication", () => {
    for (const a of ["c/XK", "s/XK-01", "ct/XKPRN"]) {
      const idx = buildHomeIndex([{ id: "A.rs", country: "RS" }], [{ channel: "A.rs", broadcast_area: ["c/RS", a] }]);
      expect(homeCountriesFor("A.rs", idx)).toEqual([]);
    }
  });
  it("buildHomeIndex skips null or malformed entries", () => {
    const idx = buildHomeIndex([null as any, { id: "A.us", country: "US" }, {} as any], [null as any]);
    expect(homeCountriesFor("A.us", idx)).toEqual(["US"]);
  });
  it("dependent territories count as home when the parent is a home country", () => {
    const fr = homeCountriesFor("A.fr", buildHomeIndex([{ id: "A.fr", country: "FR" }], []));
    expect(fr).toEqual(["BL", "FR", "GF", "GP", "MF", "MQ", "NC", "PF", "PM", "RE", "WF", "YT"]);
    const multi = homeCountriesFor("B.de", buildHomeIndex([{ id: "B.de", country: "DE" }], [{ channel: "B.de", broadcast_area: ["c/NL", "c/NO"] }]));
    expect(multi).toEqual(["AW", "BQ", "CW", "DE", "NL", "NO", "SJ", "SX"]);
    expect(homeCountriesFor("C.de", buildHomeIndex([{ id: "C.de", country: "DE" }], []))).toEqual(["DE"]);
  });
});
