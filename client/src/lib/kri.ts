import type { Trip } from "../types";

export const REGION_FACTOR = 1.3;

// Upper bound on the days a single trip can contribute. Roughly a human
// lifetime (100 years) — comfortably above any real travel, but it stops a
// single absurd entry (typed directly or injected into localStorage) from
// inflating the log term without limit.
export const MAX_DAYS = 36500;

// clampDays normalizes a raw day count into the supported 1..MAX_DAYS range.
export function clampDays(days: number): number {
  if (!Number.isFinite(days)) return 1;
  return Math.min(MAX_DAYS, Math.max(1, Math.floor(days)));
}

// A country's contribution, computed from ALL trips to that country pooled
// together. Days are summed *before* the logarithm so that splitting one long
// visit into several short ones can't inflate the score — the index is
// invariant to how a country's days are broken up across log entries.
export interface CountryAgg {
  code: string;
  country: string;
  cd: number;
  // Number of log entries pooled into this country.
  trips: number;
  totalDays: number;
  // Of totalDays, how many belonged to multi-region trips. The region bonus is
  // applied in proportion to this, so it can never lift days it didn't cover.
  multiRegionDays: number;
  multiRegion: boolean;
  // Effective region multiplier in [1.0 .. REGION_FACTOR], day-weighted.
  factor: number;
  score: number;
}

// Country Score = CD * log10(total days in country + 1) * region factor.
//
// The region factor is day-weighted: it scales from 1.0 up to REGION_FACTOR by
// the share of the country's days that were spent on multi-region trips. A
// single one-day multi-region visit can no longer multiply the whole country's
// pooled score — it only lifts its own slice of the days. Like the day pooling
// above, this stays invariant to how visits are split.
export function aggregateByCountry(trips: Trip[]): CountryAgg[] {
  const byCode = new Map<string, CountryAgg>();
  for (const t of trips) {
    const days = clampDays(t.days);
    const cur = byCode.get(t.code);
    if (cur) {
      cur.trips += 1;
      cur.totalDays += days;
      if (t.multiRegion) cur.multiRegionDays += days;
    } else {
      byCode.set(t.code, {
        code: t.code,
        country: t.country,
        cd: t.cd,
        trips: 1,
        totalDays: days,
        multiRegionDays: t.multiRegion ? days : 0,
        multiRegion: t.multiRegion,
        factor: 1.0,
        score: 0,
      });
    }
  }
  const aggs = [...byCode.values()];
  for (const a of aggs) {
    a.multiRegion = a.multiRegionDays > 0;
    const frac = a.totalDays > 0 ? a.multiRegionDays / a.totalDays : 0;
    a.factor = 1.0 + (REGION_FACTOR - 1.0) * frac;
    a.score = a.cd * Math.log10(a.totalDays + 1) * a.factor;
  }
  return aggs;
}

// Total KRI = sum of per-country scores.
export function totalKRI(trips: Trip[]): number {
  return aggregateByCountry(trips).reduce((sum, a) => sum + a.score, 0);
}

// A single trip's standalone score: what it would be worth on its own, using
// only its own days. This makes per-trip values directly comparable (two 7-day
// trips read the same regardless of what else was logged to their countries).
//
// Note: because days are pooled *before* the concave log when computing the
// KRI, standalone trip scores do NOT sum to a country's pooled score or to the
// total KRI — that pooled/summed view lives in the Trip impact chart. This
// value answers "how big was this one trip," not "its share of the total."
export function tripScore(trip: Trip): number {
  const factor = trip.multiRegion ? REGION_FACTOR : 1.0;
  return trip.cd * Math.log10(clampDays(trip.days) + 1) * factor;
}

export interface Rank {
  label: string;
  min: number;
  blurb: string;
}

// Gamified rank tiers, ascending. The last tier is open-ended. Thresholds track
// the cultural-distance scale: when CD was renormalized against the empirical
// maximum distance (the most dissimilar real pair now reads ~100 instead of
// ~54), every CD — and therefore every KRI — grew by ~1.846×, so these were
// scaled by the same factor. A given set of trips lands in the same rank as
// before; only the scale changed, not the standings.
export const RANKS: Rank[] = [
  { label: "Local Explorer", min: 0, blurb: "Close to home, senses tuned." },
  { label: "Cultural Adventurer", min: 124, blurb: "Venturing past the familiar." },
  { label: "Global Nomad", min: 615, blurb: "At ease across many worlds." },
  { label: "Cosmopolitan Guru", min: 1537, blurb: "Everywhere is somewhere you know." },
];

export function rankFor(kri: number): { current: Rank; next: Rank | null; index: number } {
  let index = 0;
  for (let i = 0; i < RANKS.length; i++) {
    if (kri >= RANKS[i].min) index = i;
  }
  return {
    current: RANKS[index],
    next: index < RANKS.length - 1 ? RANKS[index + 1] : null,
    index,
  };
}

export interface TripStats {
  totalDays: number;
  avgCD: number;
  furthest: Trip | null;
}

export function tripStats(trips: Trip[]): TripStats {
  if (trips.length === 0) {
    return { totalDays: 0, avgCD: 0, furthest: null };
  }
  const totalDays = trips.reduce((s, t) => s + t.days, 0);
  const avgCD = trips.reduce((s, t) => s + t.cd, 0) / trips.length;
  const furthest = trips.reduce((a, b) => (b.cd > a.cd ? b : a));
  return { totalDays, avgCD, furthest };
}
