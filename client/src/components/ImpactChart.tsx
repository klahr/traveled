import { memo, useMemo } from "react";
import type { Trip } from "../types";
import { aggregateByCountry, BREADTH_DAMPING } from "../lib/kri";

// Horizontal bar chart ranking destinations by their contribution to the KRI.
// Trips are pooled per country (so revisits and split trips read as one
// destination) and sorted highest-impact first. Widths scale to the top
// destination; the percentage is that destination's share of the whole KRI.
function ImpactChart({ trips }: { trips: Trip[] }) {
  // Derived ranking is recomputed only when `trips` changes, not on every
  // parent re-render (e.g. sync-status flips higher up the tree).
  const derived = useMemo(() => {
    if (trips.length === 0) return null;
    const dests = aggregateByCountry(trips).sort((a, b) => b.score - a.score);
    const max = dests[0].score || 1;
    // A country's real share of the KRI is its score damped by its breadth rank
    // (1/√rank), not its raw score: the KRI is the breadth-dampened sum, so these
    // damped contributions are what actually add up to it. Dividing raw scores by
    // their plain sum would report shares of a number that isn't the KRI. `dests`
    // is already sorted highest-first, so the array index is the breadth rank.
    const contrib = dests.map((d, i) => d.score / Math.pow(i + 1, BREADTH_DAMPING));
    const total = contrib.reduce((s, c) => s + c, 0) || 1;
    return { dests, max, contrib, total };
  }, [trips]);

  if (!derived) return null;
  const { dests, max, contrib, total } = derived;

  return (
    <div className="space-y-3">
      {dests.map((d, i) => {
        const pct = Math.max(3, (d.score / max) * 100);
        const isTop = i === 0;
        return (
          <div key={d.code} className="group">
            <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
              <span className="flex items-center gap-2 truncate">
                <span className="mono text-xs text-[var(--text-dim)]">
                  {(i + 1).toString().padStart(2, "0")}
                </span>
                <span className="truncate text-[var(--text)]">{d.country}</span>
                <span className="mono text-[10px] text-[var(--text-dim)]">{d.totalDays}d</span>
                {d.trips > 1 && (
                  <span className="mono text-[10px] text-[var(--text-dim)]">
                    · {d.trips} trips
                  </span>
                )}
                {d.factor > 1 && (
                  <span className="mono text-[10px] text-[var(--color-brass)]">×{d.factor.toFixed(1)}</span>
                )}
              </span>
              <span className="flex shrink-0 items-baseline gap-2">
                <span className="mono text-xs text-[var(--text-dim)]">
                  {Math.round((contrib[i] / total) * 100)}%
                </span>
                <span className="mono font-bold" style={{ color: isTop ? "var(--color-brass-soft)" : "var(--text)" }}>
                  {d.score.toFixed(1)}
                </span>
              </span>
            </div>
            <div className="h-3 w-full overflow-hidden rounded-full" style={{ background: "var(--surface-2)" }}>
              <div
                className="h-full rounded-full"
                style={{
                  width: `${pct}%`,
                  background: isTop
                    ? "linear-gradient(90deg, var(--color-teal), var(--color-brass))"
                    : "linear-gradient(90deg, color-mix(in oklab, var(--color-teal) 60%, transparent), color-mix(in oklab, var(--color-brass) 55%, transparent))",
                  transition: "width 0.7s cubic-bezier(0.22,1,0.36,1)",
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default memo(ImpactChart);
