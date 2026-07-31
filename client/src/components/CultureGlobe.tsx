import { memo, useEffect, useRef } from "react";
import Globe, { type GlobeInstance } from "globe.gl";
import type { Trip } from "../types";
import { type CdScale, type CdTier, cdTier } from "../lib/cdColor";
import { pointFor } from "../lib/countryPoints";
import countriesGeo from "../assets/countries.geo.json";

interface Props {
  trips: Trip[];
  home: string;
  homeName: string;
  theme: "dark" | "light";
  // The home's distance scale (see cdScale). Omitted — or absent while the
  // country list is still loading — the absolute breakpoints apply.
  scale?: CdScale;
  // When set, countries are colored by membership (both / only-A / only-B)
  // instead of by cultural distance — used by the compare view.
  compare?: { aCodes: string[]; bCodes: string[]; labelA: string; labelB: string };
}

interface Feat {
  properties: { iso: string };
  geometry: { coordinates?: unknown };
}

const HEIGHT = 460;

// polygonIsos is every country the bundled geometry can actually draw. Anything
// in the data set but not in here gets a marker instead (see countryPoints.ts).
const polygonIsos: ReadonlySet<string> = new Set(
  (countriesGeo.features as { properties: { iso: string } }[]).map((f) => f.properties.iso),
);

// Marker geometry for countries with no polygon. Sized to read as a pin at world
// scale without dominating the neighbouring polygons.
const MARKER_RADIUS = 0.28;
const MARKER_ALTITUDE = 0.045;
const HOME_MARKER_ALTITUDE = 0.07;

// A marker drawn in place of a missing polygon.
interface Marker extends Record<string, unknown> {
  code: string;
  lat: number;
  lng: number;
  color: string;
  altitude: number;
  label: string;
}

// App accent colors (see index.css). Cultural distance runs teal → brass →
// coral, matching the score formula and the rank arc. WebGL can't read the CSS
// custom properties, so the palette is mirrored here as numeric triples — the
// single source for every color the globe draws.
const TEAL = [79, 176, 165];
const BRASS = [200, 162, 75];
const CORAL = [226, 102, 79];

const rgba = ([r, g, b]: number[], alpha: number): string => `rgba(${r}, ${g}, ${b}, ${alpha})`;

// Membership colors for compare mode, derived from the palette above so there's
// no second place to update when the brand colors change.
const BOTH_COLOR = rgba(BRASS, 0.95);
const ONLY_A_COLOR = rgba(TEAL, 0.9);
const ONLY_B_COLOR = rgba(CORAL, 0.9);

const THEME = {
  dark: {
    globe: "#141b2d",
    unvisitedCap: "rgba(148, 163, 184, 0.10)",
    unvisitedStroke: "rgba(148, 163, 184, 0.22)",
    atmosphere: "#4fb0a5",
    homeCap: "#eef2fb",
    label: { bg: "#0e1525", fg: "#eef2fb", line: "rgba(148,163,184,0.3)" },
  },
  light: {
    globe: "#dfe6f2",
    unvisitedCap: "rgba(90, 100, 120, 0.10)",
    unvisitedStroke: "rgba(90, 100, 120, 0.32)",
    atmosphere: "#4fb0a5",
    homeCap: "#26221a",
    label: { bg: "#ffffff", fg: "#26221a", line: "rgba(90,100,120,0.3)" },
  },
} as const;

// Map a 0..100 cultural distance to a teal / brass / coral color. Tiered by the
// shared cdTier, against the same home-relative bands the trip log's badges use,
// so a country's cap color on the globe matches its badge color exactly rather
// than sitting on a separate continuous gradient that pivoted at 50.
const TIER_RGB: Record<CdTier, number[]> = { near: TEAL, mid: BRASS, far: CORAL };
function cdColor(cd: number, scale: CdScale | undefined, alpha = 1): string {
  return rgba(TIER_RGB[cdTier(cd, scale)], alpha);
}

// Approximate a country's center from its geometry's bounding box, so we can
// swing the camera to the home country.
function geoCenter(geometry: { coordinates?: unknown }): { lat: number; lng: number } | null {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    found = false;
  const walk = (node: unknown): void => {
    if (Array.isArray(node) && typeof node[0] === "number") {
      const [x, y] = node as number[];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      found = true;
    } else if (Array.isArray(node)) {
      for (const child of node) walk(child);
    }
  };
  if (geometry.coordinates) walk(geometry.coordinates);
  return found ? { lng: (minX + maxX) / 2, lat: (minY + maxY) / 2 } : null;
}

function CultureGlobe({ trips, home, homeName, theme, scale, compare }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const globeRef = useRef<GlobeInstance | null>(null);

  // Create the globe once.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const world = new Globe(el, {
      // Cap the device pixel ratio: on HiDPI/retina screens the default (often
      // 2) means rendering ~4x the pixels every frame — a large, invisible GPU
      // cost for a globe this size. 1.5 keeps edges crisp at a fraction of it.
      rendererConfig: { antialias: true, powerPreference: "high-performance" },
    })
      .backgroundColor("rgba(0,0,0,0)")
      .showGraticules(true)
      .showAtmosphere(true)
      .atmosphereAltitude(0.16)
      .polygonsData(countriesGeo.features as object[])
      .polygonSideColor(() => "rgba(0, 0, 0, 0.15)")
      // Marker channel for countries the geometry can't draw. The accessors are
      // registered once and read straight off the Marker objects, so refreshes
      // only have to swap pointsData.
      .pointLat((d: object) => (d as Marker).lat)
      .pointLng((d: object) => (d as Marker).lng)
      .pointColor((d: object) => (d as Marker).color)
      .pointAltitude((d: object) => (d as Marker).altitude)
      .pointRadius(MARKER_RADIUS)
      .pointLabel((d: object) => (d as Marker).label);
    globeRef.current = world;

    world.renderer().setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));

    const controls = world.controls() as { autoRotate: boolean; autoRotateSpeed: number; enableZoom: boolean };
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.45;
    controls.enableZoom = false; // don't hijack page scroll

    const resize = () => world.width(el.clientWidth).height(HEIGHT);
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);

    // The globe drives a continuous requestAnimationFrame loop (auto-rotation),
    // which keeps the GPU busy even while the user is reading the dashboard far
    // below it. Pause that loop whenever the globe is off-screen or the tab is
    // hidden, and resume when it comes back into view — so it only costs frames
    // when someone can actually see it.
    let onScreen = true;
    const sync = () => {
      const active = onScreen && !document.hidden;
      if (active) world.resumeAnimation();
      else world.pauseAnimation();
    };
    const io = new IntersectionObserver(
      ([entry]) => {
        onScreen = entry.isIntersecting;
        sync();
      },
      { threshold: 0 },
    );
    io.observe(el);
    document.addEventListener("visibilitychange", sync);

    return () => {
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", sync);
      (world as unknown as { _destructor?: () => void })._destructor?.();
      el.replaceChildren();
      globeRef.current = null;
    };
  }, []);

  // Re-color polygons + globe whenever trips, home, or theme change.
  useEffect(() => {
    const world = globeRef.current;
    if (!world) return;
    const pal = THEME[theme];

    const byIso = new Map<string, { cd: number; days: number; trips: number; country: string }>();
    for (const t of trips) {
      const e = byIso.get(t.code);
      if (e) {
        e.days += t.days;
        e.trips += 1;
      } else {
        byIso.set(t.code, { cd: t.cd, days: t.days, trips: 1, country: t.country });
      }
    }

    const { bg, fg, line } = pal.label;
    const box = (inner: string) =>
      `<div style="font-family:ui-sans-serif,system-ui;font-size:12px;padding:6px 9px;border-radius:8px;background:${bg};color:${fg};border:1px solid ${line};box-shadow:0 6px 20px -8px rgba(0,0,0,.6)">${inner}</div>`;

    // Build a marker for each code that has no polygon but does need drawing.
    // `color` and `label` are resolved by the caller, since they differ between
    // distance mode and compare mode.
    const pointsFor = (
      codes: Iterable<string>,
      color: (code: string) => string | null,
      label: (code: string) => string,
      altitude: (code: string) => number,
    ): Marker[] => {
      const out: Marker[] = [];
      for (const code of codes) {
        if (polygonIsos.has(code)) continue; // drawn as a polygon already
        const at = pointFor(code);
        if (!at) continue;
        const c = color(code);
        if (!c) continue;
        out.push({ code, lat: at.lat, lng: at.lng, color: c, label: label(code), altitude: altitude(code) });
      }
      return out;
    };

    const material = world.globeMaterial() as { color?: { set: (c: string) => void }; shininess?: number };
    material.color?.set(pal.globe);
    if (material.shininess !== undefined) material.shininess = 5;
    world.atmosphereColor(pal.atmosphere);

    const isoOf = (f: object) => (f as Feat).properties.iso;

    // Compare mode: color by set membership (both / only-A / only-B).
    if (compare) {
      const aSet = new Set(compare.aCodes);
      const bSet = new Set(compare.bCodes);
      const membership = (iso: string): "both" | "a" | "b" | null => {
        const a = aSet.has(iso);
        const b = bSet.has(iso);
        if (a && b) return "both";
        if (a) return "a";
        if (b) return "b";
        return null;
      };
      const memColor = (m: "both" | "a" | "b" | null): string | null =>
        m === "both" ? BOTH_COLOR : m === "a" ? ONLY_A_COLOR : m === "b" ? ONLY_B_COLOR : null;
      const whoFor = (m: "both" | "a" | "b" | null): string =>
        m === "both" ? "both" : m === "a" ? `only ${compare.labelA}` : `only ${compare.labelB}`;

      world
        .polygonCapColor((f: object) => memColor(membership(isoOf(f))) ?? pal.unvisitedCap)
        .polygonStrokeColor((f: object) => memColor(membership(isoOf(f))) ?? pal.unvisitedStroke)
        .polygonAltitude((f: object) => (membership(isoOf(f)) ? 0.06 : 0.008))
        .polygonLabel((f: object) => {
          const iso = isoOf(f);
          const m = membership(iso);
          if (!m) return "";
          return box(`<strong>${iso}</strong> · ${whoFor(m)}`);
        });

      // Same membership colouring for the polygon-less countries.
      world.pointsData(
        pointsFor(
          new Set([...aSet, ...bSet]),
          (code) => memColor(membership(code)),
          (code) => box(`<strong>${code}</strong> · ${whoFor(membership(code))}`),
          () => MARKER_ALTITUDE,
        ),
      );
      return;
    }

    world
      .polygonCapColor((f: object) => {
        const iso = isoOf(f);
        if (iso === home) return pal.homeCap;
        const v = byIso.get(iso);
        return v ? cdColor(v.cd, scale,0.92) : pal.unvisitedCap;
      })
      .polygonStrokeColor((f: object) => {
        const iso = isoOf(f);
        if (iso === home) return pal.homeCap;
        const v = byIso.get(iso);
        return v ? cdColor(v.cd, scale,1) : pal.unvisitedStroke;
      })
      .polygonAltitude((f: object) => {
        const iso = isoOf(f);
        if (iso === home) return 0.08;
        return byIso.has(iso) ? 0.06 : 0.008;
      })
      .polygonLabel((f: object) => {
        const iso = isoOf(f);
        if (iso === home) return box(`<strong>${homeName}</strong> · home`);
        const v = byIso.get(iso);
        if (!v) return "";
        return box(tripLabel(v));
      });

    // Markers for visited countries with no polygon, plus the home country when
    // it is one of them (a Singaporean or Maltese user would otherwise get no
    // home marker at all).
    world.pointsData(
      pointsFor(
        new Set([...byIso.keys(), home]),
        (code) => {
          if (code === home) return pal.homeCap;
          const v = byIso.get(code);
          return v ? cdColor(v.cd, scale,0.95) : null;
        },
        (code) => {
          if (code === home) return box(`<strong>${homeName}</strong> · home`);
          const v = byIso.get(code);
          return v ? box(tripLabel(v)) : "";
        },
        (code) => (code === home ? HOME_MARKER_ALTITUDE : MARKER_ALTITUDE),
      ),
    );

    function tripLabel(v: { cd: number; days: number; trips: number; country: string }): string {
      return `<strong>${v.country}</strong> · CD ${Math.round(v.cd)} · ${v.days}d · ${v.trips} trip${v.trips > 1 ? "s" : ""}`;
    }
  }, [trips, home, homeName, theme, scale, compare]);

  // Swing the camera to the home country when it changes.
  useEffect(() => {
    const world = globeRef.current;
    if (!world) return;
    const feat = (countriesGeo.features as Feat[]).find((f) => f.properties.iso === home);
    // Fall back to the marker coordinates when the home country has no polygon,
    // so choosing e.g. Singapore still swings the camera instead of leaving it
    // wherever it happened to be.
    const center = (feat ? geoCenter(feat.geometry) : null) ?? pointFor(home);
    if (center) world.pointOfView({ lat: center.lat, lng: center.lng, altitude: 2.2 }, 900);
  }, [home]);

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label="Interactive globe highlighting the countries you’ve visited, colored by cultural distance from home. The same data is listed in the travel log table above."
      style={{ height: HEIGHT, cursor: "grab" }}
    />
  );
}

export default memo(CultureGlobe);
