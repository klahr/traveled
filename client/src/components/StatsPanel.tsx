import { memo, useMemo } from "react";
import type { Trip } from "../types";
import { tripStats } from "../lib/kri";

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border p-4" style={{ background: "var(--surface-2)" }}>
      <div className="eyebrow mb-2">{label}</div>
      <div className="mono text-2xl font-bold text-[var(--heading)]">{value}</div>
      {sub && <div className="mt-1 truncate text-xs text-[var(--text-dim)]">{sub}</div>}
    </div>
  );
}

function StatsPanel({ trips }: { trips: Trip[] }) {
  const { totalDays, avgCD, furthest, countries } = useMemo(() => tripStats(trips), [trips]);

  // 2×2 at every width. Both callers place this beside the score arc, which is
  // roughly twice as tall as a single row of tiles — a 4-up row left a band of
  // dead space next to it, and squeezed labels like "Avg. cultural distance"
  // onto three lines. Two rows of wider tiles read better and balance the arc.
  return (
    <div className="grid grid-cols-2 gap-3">
      {/* Home is not counted, and the label says "traveled to" rather than
          "visited" so it doesn't imply otherwise. Every figure in this row is
          about travel away from home — days abroad, average distance, furthest
          reach — and home sits at cultural distance 0 by definition, so folding
          it in would make this the one tile measuring something else, and would
          put the count one ahead of the bars in Trip impact. */}
      <Stat
        label="Countries traveled to"
        value={countries.toString()}
        sub={countries === 1 ? "unique destination" : "unique destinations"}
      />
      <Stat
        label="Days traveled"
        value={totalDays.toString()}
        sub={`${trips.length} ${trips.length === 1 ? "trip" : "trips"} logged`}
      />
      <Stat
        label="Avg. cultural distance"
        value={avgCD.toFixed(1)}
        sub="across all trips"
      />
      <Stat
        label="Furthest cultural reach"
        value={furthest ? Math.round(furthest.cd).toString() : "—"}
        sub={furthest ? `${furthest.country} · CD` : "no trips yet"}
      />
    </div>
  );
}

export default memo(StatsPanel);
