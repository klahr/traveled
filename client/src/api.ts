import type { CountriesResponse } from "./types";

// Base URL is empty in dev (Vite proxies /api to the Go server) and can be
// overridden at build time for a split deployment. Exported so the account API
// (lib/account.ts) shares one definition instead of redeclaring it.
export const BASE = import.meta.env.VITE_API_BASE ?? "";

export async function fetchCountries(home: string): Promise<CountriesResponse> {
  const res = await fetch(`${BASE}/api/countries?home=${encodeURIComponent(home)}`);
  if (!res.ok) {
    let detail = `request failed (${res.status})`;
    try {
      const body = await res.json();
      if (body?.error) detail = body.error;
    } catch {
      /* non-JSON error body — keep the status message */
    }
    throw new Error(detail);
  }
  return res.json();
}
