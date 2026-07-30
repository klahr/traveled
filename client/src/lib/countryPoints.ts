// Representative map points for countries that have no polygon in
// assets/countries.geo.json.
//
// The bundled world geometry carries 175 polygons for the 196 countries in the
// data set, because it drops microstates and small island states — at world
// scale their outlines would be sub-pixel anyway. But they are all selectable in
// the trip form, so without this a user could log Singapore or Malta and watch
// the globe not react at all, which reads as a broken app rather than as missing
// geometry. CultureGlobe draws a marker at these coordinates instead (see
// pointsFor there).
//
// Each value is a representative point — a capital, or the rough centre of an
// archipelago — not a computed centroid. It only has to put the marker on the
// right patch of ocean or coastline; nothing is measured from it. For the widely
// scattered island nations (Kiribati, the Marshall Islands, Micronesia) the
// capital is used, since an area centroid would land thousands of kilometres
// from any land.
//
// Keep this in sync with the data set: `npm test` asserts that every country
// code has either a polygon or an entry here, so adding a country without one
// fails the suite rather than silently vanishing from the map.

export interface LatLng {
  lat: number;
  lng: number;
}

export const COUNTRY_POINTS: Record<string, LatLng> = {
  AD: { lat: 42.5, lng: 1.52 }, // Andorra
  AG: { lat: 17.06, lng: -61.8 }, // Antigua & Barbuda
  BB: { lat: 13.19, lng: -59.54 }, // Barbados
  BH: { lat: 26.07, lng: 50.55 }, // Bahrain
  CV: { lat: 15.95, lng: -23.95 }, // Cape Verde (archipelago centre)
  DM: { lat: 15.41, lng: -61.37 }, // Dominica
  FM: { lat: 6.92, lng: 158.16 }, // Micronesia (Palikir, Pohnpei)
  GD: { lat: 12.12, lng: -61.68 }, // Grenada
  KI: { lat: 1.33, lng: 172.98 }, // Kiribati (Tarawa)
  KM: { lat: -11.65, lng: 43.33 }, // Comoros
  KN: { lat: 17.34, lng: -62.76 }, // St. Kitts & Nevis
  LC: { lat: 13.91, lng: -60.98 }, // St. Lucia
  LI: { lat: 47.14, lng: 9.55 }, // Liechtenstein
  MC: { lat: 43.73, lng: 7.42 }, // Monaco
  MH: { lat: 7.09, lng: 171.38 }, // Marshall Islands (Majuro)
  MT: { lat: 35.94, lng: 14.38 }, // Malta
  MU: { lat: -20.35, lng: 57.55 }, // Mauritius
  MV: { lat: 3.2, lng: 73.22 }, // Maldives (archipelago centre)
  NR: { lat: -0.52, lng: 166.93 }, // Nauru
  PW: { lat: 7.51, lng: 134.58 }, // Palau
  SC: { lat: -4.68, lng: 55.49 }, // Seychelles
  SG: { lat: 1.35, lng: 103.82 }, // Singapore
  SM: { lat: 43.94, lng: 12.46 }, // San Marino
  ST: { lat: 0.34, lng: 6.73 }, // São Tomé & Príncipe
  TO: { lat: -21.18, lng: -175.2 }, // Tonga
  TV: { lat: -8.52, lng: 179.2 }, // Tuvalu (Funafuti)
  VA: { lat: 41.9, lng: 12.45 }, // Vatican City
  VC: { lat: 13.25, lng: -61.2 }, // St. Vincent & Grenadines
  WS: { lat: -13.76, lng: -172.1 }, // Samoa
};

export function pointFor(code: string): LatLng | null {
  return COUNTRY_POINTS[code] ?? null;
}
