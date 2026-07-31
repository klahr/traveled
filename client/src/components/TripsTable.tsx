import { memo, useId, useState } from "react";
import type { Trip } from "../types";
import { tripScore } from "../lib/kri";
import { CDReadout } from "./SearchableSelect";
import type { CdScale } from "../lib/cdColor";
import ConfirmDialog from "./ConfirmDialog";
import { ExpandToggle } from "./ui";

interface Props {
  trips: Trip[];
  onDelete?: (id: string) => void;
  onEdit?: (id: string) => void;
  editingId?: string | null;
  readOnly?: boolean;
  // The home's distance scale (see cdScale), so a trip's CD badge is colored the
  // same as that country's cap on the globe and can rank itself in its tooltip.
  scale?: CdScale;
}

function TripsTable({ trips, onDelete, onEdit, editingId, readOnly = false, scale }: Props) {
  const [pending, setPending] = useState<Trip | null>(null);
  // The log starts collapsed: it's the longest, densest block on the page (one
  // row per trip, each with its own hover transition and CD badge), and the
  // dashboard above it already summarises everything in it. Opening it is one
  // click, and the row count on the panel header says what's in there.
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  // The KRI+ column shows each trip's standalone score (its own days only), so
  // trips are directly comparable regardless of siblings. These do not sum to
  // the total KRI — days are pooled before the concave log for the real score,
  // and the pooled-by-country view lives in the Trip impact chart.
  if (trips.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed py-14 text-center">
        <span className="mb-3 text-3xl">🧭</span>
        <p className="heading text-[var(--heading)]">
          {readOnly ? "No trips logged yet" : "Your logbook is empty"}
        </p>
        <p className="mt-1 max-w-xs text-sm text-[var(--text-dim)]">
          {readOnly
            ? "This traveler hasn’t logged any trips yet."
            : "Add a destination above to start charting how far you’ve ventured from home across the world’s cultural map."}
        </p>
      </div>
    );
  }

  return (
    <div>
      {expanded && (
        <div className="overflow-x-auto" id={bodyId}>
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="eyebrow text-left">
                <th className="pb-3 pr-3 font-normal">Destination</th>
                <th className="pb-3 px-3 text-right font-normal">Days</th>
                <th className="pb-3 px-3 text-right font-normal">CD</th>
                <th className="pb-3 px-3 text-center font-normal">Region</th>
                <th className="pb-3 px-3 text-right font-normal">KRI +</th>
                {!readOnly && <th className="pb-3 pl-3" />}
              </tr>
            </thead>
            <tbody>
              {trips.map((t) => (
                <tr
                  key={t.id}
                  className="border-t transition-colors hover:bg-[var(--surface-2)]/50"
                  style={editingId === t.id ? { background: "color-mix(in oklab, var(--color-brass) 10%, transparent)" } : undefined}
                >
                  <td className="py-3 pr-3">
                    <span className="mono mr-2 text-xs text-[var(--text-dim)]">{t.code}</span>
                    <span className="text-[var(--heading)]">{t.country}</span>
                  </td>
                  <td className="mono px-3 py-3 text-right text-[var(--text)]">{t.days}</td>
                  <td className="px-3 py-3 text-right">
                    <CDReadout cd={t.cd} scale={scale} />
                  </td>
                  <td className="px-3 py-3 text-center">
                    {t.regionFactor > 1 ? (
                      <span className="mono rounded-md px-2 py-0.5 text-xs" style={{ background: "color-mix(in oklab, var(--color-brass) 20%, transparent)", color: "var(--color-brass-soft)" }}>
                        ×{t.regionFactor.toFixed(1)}
                      </span>
                    ) : (
                      <span className="mono text-xs text-[var(--text-dim)]">—</span>
                    )}
                  </td>
                  <td className="mono px-3 py-3 text-right font-bold text-[var(--heading)]">
                    {tripScore(t).toFixed(1)}
                  </td>
                  {!readOnly && (
                    <td className="py-3 pl-3 text-right">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          onClick={() => onEdit?.(t.id)}
                          aria-label={`Edit ${t.country} trip`}
                          className="rounded-lg p-1.5 text-[var(--text-dim)] transition-colors hover:bg-[var(--color-brass)]/15 hover:text-[var(--color-brass)]"
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                            <path d="M4 20h4l10.5-10.5a2 2 0 000-2.83l-1.17-1.17a2 2 0 00-2.83 0L4 16v4zM13.5 6.5l4 4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        </button>
                        <button
                          onClick={() => setPending(t)}
                          aria-label={`Delete ${t.country} trip`}
                          className="rounded-lg p-1.5 text-[var(--text-dim)] transition-colors hover:bg-[var(--color-coral)]/15 hover:text-[var(--color-coral)]"
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                            <path d="M4 7h16M10 11v6M14 11v6M5 7l1 13a1 1 0 001 1h10a1 1 0 001-1l1-13M9 7V4a1 1 0 011-1h4a1 1 0 011 1v3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-xs text-[var(--text-dim)]">
            KRI+ is each trip’s standalone score — what it would be worth on its
            own. Trip impact instead pools revisits per country and applies the
            breadth weighting, so its figures are smaller and add up to your KRI.
          </p>
        </div>
      )}

      {/* The label carries no entry count: the panel header beside this button
          already has it, and one label per job reads cleaner than two. */}
      <ExpandToggle
        expanded={expanded}
        onToggle={() => setExpanded((v) => !v)}
        showLabel="Show the log"
        hideLabel="Hide the log"
        controls={bodyId}
        className={expanded ? "mt-4" : ""}
      />

      {!readOnly && (
        <ConfirmDialog
          open={pending !== null}
          title="Delete this trip?"
          message={
            pending ? (
              <>
                Remove your{" "}
                <strong className="text-[var(--text)]">
                  {pending.days}-day
                </strong>{" "}
                trip to{" "}
                <strong className="text-[var(--text)]">{pending.country}</strong>{" "}
                from the log? This can’t be undone.
              </>
            ) : null
          }
          confirmLabel="Delete trip"
          onConfirm={() => {
            if (pending) onDelete?.(pending.id);
            setPending(null);
          }}
          onCancel={() => setPending(null)}
        />
      )}
    </div>
  );
}

export default memo(TripsTable);
