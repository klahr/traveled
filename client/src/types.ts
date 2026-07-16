// Shape of a country as returned by GET /api/countries.
export interface Country {
  code: string;
  country: string;
  cd: number;
  pdi: number;
  idv: number;
  mas: number;
  uai: number;
  lto: number;
  ind: number;
  sec: number;
  exp: number;
}

export interface CountriesResponse {
  home: string;
  homeName: string;
  count: number;
  countries: Country[];
}

// A single logged trip in the user's local travel log.
export interface Trip {
  id: string;
  code: string;
  country: string;
  cd: number;
  days: number;
  // How widely the trip roamed, as a region multiplier in [1.0 .. 1.3].
  // See REGION_LEVELS in lib/kri.ts for the graded levels this maps to.
  regionFactor: number;
}
