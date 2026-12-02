import { describe, it, expect } from "vitest";
import { buildDeadJson } from "../src/artifacts";
import type { StateMap } from "../src/types";
import { buildHomeIndex } from "../src/home";

describe("buildDeadJson", () => {
  it("emits RAW iptv-org provider ids, sorted, only failStreak>=K", () => {
    const state: StateMap = {
      "cnn.us": { failStreak: 2, lastChecked: "", lastSeen: "" },
      "bbc.uk": { failStreak: 1, lastChecked: "", lastSeen: "" }, // below K
      "abc.au": { failStreak: 3, lastChecked: "", lastSeen: "" },
    };
    const out = buildDeadJson(state, new Date("2026-06-13T03:00:00Z"));
    expect(out.schemaVersion).toBe(1);
    expect(out.generatedAt).toBe("2026-06-13T03:00:00.000Z");
    // raw iptv-org ids (e.g. "cnn.us"), not any consumer-side composite id
    expect(out.deadProviderIDs).toEqual(["abc.au", "cnn.us"]);
  });

  const st = (fail: number, lock: number) => ({ failStreak: fail, lockStreak: lock, lastChecked: "", lastSeen: "" });
  it("lists region-locked channels with their home countries, sorted by id, never a dead one", () => {
    const state: StateMap = {
      "ZDF.de": st(0, 3), "BBCOne.uk": st(0, 4), "TwoRuns.fr": st(0, 2),
      "Both.fr": st(2, 3), "Euro.fr": st(0, 3), "NoHome.zz": st(0, 3),
    };
    const homes = buildHomeIndex(
      [{ id: "ZDF.de", country: "DE" }, { id: "BBCOne.uk", country: "UK" }, { id: "Both.fr", country: "FR" },
       { id: "Euro.fr", country: "FR" }, { id: "NoHome.zz", country: "ZZ" }, { id: "TwoRuns.fr", country: "FR" }],
      [{ channel: "BBCOne.uk", broadcast_area: ["c/UK", "c/IE"] }, { channel: "Euro.fr", broadcast_area: ["r/EUR"] }]);
    const out = buildDeadJson(state, new Date("2026-12-02T03:00:00Z"), undefined, homes);
    expect(out.deadProviderIDs).toEqual(["Both.fr"]);
    expect(out.regionLockedProviderIDs).toEqual([
      { id: "BBCOne.uk", countries: ["GB", "GG", "GI", "IE", "IM", "JE"] },
      { id: "ZDF.de", countries: ["DE"] },
    ]);
    expect(out.schemaVersion).toBe(1);
  });
  it("without a home index the key is absent", () => {
    const out = buildDeadJson({ "ZDF.de": st(0, 3) }, new Date());
    expect("regionLockedProviderIDs" in out).toBe(false);
  });
  it("skips a channel homed in the probe vantage country", () => {
    const homes = buildHomeIndex(
      [{ id: "A.us", country: "US" }, { id: "B.ca", country: "CA" }],
      [{ channel: "A.us", broadcast_area: ["c/CA"] }]);
    const out = buildDeadJson({ "A.us": st(0, 3), "B.ca": st(0, 3) }, new Date(), undefined, homes);
    expect(out.regionLockedProviderIDs).toEqual([{ id: "B.ca", countries: ["CA"] }]);
  });
});
