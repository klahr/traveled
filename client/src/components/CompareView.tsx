import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { fetchCountries } from "../api";
import { loadShared } from "../lib/account";
import { migrateTrips, rankFor, totalKRI, tripStats } from "../lib/kri";
import type { Trip } from "../types";
import ScoreArc from "./ScoreArc";

const CultureGlobe = lazy(() => import("./CultureGlobe"));

const THEME_KEY = "kri.theme";
const TRIPS_KEY = "kri.trips";
const HOME_KEY = "kri.home";

// Both logs are re-based onto the data set's cultural centroid (a synthetic,
// home-independent reference point served by the API) rather than onto either
// side's home. Cultural distance is home-relative, so scoring from one side's
// home would let argument order decide the winner — and would advantage whoever
// happens to come from a culturally isolated country. The centroid is neutral
// and identical for both, so the comparison is symmetric. See centroidHome in
// server/main.go.
const COMPARE_BASIS = "CENTROID";

interface Side {
  label: string;
  isLocal: boolean;
  home: string;
  homeName: string; // display name of this side's real home (for the globe marker)
  trips: Trip[]; // re-based onto the centroid basis
  kri: number;
  codes: string[];
  countries: Map<string, string>; // code -> name
}

function readLocalTrips(): Trip[] {
  try {
    const raw = localStorage.getItem(TRIPS_KEY);
    return raw ? migrateTrips(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

// A raw side before re-basing: where the trips came from.
interface RawSide {
  isLocal: boolean;
  home: string;
  trips: Trip[];
}

export default function CompareView({ tokens }: { tokens: string[] }) {
  const [sides, setSides] = useState<[Side, Side] | null>(null);
  const [homeName, setHomeName] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const theme = (localStorage.getItem(THEME_KEY) as "dark" | "light") ?? "dark";

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    let cancelled = false;

    async function loadRaw(token: string | null): Promise<RawSide> {
      if (token === null) {
        return { isLocal: true, home: localStorage.getItem(HOME_KEY) ?? "SE", trips: readLocalTrips() };
      }
      const s = await loadShared(token);
      return { isLocal: false, home: s.home, trips: s.trips };
    }

    // One token → You (local) vs them. Two tokens → the two shared logs.
    const specs: (string | null)[] =
      tokens.length >= 2 ? [tokens[0], tokens[1]] : [null, tokens[0]];

    (async () => {
      try {
        const raws = await Promise.all(specs.map(loadRaw));
        if (cancelled) return;
        // Symmetric comparison: re-base both onto the neutral cultural centroid
        // (see COMPARE_BASIS) rather than either side's home, so the verdict
        // doesn't depend on argument order or on how isolated a home is.
        const data = await fetchCountries(COMPARE_BASIS);
        if (cancelled) return;
        setHomeName(data.homeName);
        const cdByCode = new Map(data.countries.map((c) => [c.code, { cd: c.cd, country: c.country }]));

        const build = (raw: RawSide, fallbackLabel: string): Side => {
          // Re-base onto the centroid and drop codes that name no real country,
          // so a crafted share/compare blob can't pad a side's KRI with
          // fabricated countries (see migrateTrips / aggregateByCountry).
          const rebased = raw.trips.flatMap((t) => {
            const c = cdByCode.get(t.code);
            return c ? [{ ...t, cd: c.cd, country: c.country }] : [];
          });
          const countries = new Map<string, string>();
          for (const t of rebased) countries.set(t.code, t.country);
          return {
            label: raw.isLocal ? "You" : fallbackLabel,
            isLocal: raw.isLocal,
            home: raw.home,
            homeName: cdByCode.get(raw.home)?.country ?? raw.home,
            trips: rebased,
            kri: totalKRI(rebased),
            codes: [...countries.keys()],
            countries,
          };
        };

        // Distinguish labels when both are shared with the same home.
        const nameFor = (raw: RawSide, i: number) => {
          const hn = cdByCode.get(raw.home)?.country ?? raw.home;
          return raws[0].isLocal ? hn : `${hn}${raws[0].home === raws[1].home ? ` (${i === 0 ? "A" : "B"})` : ""}`;
        };

        setSides([build(raws[0], nameFor(raws[0], 0)), build(raws[1], nameFor(raws[1], 1))]);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Couldn't load the logs.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [tokens]);

  const venn = useMemo(() => {
    if (!sides) return null;
    const [a, b] = sides;
    const aSet = new Set(a.codes);
    const bSet = new Set(b.codes);
    const both: string[] = [];
    const onlyA: string[] = [];
    const onlyB: string[] = [];
    for (const code of a.codes) (bSet.has(code) ? both : onlyA).push(code);
    for (const code of b.codes) if (!aSet.has(code)) onlyB.push(code);
    return { both, onlyA, onlyB };
  }, [sides]);

  const ownPath = location.pathname;

  if (loading) {
    return (
      <div className="mx-auto grid min-h-[60vh] max-w-6xl place-items-center px-4">
        <p className="mono text-sm text-[var(--text-dim)]">Loading comparison…</p>
      </div>
    );
  }
  if (error || !sides || !venn) {
    return (
      <div className="mx-auto grid min-h-[60vh] max-w-6xl place-items-center px-4 text-center">
        <div>
          <p className="heading mb-2 text-xl text-[var(--heading)]">Can&rsquo;t compare these logs</p>
          <p className="mb-6 text-sm text-[var(--text-dim)]">{error ?? "One of the links is invalid."}</p>
          <a
            href={ownPath}
            className="rounded-xl px-4 py-2 text-sm font-semibold text-[#0e1525]"
            style={{ background: "linear-gradient(135deg, var(--color-brass-soft), var(--color-brass))" }}
          >
            Chart your own →
          </a>
        </div>
      </div>
    );
  }

  const [a, b] = sides;
  const lead = a.kri - b.kri;
  const leader = lead === 0 ? null : lead > 0 ? a : b;
  const nameCountry = (code: string) => a.countries.get(code) ?? b.countries.get(code) ?? code;
  // Stable object identity so the globe's (expensive) recolor effect only runs
  // when the membership sets actually change, not on every parent re-render.
  const compare = useMemo(
    () => ({ aCodes: a.codes, bCodes: b.codes, labelA: a.label, labelB: b.label }),
    [a.codes, b.codes, a.label, b.label],
  );

  return (
    <div className="relative z-10 mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="eyebrow mb-2 flex items-center gap-2">
            <span aria-hidden>◍</span> Traveled · head-to-head
          </div>
          <h1 className="heading text-3xl font-bold text-[var(--heading)] sm:text-4xl">
            <span style={{ color: "var(--color-teal)" }}>{a.label}</span>{" "}
            <span className="text-[var(--text-dim)]">vs</span>{" "}
            <span style={{ color: "var(--color-coral)" }}>{b.label}</span>
          </h1>
          <p className="mt-2 max-w-lg text-sm text-[var(--text-dim)]">
            Cultural distance is measured from{" "}
            <span className="text-[var(--text)]">{homeName}</span> — a neutral
            midpoint of all cultures — for both, so the scores are directly
            comparable no matter where either traveller is from.
          </p>
        </div>
        <a
          href={ownPath}
          className="mt-2 shrink-0 rounded-xl px-4 py-2 text-sm font-semibold text-[#0e1525]"
          style={{ background: "linear-gradient(135deg, var(--color-brass-soft), var(--color-brass))" }}
        >
          Chart your own →
        </a>
      </header>

      {/* Head-to-head KRI */}
      <section className="panel rise mb-6 p-6">
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
          {[a, b].map((s, i) => (
            <div key={i} className="flex flex-col items-center">
              <div className="eyebrow mb-2" style={{ color: i === 0 ? "var(--color-teal)" : "var(--color-coral)" }}>
                {s.label}
              </div>
              <ScoreArc kri={s.kri} />
            </div>
          ))}
        </div>
        <p className="mt-4 text-center text-sm text-[var(--text-dim)]">
          {leader ? (
            <>
              <span className="text-[var(--heading)]">{leader.label}</span> leads by{" "}
              <span className="mono text-[var(--heading)]">{Math.abs(lead).toFixed(0)}</span> KRI (
              {rankFor(a.kri).current.label} vs {rankFor(b.kri).current.label})
            </>
          ) : (
            <>Dead even — both at {a.kri.toFixed(0)} KRI.</>
          )}
        </p>
      </section>

      {/* Overlay globe */}
      <section className="panel rise mb-6 overflow-hidden p-6">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="heading text-lg font-semibold text-[var(--heading)]">Where you&rsquo;ve overlapped</h2>
          <div className="flex items-center gap-3 text-xs text-[var(--text-dim)]">
            <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: "var(--color-brass)" }} /> both</span>
            <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: "var(--color-teal)" }} /> {a.label}</span>
            <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: "var(--color-coral)" }} /> {b.label}</span>
          </div>
        </div>
        <Suspense fallback={<div className="grid place-items-center text-sm text-[var(--text-dim)]" style={{ height: 460 }}>Spinning up the globe…</div>}>
          <CultureGlobe
            trips={a.trips}
            home={a.home}
            homeName={a.homeName}
            theme={theme}
            compare={compare}
          />
        </Suspense>
      </section>

      {/* Country Venn */}
      <section className="panel rise mb-6 p-6">
        <h2 className="heading mb-4 text-lg font-semibold text-[var(--heading)]">Countries</h2>
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-3">
          {[
            { title: "Both", codes: venn.both, color: "var(--color-brass)" },
            { title: `Only ${a.label}`, codes: venn.onlyA, color: "var(--color-teal)" },
            { title: `Only ${b.label}`, codes: venn.onlyB, color: "var(--color-coral)" },
          ].map((col) => (
            <div key={col.title}>
              <div className="eyebrow mb-2 flex items-center gap-2">
                <span className="inline-block h-2 w-2 rounded-full" style={{ background: col.color }} />
                {col.title} <span className="mono text-[var(--text-dim)]">{col.codes.length}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {col.codes.length === 0 && <span className="text-xs text-[var(--text-dim)]">—</span>}
                {col.codes.map((code) => (
                  <span key={code} className="rounded-md px-2 py-0.5 text-xs" style={{ background: "var(--surface-2)", color: "var(--text)" }}>
                    {nameCountry(code)}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Stat comparison */}
      <section className="panel rise p-6">
        <h2 className="heading mb-4 text-lg font-semibold text-[var(--heading)]">By the numbers</h2>
        <StatTable a={a} b={b} />
      </section>
    </div>
  );
}

function StatTable({ a, b }: { a: Side; b: Side }) {
  const sa = tripStats(a.trips);
  const sb = tripStats(b.trips);
  const rows: { label: string; a: string; b: string; aWins: boolean | null }[] = [
    { label: "KRI", a: a.kri.toFixed(0), b: b.kri.toFixed(0), aWins: a.kri === b.kri ? null : a.kri > b.kri },
    { label: "Countries", a: String(a.codes.length), b: String(b.codes.length), aWins: a.codes.length === b.codes.length ? null : a.codes.length > b.codes.length },
    { label: "Total days", a: String(sa.totalDays), b: String(sb.totalDays), aWins: sa.totalDays === sb.totalDays ? null : sa.totalDays > sb.totalDays },
    { label: "Avg. cultural distance", a: sa.avgCD.toFixed(1), b: sb.avgCD.toFixed(1), aWins: sa.avgCD === sb.avgCD ? null : sa.avgCD > sb.avgCD },
    { label: "Furthest reach", a: sa.furthest?.country ?? "—", b: sb.furthest?.country ?? "—", aWins: null },
  ];
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="eyebrow text-left">
          <th className="pb-3 font-normal" />
          <th className="pb-3 text-right font-normal" style={{ color: "var(--color-teal)" }}>{a.label}</th>
          <th className="pb-3 text-right font-normal" style={{ color: "var(--color-coral)" }}>{b.label}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label} className="border-t">
            <td className="py-3 text-[var(--text-dim)]">{r.label}</td>
            <td className="mono py-3 text-right" style={{ color: r.aWins === true ? "var(--color-teal)" : "var(--heading)", fontWeight: r.aWins === true ? 700 : 400 }}>{r.a}</td>
            <td className="mono py-3 text-right" style={{ color: r.aWins === false ? "var(--color-coral)" : "var(--heading)", fontWeight: r.aWins === false ? 700 : 400 }}>{r.b}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
