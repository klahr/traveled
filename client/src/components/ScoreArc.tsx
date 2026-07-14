import { RANKS, rankFor } from "../lib/kri";

// Maps a raw KRI score to a 0..1 arc fraction using the rank thresholds as
// anchors, so each rank occupies an equal visual arc segment. This keeps the
// low end (where most casual travelers sit) readable while still climbing
// toward the open-ended top tier.
function scoreToFraction(kri: number): number {
  const anchors = [
    { s: RANKS[0].min, f: 0 }, // 0
    { s: RANKS[1].min, f: 1 / 3 }, // 124
    { s: RANKS[2].min, f: 2 / 3 }, // 615
    { s: RANKS[3].min, f: 1 }, // 1537
  ];
  if (kri >= anchors[anchors.length - 1].s) return 1;
  for (let i = 0; i < anchors.length - 1; i++) {
    const a = anchors[i];
    const b = anchors[i + 1];
    if (kri < b.s) {
      const t = (kri - a.s) / (b.s - a.s);
      return a.f + t * (b.f - a.f);
    }
  }
  return 0;
}

const SIZE = 260;
const STROKE = 14;
const R = (SIZE - STROKE) / 2 - 8;
const CX = SIZE / 2;
const CY = SIZE / 2;
const START = 135; // degrees
const SWEEP = 270; // degrees of usable arc

function polar(deg: number): [number, number] {
  const rad = (deg * Math.PI) / 180;
  return [CX + R * Math.cos(rad), CY + R * Math.sin(rad)];
}

function arcPath(fromDeg: number, toDeg: number): string {
  const [x1, y1] = polar(fromDeg);
  const [x2, y2] = polar(toDeg);
  const large = toDeg - fromDeg > 180 ? 1 : 0;
  return `M ${x1} ${y1} A ${R} ${R} 0 ${large} 1 ${x2} ${y2}`;
}

export default function ScoreArc({ kri }: { kri: number }) {
  const frac = scoreToFraction(kri);
  const { current, next, index } = rankFor(kri);
  const arcLen = (SWEEP / 360) * 2 * Math.PI * R;

  // Progress toward the next rank, for the caption under the gauge.
  const toNext =
    next != null ? Math.max(0, next.min - kri) : 0;

  return (
    <div className="flex flex-col items-center">
      <div className="relative" style={{ width: SIZE, height: SIZE }}>
        <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`}>
          <defs>
            <linearGradient id="arcgrad" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="var(--color-teal)" />
              <stop offset="55%" stopColor="var(--color-brass)" />
              <stop offset="100%" stopColor="var(--color-coral)" />
            </linearGradient>
          </defs>

          {/* Track */}
          <path
            d={arcPath(START, START + SWEEP)}
            fill="none"
            stroke="var(--line)"
            strokeWidth={STROKE}
            strokeLinecap="round"
          />

          {/* Progress */}
          <path
            d={arcPath(START, START + SWEEP)}
            fill="none"
            stroke="url(#arcgrad)"
            strokeWidth={STROKE}
            strokeLinecap="round"
            strokeDasharray={arcLen}
            strokeDashoffset={arcLen * (1 - frac)}
            style={{
              transition: "stroke-dashoffset 0.9s cubic-bezier(0.22,1,0.36,1)",
            }}
          />

          {/* Rank tick marks around the arc */}
          {RANKS.map((_, i) => {
            const f = i / (RANKS.length - 1);
            const [tx, ty] = polar(START + SWEEP * f);
            const on = i <= index;
            return (
              <circle
                key={i}
                cx={tx}
                cy={ty}
                r={4}
                fill={on ? "var(--color-brass-soft)" : "var(--surface)"}
                stroke={on ? "var(--color-brass)" : "var(--line)"}
                strokeWidth={2}
              />
            );
          })}
        </svg>

        {/* Center readout */}
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="eyebrow mb-1">KRI Score</span>
          <span
            className="mono leading-none"
            style={{ fontSize: "clamp(2.2rem, 2.6rem, 2.8rem)", color: "var(--heading)", fontWeight: 700 }}
          >
            {Math.round(kri)}
          </span>
          <span
            className="heading mt-2 text-center text-sm font-semibold"
            style={{ color: "var(--color-brass-soft)", maxWidth: 150 }}
          >
            {current.label}
          </span>
        </div>
      </div>

      <p className="mt-1 max-w-xs text-center text-sm text-[var(--text-dim)]">
        {current.blurb}
      </p>
      {next && (
        <p className="mono mt-2 text-xs text-[var(--text-dim)]">
          +{Math.round(toNext)} to <span style={{ color: "var(--color-brass)" }}>{next.label}</span>
        </p>
      )}
    </div>
  );
}
