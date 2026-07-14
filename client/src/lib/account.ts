import type { Trip } from "../types";

// Anonymous progress sync. The "account" is just a recovery code (a bearer
// token) the server mints; we keep it in localStorage and send it to load/save
// the user's state. No email, password, or other personal data is involved.

const CODE_KEY = "kri.code";
const UPDATED_AT_KEY = "kri.updatedAt";
const BASE = import.meta.env.VITE_API_BASE ?? "";

export interface SavedState {
  home: string;
  trips: Trip[];
}

export interface RemoteState extends SavedState {
  updatedAt: number; // server-stamped modification time (unix ms)
}

export function getStoredCode(): string | null {
  return localStorage.getItem(CODE_KEY);
}

export function setStoredCode(code: string | null): void {
  if (code) localStorage.setItem(CODE_KEY, code);
  else localStorage.removeItem(CODE_KEY);
}

// The server updatedAt of the state this device last synced. Used on startup to
// decide whether the server has newer data than us.
export function getLocalUpdatedAt(): number {
  const raw = localStorage.getItem(UPDATED_AT_KEY);
  const n = raw ? Number(raw) : 0;
  return Number.isFinite(n) ? n : 0;
}

export function setLocalUpdatedAt(ms: number): void {
  if (ms > 0) localStorage.setItem(UPDATED_AT_KEY, String(ms));
  else localStorage.removeItem(UPDATED_AT_KEY);
}

// Group the 32-char code into 4-char blocks for display/copying. The server
// normalizes separators away, so the grouped form works when pasted back.
export function formatCode(code: string): string {
  return code.replace(/(.{4})(?=.)/g, "$1-");
}

export async function createAccount(): Promise<string> {
  const res = await fetch(`${BASE}/api/account`, { method: "POST" });
  if (!res.ok) throw new Error(`Couldn't create an account (${res.status}).`);
  const body = (await res.json()) as { code: string };
  return body.code;
}

export async function loadState(code: string): Promise<RemoteState> {
  const res = await fetch(`${BASE}/api/state`, {
    headers: { Authorization: `Bearer ${code}` },
  });
  if (res.status === 404) throw new Error("That code doesn't match any saved progress.");
  if (!res.ok) throw new Error(`Couldn't load progress (${res.status}).`);
  const env = (await res.json()) as { updatedAt?: number; state?: Partial<SavedState> };
  const state = env.state ?? {};
  return {
    updatedAt: env.updatedAt ?? 0,
    home: state.home ?? "SE",
    trips: Array.isArray(state.trips) ? state.trips : [],
  };
}

// Saves state and returns the server's new updatedAt timestamp.
export async function saveState(code: string, state: SavedState): Promise<number> {
  const res = await fetch(`${BASE}/api/state`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${code}`, "Content-Type": "application/json" },
    body: JSON.stringify(state),
  });
  if (!res.ok) throw new Error(`Couldn't save progress (${res.status}).`);
  const body = (await res.json()) as { updatedAt: number };
  return body.updatedAt;
}
