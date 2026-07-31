// Cultural distance runs near → mid → far across three accent colors (teal →
// brass → coral). The breakpoints below are the SINGLE source of truth for where
// the color changes: the country badge (CDReadout in SearchableSelect) and the
// globe (CultureGlobe) both tier a CD through cdTier, so a country never reads
// one color in the trip log and a different one on the map.
//
// The colors themselves live in two forms the two consumers need — CSS custom
// properties (--color-teal/-brass/-coral) for the DOM badge, and numeric RGB
// triples for the WebGL globe (which can't read CSS variables) — but the tier
// boundaries are shared here so they can't drift.
//
// The breakpoints are relative to the home country's own spread rather than
// fixed points on the global 0..100 scale. Fixed cuts sound principled and read
// badly: CD is normalized against the most dissimilar pair in the data set
// (Sweden ↔ Pakistan), so from a culturally out-of-the-way home almost the whole
// world clears any absolute "far" line — from Sweden, only 10 of 195 countries
// landed under 53, and Spain read "far" while sitting 23rd-closest on Earth. The
// number itself stays absolute (it feeds KRI, and two logs must stay
// comparable); only the coloring is re-based, so the three bands always say
// "near/mid/far *for you*" instead of collapsing to one color.
export const CD_NEAR_MAX = 30; // cd < 30 → near (teal)
export const CD_MID_MAX = 53; // 30 ≤ cd < 53 → mid (brass); cd ≥ 53 → far (coral)

export type CdTier = "near" | "mid" | "far";

// Everything derived from one home's distances to the rest of the world: where
// its color bands fall, and the distribution they were cut from. The
// distribution rides along because the absolute number needs it to mean
// anything — a badge reading 59 says nothing until you know that from this home
// it beats 88% of the planet (see cdCloserThan).
export interface CdScale {
  nearMax: number;
  midMax: number;
  // Every country's CD as seen from this home, ascending, with the home's own
  // zero dropped.
  sorted: number[];
  // For phrasing a readout as "…from Sweden". Empty when unknown.
  homeName: string;
}

// The unre-based breakpoints, used when there is no country list to derive a
// scale from (a lone CD with no distribution behind it) and as the fallback for
// a degenerate distribution.
export const ABSOLUTE_SCALE: CdScale = {
  nearMax: CD_NEAR_MAX,
  midMax: CD_MID_MAX,
  sorted: [],
  homeName: "",
};

// Where the cuts sit inside the home's spread. These are the absolute
// breakpoints expressed as fractions of the 0..100 scale, so a home whose
// distances happen to span the full scale gets exactly the old behavior.
const NEAR_FRACTION = CD_NEAR_MAX / 100;
const MID_FRACTION = CD_MID_MAX / 100;

// The far end of the spread is the 95th percentile, not the maximum. The top of
// a home's distance list is a thin tail of a few extreme cultures; anchoring on
// it would let one outlier stretch the scale and drag everything else toward
// "near". The countries past it simply clamp into far, which is where they
// belong anyway.
//
// The near end is deliberately NOT the mirror of this. The two tails aren't the
// same kind of thing: the top is a noisy tail where any single value is
// arbitrary, while the bottom is a specific fact — your closest neighbour — and
// that is exactly what "near" should be measured from. A symmetric 5th
// percentile was tried and is actively wrong: Sweden's five closest sit at
// 18.9–25.1 with nothing until 50.7, so p5 lands at 53.0, on the far side of
// that gap, discarding the very countries that define near and dragging Spain
// and Poland into it.
const SPREAD_PERCENTILE = 95;

// Smaller than this and a "distribution" is just noise — a partial or failed
// country fetch, not a real spread to re-base against.
const MIN_SAMPLES = 12;

// Linear-interpolated percentile of an ascending array.
function percentile(ascending: number[], p: number): number {
  const i = ((ascending.length - 1) * p) / 100;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return ascending[lo] + (ascending[hi] - ascending[lo]) * (i - lo);
}

// cdScale derives a home's bands from the cultural distances of every country as
// measured from that home — i.e. the `cd` field of a /api/countries response.
// The home itself sits at distance 0 from itself and is dropped: it is not a
// place you can travel to, and leaving it in would peg the near end of every
// home's spread at 0 and undo the re-basing.
//
// Returns ABSOLUTE_SCALE when there is nothing meaningful to derive from, so
// callers can always pass the result straight to cdTier.
export function cdScale(cds: number[], homeName = ""): CdScale {
  const sorted = cds.filter((cd) => Number.isFinite(cd) && cd > 0).sort((a, b) => a - b);
  if (sorted.length < MIN_SAMPLES) return ABSOLUTE_SCALE;

  const lo = sorted[0];
  const hi = percentile(sorted, SPREAD_PERCENTILE);
  const spread = hi - lo;
  if (spread <= 0) return ABSOLUTE_SCALE;

  return {
    nearMax: lo + spread * NEAR_FRACTION,
    midMax: lo + spread * MID_FRACTION,
    sorted,
    homeName,
  };
}

export function cdTier(cd: number, scale: CdScale = ABSOLUTE_SCALE): CdTier {
  if (cd < scale.nearMax) return "near";
  if (cd < scale.midMax) return "mid";
  return "far";
}

// cdCloserThan is the share of the world (0..1) that sits farther from this home
// than the given CD — the sentence-ready version of the raw number. Returns null
// when there is no distribution to rank against.
//
// Ties count as farther, so the closest country reads as beating everything else
// rather than everything-but-itself, and a country tied with three others isn't
// penalised for the company.
export function cdCloserThan(cd: number, scale: CdScale): number | null {
  const n = scale.sorted.length;
  if (n === 0) return null;
  let farther = 0;
  for (const other of scale.sorted) if (other > cd) farther++;
  return farther / n;
}
