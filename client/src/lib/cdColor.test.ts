import { describe, expect, it } from "vitest";
import { ABSOLUTE_SCALE, cdCloserThan, cdScale, cdTier } from "./cdColor";
// The server copy is the canonical data set (see countryPoints.test.ts). The
// distances below are recomputed from it rather than hard-coded, so a data edit
// that moves a country shows up here as a tier change instead of silently
// invalidating the expectations.
import dimensions from "../../../server/cultural_dimensions.json";

const DIMS = ["pdi", "idv", "mas", "uai", "lto", "ind", "sec", "exp"] as const;
type Row = Record<(typeof DIMS)[number], number> & { country: string };
const DATA = dimensions as unknown as Record<string, Row>;
const CODES = Object.keys(DATA);

const vec = (code: string) => DIMS.map((d) => DATA[code][d]);

function euclid(a: number[], b: number[]): number {
  return Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0));
}

// The normalizer the server uses: the largest distance between any two
// countries in the set (see maxPairwiseDistance in server/main.go).
const maxPairwise = (() => {
  let max = 0;
  for (let i = 0; i < CODES.length; i++) {
    for (let j = i + 1; j < CODES.length; j++) {
      max = Math.max(max, euclid(vec(CODES[i]), vec(CODES[j])));
    }
  }
  return max;
})();

// cdsFrom mirrors /api/countries for one home: every country's CD, home
// included at 0, rounded to one decimal exactly as the server rounds.
function cdsFrom(home: string): Map<string, number> {
  const h = vec(home);
  return new Map(CODES.map((c) => [c, Math.round((euclid(h, vec(c)) / maxPairwise) * 1000) / 10]));
}

function tiersFrom(home: string) {
  const cds = cdsFrom(home);
  const scale = cdScale([...cds.values()]);
  return { scale, tier: (code: string) => cdTier(cds.get(code)!, scale) };
}

describe("cdScale", () => {
  it("falls back to the absolute breakpoints without a real distribution", () => {
    expect(cdScale([])).toEqual(ABSOLUTE_SCALE);
    expect(cdScale([12, 40, 80])).toEqual(ABSOLUTE_SCALE);
  });

  it("falls back when every distance is identical", () => {
    expect(cdScale(Array(50).fill(40))).toEqual(ABSOLUTE_SCALE);
  });

  it("ignores the home country's own zero distance", () => {
    const spread = Array.from({ length: 40 }, (_, i) => 20 + i);
    expect(cdScale([0, ...spread])).toEqual(cdScale(spread));
  });

  it("ignores non-finite values rather than poisoning the spread", () => {
    const spread = Array.from({ length: 40 }, (_, i) => 20 + i);
    expect(cdScale([NaN, Infinity, ...spread])).toEqual(cdScale(spread));
  });

  it("stays near the absolute breakpoints for a home spanning the full scale", () => {
    // 0.5 .. 100 in 200 steps. A home with a neighbour at ~0 and a top end at
    // ~100 has nothing to re-base, so the cuts land back on roughly 30 / 53 —
    // a little inside them, because the far anchor is the 95th percentile
    // rather than the maximum.
    const full = Array.from({ length: 200 }, (_, i) => ((i + 1) / 200) * 100);
    const scale = cdScale(full);
    expect(Math.abs(scale.nearMax - ABSOLUTE_SCALE.nearMax)).toBeLessThan(1.5);
    expect(Math.abs(scale.midMax - ABSOLUTE_SCALE.midMax)).toBeLessThan(2.5);
  });

  it("anchors the far end on the 95th percentile, not a lone outlier", () => {
    const base = Array.from({ length: 100 }, () => 50);
    base[0] = 10;
    const withOutlier = cdScale([...base, 100]);
    const withoutOutlier = cdScale(base.concat(50));
    // One extreme value in a 101-long tail must not drag the cuts with it.
    expect(withOutlier.midMax).toBeCloseTo(withoutOutlier.midMax, 5);
  });

  it("keeps near below mid for every home in the data set", () => {
    for (const home of CODES) {
      const scale = cdScale([...cdsFrom(home).values()]);
      expect(scale.nearMax, home).toBeLessThan(scale.midMax);
    }
  });
});

describe("home-relative tiers", () => {
  // The bug that motivated re-basing: CD is normalized against the most
  // dissimilar pair on record, which is Sweden ↔ Pakistan. From Sweden that put
  // 185 of 195 countries past the absolute far line — Spain among them, despite
  // being the 23rd-closest country on Earth to Sweden.
  it("reads Spain as mid from Sweden, not far", () => {
    const { tier } = tiersFrom("SE");
    expect(tier("ES")).toBe("mid");
  });

  it("still reads the Nordics as near and the far end as far from Sweden", () => {
    const { tier } = tiersFrom("SE");
    expect(tier("DK")).toBe("near");
    expect(tier("NO")).toBe("near");
    expect(tier("JP")).toBe("far");
    expect(tier("PK")).toBe("far");
  });

  it("re-bases with the home: Denmark is near from Sweden and far from Brazil", () => {
    expect(tiersFrom("SE").tier("DK")).toBe("near");
    expect(tiersFrom("BR").tier("DK")).toBe("far");
  });

  it("never collapses the world into a single tier, whatever the home", () => {
    for (const home of CODES) {
      const { tier } = tiersFrom(home);
      const used = new Set(CODES.filter((c) => c !== home).map(tier));
      expect(used, home).toEqual(new Set(["near", "mid", "far"]));
    }
  });
});

describe("cdCloserThan", () => {
  const scale = cdScale([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]);

  it("has no answer without a distribution", () => {
    expect(cdCloserThan(50, ABSOLUTE_SCALE)).toBeNull();
  });

  it("ranks a distance against the rest of the world", () => {
    expect(cdCloserThan(10, scale)).toBeCloseTo(11 / 12); // nothing but itself is closer
    expect(cdCloserThan(60, scale)).toBeCloseTo(6 / 12);
    expect(cdCloserThan(120, scale)).toBe(0); // nowhere is farther
  });

  it("counts ties as farther, so a cluster doesn't punish its members", () => {
    const tied = cdScale(Array(20).fill(40).concat(Array(20).fill(80)));
    expect(cdCloserThan(40, tied)).toBeCloseTo(0.5);
  });

  it("puts Spain ahead of most of the world as seen from Sweden", () => {
    const cds = cdsFrom("SE");
    const share = cdCloserThan(cds.get("ES")!, cdScale([...cds.values()]))!;
    // 23rd-closest of 195 — the fact the absolute 59 hides.
    expect(share).toBeGreaterThan(0.85);
    expect(share).toBeLessThan(0.92);
  });
});
