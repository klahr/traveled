import { describe, expect, it } from "vitest";
import { COUNTRY_POINTS, pointFor } from "./countryPoints";
import countriesGeo from "../assets/countries.geo.json";
// The server copy is the canonical one — it is what go:embed builds into the
// binary and therefore what the API actually serves. There used to be a second
// copy at the repo root; it was deleted rather than kept in sync, because a
// duplicate that nothing reads is a silent-drift hazard (it had in fact already
// drifted from this one).
import dimensions from "../../../server/cultural_dimensions.json";

// Every country the trip form offers must be drawable on the globe, either as a
// polygon or as a marker. Before the marker fallback existed, 29 selectable
// countries — Singapore and Malta among them — silently did nothing when logged,
// because the bundled world geometry drops microstates and small island states.
// This test is what stops that gap reopening: add a country to the data set
// without geometry or a marker and the suite fails.

const polygonIsos = new Set(
  (countriesGeo.features as { properties: { iso: string } }[]).map((f) => f.properties.iso),
);
const dataCodes = Object.keys(dimensions as Record<string, unknown>);

describe("globe coverage", () => {
  it("can draw every country in the data set", () => {
    const undrawable = dataCodes.filter((c) => !polygonIsos.has(c) && !pointFor(c));
    expect(undrawable, `no polygon and no marker for: ${undrawable.join(", ")}`).toEqual([]);
  });

  it("has a marker for every country the geometry is missing", () => {
    const missing = dataCodes.filter((c) => !polygonIsos.has(c));
    expect(missing.length).toBeGreaterThan(0); // guards against a silently-empty test
    for (const code of missing) {
      expect(pointFor(code), `missing marker for ${code}`).not.toBeNull();
    }
  });

  // A marker for a country that already has a polygon would draw a stray pin on
  // top of it — CultureGlobe skips those, but the dead entry should not linger.
  it("has no markers for countries that already have polygons", () => {
    const redundant = Object.keys(COUNTRY_POINTS).filter((c) => polygonIsos.has(c));
    expect(redundant, `redundant markers: ${redundant.join(", ")}`).toEqual([]);
  });

  it("has no markers for codes outside the data set", () => {
    const known = new Set(dataCodes);
    const orphans = Object.keys(COUNTRY_POINTS).filter((c) => !known.has(c));
    expect(orphans, `markers for unknown codes: ${orphans.join(", ")}`).toEqual([]);
  });
});

describe("marker coordinates", () => {
  it("are inside valid lat/lng ranges", () => {
    for (const [code, { lat, lng }] of Object.entries(COUNTRY_POINTS)) {
      expect(Number.isFinite(lat), code).toBe(true);
      expect(Number.isFinite(lng), code).toBe(true);
      expect(lat, `${code} latitude`).toBeGreaterThanOrEqual(-90);
      expect(lat, `${code} latitude`).toBeLessThanOrEqual(90);
      expect(lng, `${code} longitude`).toBeGreaterThanOrEqual(-180);
      expect(lng, `${code} longitude`).toBeLessThanOrEqual(180);
    }
  });

  // Catches the classic slip of a 0,0 placeholder, which lands in the Gulf of
  // Guinea and looks deliberate.
  it("are not at the null island", () => {
    for (const [code, { lat, lng }] of Object.entries(COUNTRY_POINTS)) {
      expect(Math.abs(lat) + Math.abs(lng), `${code} is at 0,0`).toBeGreaterThan(0.5);
    }
  });

  it("places a few known countries in the right part of the world", () => {
    // Spot checks, not precision: enough to catch a swapped lat/lng or a sign flip.
    expect(pointFor("SG")).toMatchObject({ lat: expect.closeTo(1.35, 1) });
    expect(pointFor("SG")!.lng).toBeCloseTo(103.8, 0);
    expect(pointFor("MT")!.lat).toBeGreaterThan(30); // Malta, northern hemisphere
    expect(pointFor("MU")!.lat).toBeLessThan(0); // Mauritius, southern hemisphere
    expect(pointFor("WS")!.lng).toBeLessThan(-150); // Samoa, west of the dateline in -180..180
  });

  it("returns null for an unknown code", () => {
    expect(pointFor("ZZ")).toBeNull();
    expect(pointFor("")).toBeNull();
  });
});
