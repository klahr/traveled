import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { Trip } from "../types";
import {
  BREADTH_DAMPING,
  countryContributions,
  MAX_CD,
  MAX_DAYS,
  REGION_FACTOR,
  REGION_LEVELS,
  aggregateByCountry,
  clampCD,
  clampDays,
  clampRegionFactor,
  migrateTrips,
  rankFor,
  rebaseTrips,
  totalKRI,
  tripScore,
  tripStats,
  RANKS,
} from "./kri";

// The scoring rules in kri.ts document a set of invariants in prose — the day
// pooling being split-invariant, the envelope in countryScore being monotone,
// the breadth damping never punishing an extra country. Those properties are
// the whole reason the code is shaped the way it is, so they are asserted here
// rather than left to the comments. Where a property should hold for *any*
// travel log, it is checked with fast-check instead of hand-picked examples.

const REGION_FACTORS = REGION_LEVELS.map((l) => l.factor);

function trip(over: Partial<Trip> = {}): Trip {
  return { id: "t", code: "JP", country: "Japan", cd: 80, days: 7, regionFactor: 1.0, ...over };
}

// A generated trip. CD and days stay inside the supported bands here; the clamps
// are exercised separately with deliberately hostile input.
const arbTrip = (code?: string): fc.Arbitrary<Trip> =>
  fc.record({
    id: fc.string({ minLength: 1, maxLength: 8 }),
    code: code ? fc.constant(code) : fc.constantFrom("JP", "US", "DK", "PK", "BR", "IN", "AU"),
    country: fc.constant("Somewhere"),
    cd: fc.double({ min: 0, max: MAX_CD, noNaN: true }),
    days: fc.integer({ min: 1, max: 4000 }),
    regionFactor: fc.constantFrom(...REGION_FACTORS),
  });

const arbLog = fc.array(arbTrip(), { maxLength: 25 });

describe("clamps", () => {
  it("pins CD into 0..MAX_CD and maps junk to 0", () => {
    expect(clampCD(50)).toBe(50);
    expect(clampCD(-10)).toBe(0);
    expect(clampCD(1e9)).toBe(MAX_CD);
    for (const junk of [NaN, Infinity, -Infinity, "80", null, undefined, {}]) {
      expect(clampCD(junk)).toBe(0);
    }
  });

  it("pins days into 1..MAX_DAYS and floors fractions", () => {
    expect(clampDays(7)).toBe(7);
    expect(clampDays(7.9)).toBe(7);
    expect(clampDays(0)).toBe(1);
    expect(clampDays(-5)).toBe(1);
    expect(clampDays(1e9)).toBe(MAX_DAYS);
    expect(clampDays(NaN)).toBe(1);
  });

  it("pins the region factor into 1.0..REGION_FACTOR", () => {
    expect(clampRegionFactor(1.2)).toBe(1.2);
    expect(clampRegionFactor(0.1)).toBe(1.0);
    expect(clampRegionFactor(99)).toBe(REGION_FACTOR);
    expect(clampRegionFactor("1.3")).toBe(1.0);
    expect(clampRegionFactor(NaN)).toBe(1.0);
  });

  // clampDays is what makes the log total: log10(days + 0.5) is negative below
  // half a day and undefined at -0.5. The clamp — not the UI — is the guard, on
  // every path including hand-edited localStorage and shared blobs.
  it("keeps the day term non-negative for any input", () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.double({ noNaN: false }), fc.integer(), fc.constant(0), fc.constant(-1e9)),
        (days) => {
          const s = tripScore(trip({ days: days as number, cd: 100, regionFactor: 1.3 }));
          expect(Number.isFinite(s)).toBe(true);
          expect(s).toBeGreaterThanOrEqual(0);
        },
      ),
    );
  });

  // No single entry may drive the total to NaN or a negative number, whatever
  // is in the store.
  it("never yields a non-finite or negative KRI from hostile input", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.string(),
            code: fc.constantFrom("JP", "US", "XX"),
            country: fc.string(),
            cd: fc.oneof(fc.double({ noNaN: false }), fc.constant(-1e12), fc.constant(1e12)),
            days: fc.oneof(fc.double({ noNaN: false }), fc.constant(-1e12), fc.constant(1e12)),
            regionFactor: fc.oneof(fc.double({ noNaN: false }), fc.constant(-5), fc.constant(1e6)),
          }),
          { maxLength: 12 },
        ),
        (raw) => {
          const kri = totalKRI(migrateTrips(raw));
          expect(Number.isFinite(kri)).toBe(true);
          expect(kri).toBeGreaterThanOrEqual(0);
        },
      ),
    );
  });
});

describe("day pooling", () => {
  // kri.ts: "All days in a country are pooled *before* the logarithm, so
  // splitting one long visit into several short ones can't inflate the score."
  it("is invariant to how a country's days are split across entries", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 500 }), { minLength: 1, maxLength: 10 }),
        fc.double({ min: 0, max: MAX_CD, noNaN: true }),
        fc.constantFrom(...REGION_FACTORS),
        (chunks, cd, rf) => {
          const total = chunks.reduce((a, b) => a + b, 0);
          const pooled = [trip({ id: "p", cd, days: total, regionFactor: rf })];
          const split = chunks.map((d, i) => trip({ id: `s${i}`, cd, days: d, regionFactor: rf }));
          expect(totalKRI(split)).toBeCloseTo(totalKRI(pooled), 9);
        },
      ),
    );
  });

  it("pools revisits into one destination", () => {
    const agg = aggregateByCountry([
      trip({ id: "a", days: 5 }),
      trip({ id: "b", days: 9 }),
      trip({ id: "c", code: "US", country: "United States", days: 3 }),
    ]);
    expect(agg).toHaveLength(2);
    const jp = agg.find((a) => a.code === "JP")!;
    expect(jp.totalDays).toBe(14);
    expect(jp.trips).toBe(2);
  });

  // Ten one-day hops to a country and one ten-day stay must be worth the same,
  // which is the anti-gaming claim the footer makes to users.
  it("makes ten one-day hops equal one ten-day stay", () => {
    const hops = Array.from({ length: 10 }, (_, i) => trip({ id: `h${i}`, days: 1 }));
    const stay = [trip({ id: "s", days: 10 })];
    expect(totalKRI(hops)).toBeCloseTo(totalKRI(stay), 9);
  });
});

describe("monotonicity", () => {
  // This is the property countryScore's envelope exists to guarantee. The plain
  // day-weighted average it replaced could *lower* a country's score when a
  // less-roaming trip was added — "I travelled more and my score fell".
  it("never lowers the KRI when a trip is added", () => {
    fc.assert(
      fc.property(arbLog, arbTrip(), (log, extra) => {
        const before = totalKRI(log);
        const after = totalKRI([...log, extra]);
        expect(after).toBeGreaterThanOrEqual(before - 1e-9);
      }),
    );
  });

  // The specific regression from the comment: a long all-over stay followed by a
  // shorter one-spot visit to the same country.
  it("does not fall when a less-roaming trip is added to the same country", () => {
    const deep = [trip({ id: "deep", days: 900, regionFactor: 1.3 })];
    const plusShallow = [...deep, trip({ id: "shallow", days: 60, regionFactor: 1.0 })];
    expect(totalKRI(plusShallow)).toBeGreaterThanOrEqual(totalKRI(deep));
  });

  it("never lowers the KRI when days are added to an existing trip", () => {
    fc.assert(
      fc.property(arbLog, fc.integer({ min: 1, max: 200 }), (log, extraDays) => {
        fc.pre(log.length > 0);
        const bumped = log.map((t, i) => (i === 0 ? { ...t, days: t.days + extraDays } : t));
        expect(totalKRI(bumped)).toBeGreaterThanOrEqual(totalKRI(log) - 1e-9);
      }),
    );
  });

  it("is monotone in CD", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 99, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (cd, bump) => {
          const lo = totalKRI([trip({ cd })]);
          const hi = totalKRI([trip({ cd: cd + bump })]);
          expect(hi).toBeGreaterThanOrEqual(lo - 1e-9);
        },
      ),
    );
  });
});

describe("the single-level case is left exactly as it was", () => {
  // kri.ts promises the envelope is a no-op for a single trip or for trips all
  // at one region level: "the envelope equals cd * log10(totalDays + 0.5) *
  // factor exactly — no rescaling of ordinary logs."
  it("equals cd * log10(totalDays + 0.5) * factor for one region level", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 300 }), { minLength: 1, maxLength: 8 }),
        fc.double({ min: 0, max: MAX_CD, noNaN: true }),
        fc.constantFrom(...REGION_FACTORS),
        (chunks, cd, rf) => {
          const log = chunks.map((d, i) => trip({ id: `t${i}`, cd, days: d, regionFactor: rf }));
          const totalDays = chunks.reduce((a, b) => a + b, 0);
          const expected = cd * Math.log10(totalDays + 0.5) * rf;
          expect(aggregateByCountry(log)[0].score).toBeCloseTo(expected, 9);
        },
      ),
    );
  });

  it("matches the documented worked example", () => {
    // CD 100, 14 days, all over: 100 * log10(14.5) * 1.3
    const s = tripScore(trip({ cd: 100, days: 14, regionFactor: 1.3 }));
    expect(s).toBeCloseTo(100 * Math.log10(14.5) * 1.3, 9);
    expect(s).toBeCloseTo(150.978, 3);
  });
});

describe("breadth damping", () => {
  it("weights the i-th country by 1 / sqrt(i)", () => {
    // Three countries with identical scores: the total must be s * (1 + 1/√2 + 1/√3).
    const log = [
      trip({ id: "a", code: "JP" }),
      trip({ id: "b", code: "US" }),
      trip({ id: "c", code: "BR" }),
    ];
    const s = tripScore(trip());
    const expected = s * (1 + 1 / Math.SQRT2 + 1 / Math.sqrt(3));
    expect(totalKRI(log)).toBeCloseTo(expected, 9);
    expect(BREADTH_DAMPING).toBe(0.5);
  });

  // Depth is explicitly untouched: a single country is always rank 1, so a deep
  // stay scores exactly what it would alone.
  it("leaves a single country undamped", () => {
    const deep = trip({ cd: 100, days: 3000, regionFactor: 1.3 });
    expect(totalKRI([deep])).toBeCloseTo(tripScore(deep), 9);
  });

  // The ~593 ceiling quoted in the RANKS comment, which is the basis for the
  // claim that one country cannot climb past Seasoned Voyager.
  it("caps a single country near the documented 593 ceiling", () => {
    const max = totalKRI([trip({ cd: MAX_CD, days: MAX_DAYS, regionFactor: REGION_FACTOR })]);
    expect(max).toBeCloseTo(593, 0);
    expect(max).toBeLessThan(RANKS.find((r) => r.label === "Global Nomad")!.min);
  });

  it("orders countries highest-score-first before damping", () => {
    // The big country must take the undamped slot regardless of log order.
    const small = trip({ id: "s", code: "DK", country: "Denmark", cd: 19, days: 3 });
    const big = trip({ id: "b", code: "PK", country: "Pakistan", cd: 100, days: 30 });
    expect(totalKRI([small, big])).toBeCloseTo(totalKRI([big, small]), 9);
    const expected = tripScore(big) + tripScore(small) / Math.SQRT2;
    expect(totalKRI([small, big])).toBeCloseTo(expected, 9);
  });
});

describe("migrateTrips", () => {
  it("derives regionFactor from the legacy multiRegion boolean", () => {
    const [a, b, c] = migrateTrips([
      { code: "JP", country: "Japan", cd: 80, days: 7, multiRegion: true },
      { code: "US", country: "United States", cd: 50, days: 7, multiRegion: false },
      { code: "DK", country: "Denmark", cd: 19, days: 7 },
    ]);
    expect(a.regionFactor).toBe(REGION_FACTOR);
    expect(b.regionFactor).toBe(1.0);
    expect(c.regionFactor).toBe(1.0);
  });

  it("drops malformed entries instead of scoring them", () => {
    const out = migrateTrips([
      null,
      "nope",
      42,
      { country: "No code" },
      { code: "JP" }, // missing country
      { code: "   " }, // blank after trim
      { code: "jp", country: "Japan", cd: 80, days: 7 },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].code).toBe("JP"); // canonicalized
  });

  it("collapses near-duplicate code spellings onto one country", () => {
    // Otherwise " us ", "us" and "US" each claim their own breadth slot.
    const out = migrateTrips([
      { code: "us", country: "United States", cd: 50, days: 5 },
      { code: " US ", country: "United States", cd: 50, days: 5 },
    ]);
    expect(out.every((t) => t.code === "US")).toBe(true);
    expect(aggregateByCountry(out)).toHaveLength(1);
  });

  // migrateTrips deliberately does NOT validate country codes: it runs before the
  // country table is fetched. rebaseTrips is the guard, and every view runs it.
  it("keeps unknown codes, leaving membership checking to rebaseTrips", () => {
    const raw = [
      { code: "JP", country: "Japan", cd: 80, days: 7 },
      { code: "ZZ", country: "Fabricated", cd: 100, days: 900 },
    ];
    expect(migrateTrips(raw)).toHaveLength(2);
    const table = new Map([["JP", { cd: 80, country: "Japan" }]]);
    expect(rebaseTrips(migrateTrips(raw), table)).toHaveLength(1);
  });

  it("returns an empty log for non-array input", () => {
    for (const junk of [null, undefined, 42, "x", {}]) {
      expect(migrateTrips(junk)).toEqual([]);
    }
  });
});

describe("rebaseTrips", () => {
  it("re-scores CD and country name onto a fresh country table", () => {
    const table = new Map([["JP", { cd: 42.5, country: "Japan" }]]);
    const [t] = rebaseTrips([trip({ cd: 80, country: "stale" })], table);
    expect(t.cd).toBe(42.5);
    expect(t.country).toBe("Japan");
    expect(t.days).toBe(7); // untouched
  });

  it("drops trips whose code names no country in the table", () => {
    const table = new Map([["JP", { cd: 42.5, country: "Japan" }]]);
    const out = rebaseTrips([trip(), trip({ id: "x", code: "ZZ" })], table);
    expect(out).toHaveLength(1);
  });
});

describe("ranks", () => {
  it("is sorted ascending with an open-ended top tier", () => {
    for (let i = 1; i < RANKS.length; i++) {
      expect(RANKS[i].min).toBeGreaterThan(RANKS[i - 1].min);
    }
    expect(RANKS[0].min).toBe(0);
  });

  it("returns the highest tier at or below the score", () => {
    expect(rankFor(0).current.label).toBe("Local Explorer");
    expect(rankFor(74).current.label).toBe("Local Explorer");
    expect(rankFor(75).current.label).toBe("Weekend Wanderer");
    expect(rankFor(150).current.label).toBe("Cultural Adventurer");
    expect(rankFor(1e9).next).toBeNull();
  });

  it("never returns a next tier below the current one", () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 5000, noNaN: true }), (kri) => {
        const { current, next } = rankFor(kri);
        expect(kri).toBeGreaterThanOrEqual(current.min);
        if (next) expect(next.min).toBeGreaterThan(current.min);
      }),
    );
  });
});

describe("tripStats", () => {
  it("counts distinct destinations, not entries", () => {
    const s = tripStats([trip({ id: "a" }), trip({ id: "b" }), trip({ id: "c", code: "US" })]);
    expect(s.countries).toBe(2);
    expect(s.totalDays).toBe(21);
  });

  it("reports the furthest trip by CD", () => {
    const s = tripStats([trip({ cd: 20 }), trip({ id: "f", code: "PK", cd: 97 })]);
    expect(s.furthest?.cd).toBe(97);
  });

  it("is empty-safe", () => {
    expect(tripStats([])).toEqual({ totalDays: 0, avgCD: 0, furthest: null, countries: 0 });
  });
});

describe("region levels", () => {
  it("spans exactly 1.0..REGION_FACTOR in ascending order", () => {
    expect(REGION_FACTORS[0]).toBe(1.0);
    expect(REGION_FACTORS[REGION_FACTORS.length - 1]).toBe(REGION_FACTOR);
    for (let i = 1; i < REGION_FACTORS.length; i++) {
      expect(REGION_FACTORS[i]).toBeGreaterThan(REGION_FACTORS[i - 1]);
    }
  });

  // The day-weighted factor is what stops a single wide-roaming day from
  // multiplying an entire country's pooled score.
  it("day-weights the region factor so one roaming day can't lift a long stay", () => {
    const agg = aggregateByCountry([
      trip({ id: "long", days: 100, regionFactor: 1.0 }),
      trip({ id: "oneDay", days: 1, regionFactor: 1.3 }),
    ]);
    expect(agg[0].factor).toBeLessThan(1.01);
    expect(agg[0].factor).toBeGreaterThan(1.0);
  });
});

describe("countryContributions", () => {
  // The whole point of exposing this: the figures shown in the impact chart must
  // be the actual addends of the KRI, so the column adds up to the score.
  it("sums exactly to the total KRI", () => {
    fc.assert(
      fc.property(arbLog, (log) => {
        fc.pre(log.length > 0);
        const sum = countryContributions(log).reduce((s, c) => s + c.contribution, 0);
        expect(sum).toBeCloseTo(totalKRI(log), 6);
      }),
    );
  });

  it("has shares summing to 1", () => {
    fc.assert(
      fc.property(arbLog, (log) => {
        fc.pre(log.length > 0);
        const rows = countryContributions(log);
        fc.pre(rows.some((r) => r.contribution > 0));
        const sum = rows.reduce((s, c) => s + c.share, 0);
        expect(sum).toBeCloseTo(1, 6);
      }),
    );
  });

  it("ranks highest-first with strictly decreasing contributions", () => {
    fc.assert(
      fc.property(arbLog, (log) => {
        const rows = countryContributions(log);
        for (let i = 1; i < rows.length; i++) {
          expect(rows[i].rank).toBe(i + 1);
          expect(rows[i].contribution).toBeLessThanOrEqual(rows[i - 1].contribution + 1e-9);
        }
      }),
    );
  });

  it("leaves a single country undamped", () => {
    const rows = countryContributions([trip()]);
    expect(rows).toHaveLength(1);
    expect(rows[0].contribution).toBeCloseTo(tripScore(trip()), 9);
    expect(rows[0].share).toBeCloseTo(1, 9);
  });

  // The concrete row that used to be inconsistent: 142.0 printed beside 38%.
  it("reports the damped value, not the standalone score", () => {
    const log = [
      trip({ id: "pk", code: "PK", country: "Pakistan", cd: 100, days: 14, regionFactor: 1.3 }),
      trip({ id: "jp", code: "JP", country: "Japan", cd: 88.8, days: 21, regionFactor: 1.2 }),
      trip({ id: "dk", code: "DK", country: "Denmark", cd: 18.9, days: 7, regionFactor: 1.0 }),
    ];
    const rows = countryContributions(log);
    const jp = rows.find((r) => r.agg.code === "JP")!;
    // Standalone score is ~142.0; as rank 2 it contributes ~142.0 / sqrt(2).
    expect(jp.agg.score).toBeCloseTo(142.0, 1);
    expect(jp.contribution).toBeCloseTo(142.0 / Math.SQRT2, 1);
    // ...and the share now matches the number shown beside it.
    expect(jp.share).toBeCloseTo(jp.contribution / totalKRI(log), 9);
  });

  it("is empty-safe", () => {
    expect(countryContributions([])).toEqual([]);
  });
});
