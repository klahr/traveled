// Cultural distance runs near → mid → far across three accent colors (teal →
// brass → coral). The two breakpoints below are the SINGLE source of truth for
// where the color changes: the country badge (CDReadout in SearchableSelect) and
// the globe (CultureGlobe) both tier a CD through cdTier, so a country never
// reads one color in the trip log and a different one on the map.
//
// The colors themselves live in two forms the two consumers need — CSS custom
// properties (--color-teal/-brass/-coral) for the DOM badge, and numeric RGB
// triples for the WebGL globe (which can't read CSS variables) — but the tier
// boundaries are shared here so they can't drift.
export const CD_NEAR_MAX = 30; // cd < 30 → near (teal)
export const CD_MID_MAX = 53; // 30 ≤ cd < 53 → mid (brass); cd ≥ 53 → far (coral)

export type CdTier = "near" | "mid" | "far";

export function cdTier(cd: number): CdTier {
  if (cd < CD_NEAR_MAX) return "near";
  if (cd < CD_MID_MAX) return "mid";
  return "far";
}
