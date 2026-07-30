import { memo, useMemo } from "react";
import type { Trip } from "../types";
import { countryContributions } from "../lib/kri";

// Horizontal bar chart ranking destinations by their contribution to the KRI.
// Trips are pooled per country (so revisits and split trips read as one
// destination) and sorted highest-impact first.
//
// Every quantity on a row is the same one: the country's breadth-damped
// contribution (see countryContributions). The value, the bar width and the
// percentage therefore agree with each other, and the column sums to the KRI.
// This row used to mix three bases — an undamped score as the number, that score
// against the largest score for the bar, and the damped share as the percentage —
// so a row could read "142.0" next to "38%" while 142/261 is 54%.
function ImpactChart({ trips }: { trips: Trip[] }) {
  // Derived ranking is recomputed only when `trips` changes, not on every
  // parent re-render (e.g. sync-status flips higher up the tree).
  const rows = useMemo(() => {
    if (trips.length === 0) return null;
    const contributions = countryContributions(trips);
    // Contributions are already sorted descending (score descending, damping
    // decreasing in rank), so the first is the largest and scales the bars.
    const max = contributions[0].contribution || 1;
    return { contributions, max };
  }, [trips]);

  if (!rows) return null;
  const { contributions, max } = rows;

  return (
    <div className="space-y-3">
      {contributions.map(({ agg: d, contribution, share }, i) => {
        const pct = Math.max(3, (contribution / max) * 100);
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
                  {Math.round(share * 100)}%
                </span>
                <span className="mono font-bold" style={{ color: isTop ? "var(--color-brass-soft)" : "var(--text)" }}>
                  {contribution.toFixed(1)}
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
