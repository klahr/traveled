// Single source of truth for browser-persisted state: the localStorage keys and
// the small read/write/apply helpers that used to be copy-pasted across App,
// CompareView, and SharedView. Keeping the keys and the (try/catch, migrate,
// default-home) logic in one place means a change to how local state is stored
// can't drift between the editable dashboard and the read-only views.

import { migrateTrips } from "./kri";
import type { Trip } from "../types";

export const HOME_KEY = "kri.home";
export const TRIPS_KEY = "kri.trips";
export const THEME_KEY = "kri.theme";

// Fallback home country when none is stored or supplied (Sweden — the app's
// default vantage point; see the RANKS note in kri.ts on home-relativity).
export const DEFAULT_HOME = "SE";

export type Theme = "dark" | "light";

// ── Theme ────────────────────────────────────────────────────────────────
export function readTheme(): Theme {
  return (localStorage.getItem(THEME_KEY) as Theme) ?? "dark";
}

// applyTheme reflects the theme onto <html data-theme> and persists it. Writing
// the value that was just read is idempotent, so the read-only views can call
// this safely without changing what's stored.
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem(THEME_KEY, theme);
}

// ── Local travel log ───────────────────────────────────────────────────────
// readLocalTrips normalizes whatever is in localStorage through migrateTrips and
// never throws — a corrupt/absent store yields an empty log rather than crashing.
export function readLocalTrips(): Trip[] {
  try {
    const raw = localStorage.getItem(TRIPS_KEY);
    return raw ? migrateTrips(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function writeLocalTrips(trips: Trip[]): void {
  localStorage.setItem(TRIPS_KEY, JSON.stringify(trips));
}

export function readLocalHome(): string {
  return localStorage.getItem(HOME_KEY) ?? DEFAULT_HOME;
}

export function writeLocalHome(home: string): void {
  localStorage.setItem(HOME_KEY, home);
}
