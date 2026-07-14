import { useState } from "react";
import type { Country } from "../types";
import { clampDays, MAX_DAYS } from "../lib/kri";
import SearchableSelect from "./SearchableSelect";

interface Props {
  countries: Country[];
  onAdd: (code: string, days: number, multiRegion: boolean) => void;
}

// Form for logging a single trip: where, how long, and whether it spanned
// multiple regions (which applies the 1.3× exploration bonus).
export default function TripForm({ countries, onAdd }: Props) {
  const [code, setCode] = useState<string | null>(null);
  const [days, setDays] = useState(7);
  const [multiRegion, setMultiRegion] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!code) {
      setError("Choose a country first.");
      return;
    }
    onAdd(code, clampDays(days || 1), multiRegion);
    setCode(null);
    setDays(7);
    setMultiRegion(false);
    setError(null);
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label htmlFor="trip-country" className="eyebrow mb-2 block">
          Destination
        </label>
        <SearchableSelect
          id="trip-country"
          countries={countries}
          value={code}
          onChange={(c) => {
            setCode(c);
            setError(null);
          }}
          placeholder="Where did you go?"
          showCD
        />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label htmlFor="trip-days" className="eyebrow mb-2 block">
            Days spent
          </label>
          <div className="flex items-center rounded-xl border" style={{ background: "var(--surface-2)" }}>
            <button
              type="button"
              aria-label="Fewer days"
              onClick={() => setDays((d) => Math.max(1, d - 1))}
              className="px-3 py-3 text-lg text-[var(--text-dim)] transition-colors hover:text-[var(--color-brass)]"
            >
              −
            </button>
            <input
              id="trip-days"
              type="number"
              min={1}
              max={MAX_DAYS}
              value={days}
              onChange={(e) => setDays(clampDays(parseInt(e.target.value, 10) || 1))}
              className="mono w-full bg-transparent text-center text-lg text-[var(--heading)] outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
            />
            <button
              type="button"
              aria-label="More days"
              onClick={() => setDays((d) => Math.min(MAX_DAYS, d + 1))}
              className="px-3 py-3 text-lg text-[var(--text-dim)] transition-colors hover:text-[var(--color-brass)]"
            >
              +
            </button>
          </div>
        </div>

        <div>
          <span className="eyebrow mb-2 block">Explore depth</span>
          <button
            type="button"
            role="switch"
            aria-checked={multiRegion}
            onClick={() => setMultiRegion((m) => !m)}
            className="flex h-[52px] w-full items-center justify-between gap-2 rounded-xl border px-4 transition-colors"
            style={{
              background: multiRegion ? "color-mix(in oklab, var(--color-brass) 18%, var(--surface-2))" : "var(--surface-2)",
              borderColor: multiRegion ? "var(--color-brass)" : "var(--line)",
            }}
          >
            <span className="text-left text-xs leading-tight" style={{ color: multiRegion ? "var(--color-brass-soft)" : "var(--text-dim)" }}>
              Multiple regions
              <span className="mono ml-1">×1.3</span>
            </span>
            <span
              className="relative h-6 w-11 shrink-0 rounded-full transition-colors"
              style={{ background: multiRegion ? "var(--color-brass)" : "var(--line)" }}
            >
              <span
                className="absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all"
                style={{ left: multiRegion ? "1.375rem" : "0.125rem" }}
              />
            </span>
          </button>
        </div>
      </div>

      {error && <p className="text-sm text-[var(--color-coral)]">{error}</p>}

      <button
        type="submit"
        className="w-full rounded-xl px-4 py-3 font-semibold text-[#0e1525] transition-transform active:scale-[0.98]"
        style={{
          background: "linear-gradient(135deg, var(--color-brass-soft), var(--color-brass))",
          boxShadow: "0 10px 30px -12px var(--color-brass)",
        }}
      >
        Log this trip
      </button>
    </form>
  );
}
