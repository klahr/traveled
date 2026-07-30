import type { Trip } from "../types";

export const REGION_FACTOR = 1.3;

// How widely a trip roamed, as a graded self-report. Each level maps to a
// multiplier in [1.0 .. REGION_FACTOR]; the picker in TripForm and the badges
// in the trip log / impact chart all read from this single list, so labels and
// factors stay in sync. Kept coarse on purpose — logging should stay casual.
export interface RegionLevel {
  factor: number;
  label: string;
  hint: string;
}
export const REGION_LEVELS: RegionLevel[] = [
  { factor: 1.0, label: "One spot", hint: "A single city or base" },
  { factor: 1.1, label: "One region", hint: "Around one area" },
  { factor: 1.2, label: "A few regions", hint: "Several areas" },
  { factor: 1.3, label: "All over", hint: "Across the country" },
];

// clampRegionFactor keeps a stored/entered region factor inside the supported
// band. Anything outside [1.0, REGION_FACTOR] (a bad localStorage edit, a stale
// value) is pulled back in; non-numbers default to 1.0 (no bonus).
export function clampRegionFactor(f: unknown): number {
  if (typeof f !== "number" || !Number.isFinite(f)) return 1.0;
  return Math.min(REGION_FACTOR, Math.max(1.0, f));
}

// migrateTrips normalizes trips arriving from any source (localStorage, an
// account, a shared link) into the current shape. It fills `regionFactor`,
// deriving it from the legacy boolean `multiRegion` when a stored trip predates
// the graded picker (true -> 1.3, absent/false -> 1.0). Malformed entries are
// dropped rather than allowed to poison the score.
//
// The `code` is canonicalized (trimmed + upper-cased) so that near-duplicate
// spellings — "US", "us", " US " — collapse onto one country instead of each
// claiming its own breadth slot. Real country codes are already upper-case ISO
// codes, so this is a no-op for legitimate data and only defuses codes crafted
// (in a hand-edited store or an opaque share/compare blob) to split a single
// country across many slots.
//
// It does NOT check that a code names a real country: this runs before the
// country table has been fetched, so it has nothing to check against. That guard
// is rebaseTrips, which every view now runs (see there). This function used to
// take an optional `validCodes` set for the purpose, but no call site was ever in
// a position to supply one, so it was dead weight that read like protection.
export function migrateTrips(raw: unknown): Trip[] {
  if (!Array.isArray(raw)) return [];
  const out: Trip[] = [];
  for (const t of raw) {
    if (!t || typeof t !== "object") continue;
    const r = t as Record<string, unknown>;
    if (typeof r.code !== "string" || typeof r.country !== "string") continue;
    const code = r.code.trim().toUpperCase();
    if (!code) continue;
    const regionFactor =
      typeof r.regionFactor === "number"
        ? clampRegionFactor(r.regionFactor)
        : r.multiRegion === true
          ? REGION_FACTOR
          : 1.0;
    out.push({
      id: typeof r.id === "string" ? r.id : `${code}-${out.length}`,
      code,
      country: r.country,
      cd: clampCD(r.cd),
      days: clampDays(typeof r.days === "number" ? r.days : 1),
      regionFactor,
    });
  }
  return out;
}

// The supported range for a country's cultural distance. The server scales CD
// into a clean 0..100 band (0 = basically home, 100 = the most dissimilar pair
// on record), so a value outside it can only come from a corrupted store or a
// crafted share/compare blob (the server treats the state blob as opaque). CD
// is the one scoring input with no server-side floor/ceiling on the way in, so
// it is sanitized here alongside the others.
export const MAX_CD = 100;

// clampCD normalizes a raw cultural distance into the supported 0..MAX_CD range.
// Non-numbers and non-finite values (NaN, ±Infinity) default to 0 — scoring
// nothing rather than poisoning the whole KRI. Symmetric with clampDays and
// clampRegionFactor: all three scoring inputs are pinned to a sane band before
// they can reach the score math, so no single entry can drive the total to
// NaN, a negative number, or an absurd height.
export function clampCD(cd: unknown): number {
  if (typeof cd !== "number" || !Number.isFinite(cd)) return 0;
  return Math.min(MAX_CD, Math.max(0, cd));
}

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

// rebaseTrips re-scores each trip's CD and country name against a freshly
// fetched country table, and DROPS any trip whose code names no country in it.
// Legitimate trip codes always resolve (they came from this same list); an
// unresolved code can only be a fabricated or stale entry from a hand-edited
// store or a crafted share/compare blob, so it is pruned rather than scored.
// Shared by the dashboard (App) and the head-to-head Compare view, which both
// re-base a log onto a fetched country set (the user's home, or the centroid).
export function rebaseTrips(
  trips: Trip[],
  cdByCode: Map<string, { cd: number; country: string }>,
): Trip[] {
  return trips.flatMap((t) => {
    const c = cdByCode.get(t.code);
    return c ? [{ ...t, cd: c.cd, country: c.country }] : [];
  });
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
  // Effective region multiplier in [1.0 .. REGION_FACTOR]: the day-weighted
  // average of the pooled trips' region factors, so each trip's roaming bonus
  // only lifts the days it actually covered.
  factor: number;
  score: number;
}

// Country Score = CD * log10(total days in country + 0.5) * region factor.
//
// The 0.5 offset (rather than +1) keeps the day curve concave but pulls the
// very short end down: a single pooled day is worth ~0.18 instead of ~0.30,
// roughly a fifth of a week rather than a third — a shallow but honest taste,
// so drive-by day stamps no longer read almost as rich as a real visit.
//
// The region factor is day-weighted: a country's factor is the average of its
// trips' region factors weighted by each trip's days. A single one-day "all
// over" visit can no longer multiply the whole country's pooled score — it only
// lifts its own slice of the days. Like the day pooling above, this stays
// invariant to how visits are split.
//
// The `factor` reported here is that plain day-weighted average (it's what the
// badges and impact chart show). The *score*, though, uses countryScore below,
// which takes a monotone envelope over the trips rather than the raw average —
// see there for why. For a single trip, or trips all at one region level, the
// two coincide exactly, so the common case is unchanged.
export function aggregateByCountry(trips: Trip[]): CountryAgg[] {
  // Accumulate per country: the day-weighted factor numerator (wf =
  // Σ days×regionFactor) for the reported average, plus each trip's (days, rf)
  // so countryScore can take its envelope.
  type Acc = Omit<CountryAgg, "factor" | "score"> & {
    wf: number;
    parts: { days: number; rf: number }[];
  };
  const byCode = new Map<string, Acc>();
  for (const t of trips) {
    const days = clampDays(t.days);
    const rf = clampRegionFactor(t.regionFactor);
    const cur = byCode.get(t.code);
    if (cur) {
      cur.trips += 1;
      cur.totalDays += days;
      cur.wf += days * rf;
      cur.parts.push({ days, rf });
    } else {
      byCode.set(t.code, {
        code: t.code,
        country: t.country,
        cd: clampCD(t.cd),
        trips: 1,
        totalDays: days,
        wf: days * rf,
        parts: [{ days, rf }],
      });
    }
  }
  const aggs: CountryAgg[] = [];
  for (const a of byCode.values()) {
    aggs.push({
      code: a.code,
      country: a.country,
      cd: a.cd,
      trips: a.trips,
      totalDays: a.totalDays,
      factor: a.totalDays > 0 ? a.wf / a.totalDays : 1.0,
      score: countryScore(a.cd, a.parts),
    });
  }
  return aggs;
}

// countryScore pools a country's trips into a single score, but as a *monotone
// envelope* rather than one flat day-weighted average. It considers the trips
// in order of decreasing roaming and returns the best score reachable by any
// leading slice — the roamiest trip alone, the two roamiest pooled, and so on
// up to all of them — so a country is always worth at least what its roamier
// trips already earned.
//
// Why: with a plain day-weighted factor, logging an *additional* real trip that
// happened to roam less (e.g. adding "60 days, one spot" to a country logged as
// "900 days, all over") could pull the averaged factor down faster than the
// extra days lifted the log term, so the country — and the whole KRI — dropped.
// "I travelled more and my score fell" is a bad surprise for a vanity index.
// The envelope removes it: the totals are now monotonic under adding any trip.
//
// It preserves everything the day-weighted average was built for. For a single
// trip, or trips all at one region level, every slice shares the same factor
// and the full pool has the most days, so the envelope equals
// cd * log10(totalDays + 0.5) * factor exactly — no rescaling of ordinary logs.
// It only ever *raises* mixed-roaming countries, and only modestly. It stays
// invariant to how a country's days are split across entries (the slice
// boundaries fall on region levels, not on log-entry boundaries), matching the
// day-pooling invariance above.
function countryScore(cd: number, parts: { days: number; rf: number }[]): number {
  const sorted = [...parts].sort((a, b) => b.rf - a.rf);
  let days = 0;
  let wf = 0;
  let best = 0;
  for (const p of sorted) {
    days += p.days;
    wf += p.days * p.rf;
    best = Math.max(best, cd * Math.log10(days + 0.5) * (wf / days));
  }
  return best;
}

// Total KRI = breadth-dampened sum of per-country scores. The per-country
// scores are ranked highest-first and the i-th is weighted by 1/sqrt(i): the
// top country counts in full, the second ~0.71×, the third ~0.58×, and so on.
//
// This gives each *additional* country diminishing marginal value without
// touching *depth*: a single country is always rank 1 (weight 1), so a deep,
// long stay is scored exactly as it would be alone, and the sum is monotonic —
// visiting one more country can only raise the total.
//
// Note what this does NOT do: it does not cap breadth. The weights 1/sqrt(i)
// sum like ~2*sqrt(N), which grows without bound, so the score keeps climbing
// as countries are added — just more slowly each time. Broad travel is rewarded
// accordingly, and with enough countries a collection of shallow visits will
// outscore a single deep stay (whose lone-country ceiling is ~593). The damping
// slows the stamp-collector; it does not stop them. If capping breadth is ever
// wanted, this exponent must exceed 1 (see the scenario notes in the repo).
export const BREADTH_DAMPING = 0.5;

export function totalKRI(trips: Trip[]): number {
  const scores = aggregateByCountry(trips)
    .map((a) => a.score)
    .sort((a, b) => b - a);
  return scores.reduce((sum, s, i) => sum + s / Math.pow(i + 1, BREADTH_DAMPING), 0);
}

// A country's actual contribution to the KRI: its pooled score after the
// breadth damping for its rank. These are the addends of totalKRI, so they sum
// to it exactly — which is what makes them the honest number to show a user
// asking "how much did this destination give me?".
//
// The undamped `score` is a country's standalone worth and is what the trip log
// reports per entry. Mixing the two in one row is what the impact chart used to
// do: it printed the undamped score beside a percentage computed from the damped
// contribution, so a row could read "142.0" next to "38%" when 142/261 is 54%.
// Anything presenting a share of the total should use `contribution` for the
// value, the bar, and the percentage alike.
export interface CountryContribution {
  agg: CountryAgg;
  // Breadth rank, 1-based: 1 is the highest-scoring country.
  rank: number;
  contribution: number;
  // Fraction of the total KRI, 0..1. Zero when the total is zero.
  share: number;
}

export function countryContributions(trips: Trip[]): CountryContribution[] {
  const ranked = aggregateByCountry(trips).sort((a, b) => b.score - a.score);
  const contributions = ranked.map(
    (a, i) => a.score / Math.pow(i + 1, BREADTH_DAMPING),
  );
  const total = contributions.reduce((s, c) => s + c, 0);
  return ranked.map((agg, i) => ({
    agg,
    rank: i + 1,
    contribution: contributions[i],
    share: total > 0 ? contributions[i] / total : 0,
  }));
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
  const factor = clampRegionFactor(trip.regionFactor);
  return clampCD(trip.cd) * Math.log10(clampDays(trip.days) + 0.5) * factor;
}

export interface Rank {
  label: string;
  min: number;
  blurb: string;
}

// Gamified rank tiers, ascending. The last tier is open-ended. Thresholds are
// calibrated for the breadth-dampened total (see totalKRI). Because that total
// grows with breadth without a cap (the damping only slows it), the upper tiers
// are driven mainly by *breadth* — reaching many distinct cultures — with depth
// as a secondary lift. A single country, however deep, tops out at ~593 and so
// cannot on its own climb past Seasoned Voyager; the higher tiers require genuine
// breadth. As a rough guide against a Swedish home: Weekend Wanderer ~ a first
// trip or two beyond the neighbourhood, Cultural Adventurer ~ a couple of real
// long-haul trips, Seasoned Voyager ~ a handful of far countries, Global
// Nomad ~ a dozen distant countries or deep multi-country travel, Cosmopolitan
// Guru and Boundless Wayfarer ~ scores of countries across a very broad log.
//
// The sub-150 Weekend Wanderer tier exists so the *casual* traveler isn't
// pinned in the bottom rung alongside someone who has logged nothing: a first
// real trip beyond the neighbourhood, a short interrail, or a favourite country
// revisited a few times all clear it (each ~75-120 from a Swedish home), while
// a couple of city breaks close to home (~50) still read as Local Explorer.
// It sits entirely below 150, so no threshold at or above Cultural Adventurer
// moves and no existing user's rank drops.
//
// These thresholds are inherently home-relative. CD is measured from the user's
// chosen home, and homes vary enormously in how culturally isolated they are —
// Sweden (the default) is in fact the single most isolated country in the data
// set (mean CD ~80), so the SAME itinerary scored from a culturally central home
// reads far lower (measured spread up to ~3.6x, enough to cross a rank). The
// tiers are tuned for the default home and are not comparable across homes; a
// user could also nudge their own KRI up by choosing a home far from their
// destinations. This is accepted, not a defect: KRI is a self-only vanity index
// with no cross-user leaderboard, and "distance from *your* home" is the app's
// premise. The head-to-head Compare view, where home-independence actually
// matters, already neutralizes it via the cultural-centroid basis (see
// server centroidHome / CompareView COMPARE_BASIS). Do NOT rebase the dashboard
// onto the centroid or retune these tiers without an explicit request — it would
// lower every existing user's number for no gain on a personal score.
export const RANKS: Rank[] = [
  { label: "Local Explorer", min: 0, blurb: "Close to home, senses tuned." },
  { label: "Weekend Wanderer", min: 75, blurb: "First real stamps in the passport." },
  { label: "Cultural Adventurer", min: 150, blurb: "Venturing past the familiar." },
  { label: "Seasoned Voyager", min: 450, blurb: "Comfortable well beyond your borders." },
  { label: "Global Nomad", min: 850, blurb: "At ease across many worlds." },
  { label: "Cosmopolitan Guru", min: 1400, blurb: "Everywhere is somewhere you know." },
  { label: "Boundless Wayfarer", min: 2100, blurb: "Few corners of the map remain." },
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
  countries: number;
}

export function tripStats(trips: Trip[]): TripStats {
  if (trips.length === 0) {
    return { totalDays: 0, avgCD: 0, furthest: null, countries: 0 };
  }
  const totalDays = trips.reduce((s, t) => s + clampDays(t.days), 0);
  const avgCD = trips.reduce((s, t) => s + clampCD(t.cd), 0) / trips.length;
  const furthest = trips.reduce((a, b) => (clampCD(b.cd) > clampCD(a.cd) ? b : a));
  // Distinct destinations — trips can repeat a country, so count unique codes.
  const countries = new Set(trips.map((t) => t.code)).size;
  return { totalDays, avgCD, furthest, countries };
}
