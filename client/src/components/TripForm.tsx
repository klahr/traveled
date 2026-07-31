import { useEffect, useState } from "react";
import type { Country, Trip } from "../types";
import { clampDays, MAX_DAYS, REGION_LEVELS } from "../lib/kri";
import type { CdScale } from "../lib/cdColor";
import SearchableSelect from "./SearchableSelect";

interface Props {
  countries: Country[];
  // Passed straight through to the destination picker's CD readouts, so they
  // color and rank against the same home the rest of the dashboard uses.
  scale?: CdScale;
  onAdd: (code: string, days: number, regionFactor: number) => void;
  // When set, the form edits this trip instead of logging a new one.
  editing?: Trip | null;
  onUpdate?: (id: string, code: string, days: number, regionFactor: number) => void;
  onCancelEdit?: () => void;
}

const DEFAULT_DAYS = 7;

// Form for logging a single trip: where, how long, and how widely you roamed
// (a graded region factor from 1.0 to 1.3 — see REGION_LEVELS). When `editing`
// is provided it doubles as an edit form, pre-filled with that trip's values.
export default function TripForm({ countries, scale, onAdd, editing, onUpdate, onCancelEdit }: Props) {
  const [code, setCode] = useState<string | null>(null);
  const [days, setDays] = useState(DEFAULT_DAYS);
  const [regionFactor, setRegionFactor] = useState(1.0);
  const [error, setError] = useState<string | null>(null);

  const isEditing = !!editing;

  // Pull the trip's values into the form when an edit begins (or switches to a
  // different trip). Keyed on the id so unrelated re-renders don't reset edits.
  useEffect(() => {
    if (editing) {
      setCode(editing.code);
      setDays(editing.days);
      setRegionFactor(editing.regionFactor);
      setError(null);
    }
  }, [editing]);

  function reset() {
    setCode(null);
    setDays(DEFAULT_DAYS);
    setRegionFactor(1.0);
    setError(null);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!code) {
      setError("Choose a country first.");
      return;
    }
    if (editing) {
      onUpdate?.(editing.id, code, clampDays(days || 1), regionFactor);
    } else {
      onAdd(code, clampDays(days || 1), regionFactor);
    }
    reset();
  }

  function cancel() {
    reset();
    onCancelEdit?.();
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
          scale={scale}
        />
      </div>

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
        <span className="eyebrow mb-2 block">How much did you get around?</span>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="How much did you get around?">
          {REGION_LEVELS.map((lvl) => {
            const selected = regionFactor === lvl.factor;
            return (
              <button
                key={lvl.factor}
                type="button"
                role="radio"
                aria-checked={selected}
                title={lvl.hint}
                onClick={() => setRegionFactor(lvl.factor)}
                className="flex h-[52px] flex-col items-center justify-center rounded-xl border px-2 text-center transition-colors"
                style={{
                  background: selected ? "color-mix(in oklab, var(--color-brass) 18%, var(--surface-2))" : "var(--surface-2)",
                  borderColor: selected ? "var(--color-brass)" : "var(--line)",
                  color: selected ? "var(--color-brass-soft)" : "var(--text-dim)",
                }}
              >
                <span className="text-xs font-medium leading-tight">{lvl.label}</span>
                <span className="mono text-[10px] leading-tight">×{lvl.factor.toFixed(1)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {error && <p className="text-sm text-[var(--color-coral)]">{error}</p>}

      <div className="flex gap-2">
        {isEditing && (
          <button
            type="button"
            onClick={cancel}
            className="rounded-xl border px-4 py-3 font-semibold text-[var(--text-dim)] transition-colors hover:text-[var(--heading)]"
            style={{ background: "var(--surface-2)" }}
          >
            Cancel
          </button>
        )}
        <button
          type="submit"
          className="btn-brass w-full rounded-xl px-4 py-3 font-semibold transition-transform active:scale-[0.98]"
          style={{ boxShadow: "0 10px 30px -12px var(--color-brass)" }}
        >
          {isEditing ? "Save changes" : "Log this trip"}
        </button>
      </div>
    </form>
  );
}
