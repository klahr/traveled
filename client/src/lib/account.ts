import type { Trip } from "../types";
import { BASE } from "../api";
import { migrateTrips } from "./kri";
import { DEFAULT_HOME } from "./storage";

// Anonymous progress sync. The "account" is just a recovery code (a bearer
// token) the server mints; we keep it in localStorage and send it to load/save
// the user's state. No email, password, or other personal data is involved.

const CODE_KEY = "kri.code";
const UPDATED_AT_KEY = "kri.updatedAt";
const SHARE_KEY = "kri.share";

export interface SavedState {
  home: string;
  trips: Trip[];
}

export interface RemoteState extends SavedState {
  updatedAt: number; // server-stamped modification time (unix ms)
}

// Carries the HTTP status so callers can react — notably a 404, which means the
// account behind a stored code no longer exists on the server.
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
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

// parseStateEnvelope normalizes the server's {updatedAt, state} envelope into a
// RemoteState, filling defaults and migrating trips. Shared by loadState and
// loadShared so the two endpoints can't drift in how they read a saved log.
function parseStateEnvelope(env: {
  updatedAt?: number;
  state?: Partial<SavedState>;
}): RemoteState {
  const state = env.state ?? {};
  return {
    updatedAt: env.updatedAt ?? 0,
    home: state.home ?? DEFAULT_HOME,
    trips: migrateTrips(state.trips),
  };
}

export async function loadState(code: string): Promise<RemoteState> {
  const res = await fetch(`${BASE}/api/state`, {
    headers: { Authorization: `Bearer ${code}` },
  });
  if (res.status === 404) throw new Error("That code doesn't match any saved progress.");
  if (!res.ok) throw new Error(`Couldn't load progress (${res.status}).`);
  return parseStateEnvelope(await res.json());
}

// Saves state and returns the server's new updatedAt timestamp.
export async function saveState(code: string, state: SavedState): Promise<number> {
  const res = await fetch(`${BASE}/api/state`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${code}`, "Content-Type": "application/json" },
    body: JSON.stringify(state),
  });
  if (!res.ok) throw new ApiError(res.status, `Couldn't save progress (${res.status}).`);
  const body = (await res.json()) as { updatedAt: number };
  return body.updatedAt;
}

// ── Public read-only sharing ────────────────────────────────────────────
// A share token is a separate, read-only capability minted from the account.
// It's unrelated to the recovery code, so a public link can never grant write
// access or reveal the recovery code.

export function getStoredShare(): string | null {
  return localStorage.getItem(SHARE_KEY);
}

export function setStoredShare(token: string | null): void {
  if (token) localStorage.setItem(SHARE_KEY, token);
  else localStorage.removeItem(SHARE_KEY);
}

export function shareUrl(token: string): string {
  return `${location.origin}${location.pathname}?share=${token}`;
}

export function compareUrl(tokens: string[]): string {
  return `${location.origin}${location.pathname}?compare=${tokens.join(",")}`;
}

// Accepts either a full share URL (extracts its ?share token) or a raw token.
export function extractShareToken(input: string): string {
  const s = input.trim();
  try {
    return new URL(s).searchParams.get("share")?.trim() ?? "";
  } catch {
    return s;
  }
}

export async function createShare(code: string): Promise<string> {
  const res = await fetch(`${BASE}/api/share`, {
    method: "POST",
    headers: { Authorization: `Bearer ${code}` },
  });
  if (!res.ok) throw new ApiError(res.status, `Couldn't create a share link (${res.status}).`);
  const body = (await res.json()) as { token: string };
  return body.token;
}

export async function revokeShare(code: string, token: string): Promise<void> {
  const res = await fetch(`${BASE}/api/share?token=${encodeURIComponent(token)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${code}` },
  });
  // 404 means it's already gone — treat as success.
  if (!res.ok && res.status !== 404) {
    throw new Error(`Couldn't stop sharing (${res.status}).`);
  }
}

// Loads a shared account's state read-only via its public token.
export async function loadShared(token: string): Promise<RemoteState> {
  const res = await fetch(`${BASE}/api/shared/${encodeURIComponent(token)}`);
  if (res.status === 404) throw new Error("This shared link is invalid or was turned off.");
  if (!res.ok) throw new Error(`Couldn't load shared progress (${res.status}).`);
  return parseStateEnvelope(await res.json());
}
