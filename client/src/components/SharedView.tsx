import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { fetchCountries } from "../api";
import { compareUrl, extractShareToken, loadShared } from "../lib/account";
import { rebaseTrips, totalKRI } from "../lib/kri";
import { type CdScale, cdScale } from "../lib/cdColor";
import { DEFAULT_HOME, applyTheme, readTheme } from "../lib/storage";
import type { Trip } from "../types";
import ScoreArc from "./ScoreArc";
import StatsPanel from "./StatsPanel";
import ImpactChart from "./ImpactChart";
import TripsTable from "./TripsTable";
import { ChartYourOwnLink, GlobeFallback } from "./ui";

const CultureGlobe = lazy(() => import("./CultureGlobe"));

// Read-only dashboard rendered when the app is opened with ?share=<token>.
// It shows someone else's progress — globe, stats, and trip log — with no
// editing controls and no account panel.
export default function SharedView({ token }: { token: string }) {
  const [trips, setTrips] = useState<Trip[]>([]);
  const [home, setHome] = useState(DEFAULT_HOME);
  const [homeName, setHomeName] = useState("");
  // near/mid/far as measured from the shared log's home — the viewer reads the
  // owner's colors, not their own. Undefined until the country list lands (and
  // on the fallback path below, where there is no distribution to derive from),
  // which leaves the absolute breakpoints in force.
  const [scale, setScale] = useState<CdScale | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [otherLink, setOtherLink] = useState("");
  const theme = readTheme();

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    let cancelled = false;
    loadShared(token)
      .then((state) => {
        if (cancelled) return;
        setHome(state.home);
        // Re-base onto the shared log's home, exactly as the dashboard and the
        // compare view do. Two reasons this matters here and not just there:
        //
        //  - The blob is opaque to the server, so its CD values are whatever the
        //    owner's browser last wrote. Displaying them unchanged meant a shared
        //    log could show stale distances the owner no longer sees — and any
        //    fabricated country code was scored as a real destination, each one
        //    claiming its own breadth slot.
        //  - The viewer should see the same numbers the owner does.
        //
        // On a failed fetch we fall back to the stored trips rather than showing
        // an empty log; that path is display-only and can't be reached by anyone
        // but the owner of the link.
        return fetchCountries(state.home)
          .then((d) => {
            if (cancelled) return;
            setHomeName(d.homeName);
            setScale(cdScale(d.countries.map((c) => c.cd), d.homeName));
            const cdByCode = new Map(
              d.countries.map((c) => [c.code, { cd: c.cd, country: c.country }]),
            );
            setTrips(rebaseTrips(state.trips, cdByCode));
          })
          .catch(() => {
            if (cancelled) return;
            setHomeName(state.home);
            setTrips(state.trips);
          });
      })
      .catch((e: Error) => !cancelled && setError(e.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [token]);

  const kri = useMemo(() => totalKRI(trips), [trips]);
  const ownPath = location.pathname; // link back to a fresh, editable app

  if (loading) {
    return (
      <div className="mx-auto grid min-h-[60vh] max-w-6xl place-items-center px-4">
        <p className="mono text-sm text-[var(--text-dim)]">Loading shared travel log…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto grid min-h-[60vh] max-w-6xl place-items-center px-4 text-center">
        <div>
          <p className="heading mb-2 text-xl text-[var(--heading)]">Can’t open this link</p>
          <p className="mb-6 text-sm text-[var(--text-dim)]">{error}</p>
          <ChartYourOwnLink href={ownPath} />
        </div>
      </div>
    );
  }

  return (
    <div className="relative z-10 mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="eyebrow mb-2 flex items-center gap-2">
            <span aria-hidden>◍</span> Traveled · shared log
            <span
              className="rounded-md px-2 py-0.5 text-[10px] uppercase tracking-wide"
              style={{ background: "var(--surface-2)", color: "var(--text-dim)" }}
            >
              read-only
            </span>
          </div>
          <h1 className="heading text-3xl font-bold leading-[1.05] text-[var(--heading)] sm:text-4xl">
            How far someone has{" "}
            <span style={{ color: "var(--color-brass)" }}>traveled</span>
          </h1>
          <p className="mt-2 max-w-md text-sm text-[var(--text-dim)]">
            A cultural-distance travel log shared from{" "}
            <span className="text-[var(--text)]">{homeName || home}</span>. You’re
            viewing it read-only.
          </p>
        </div>
        <ChartYourOwnLink href={ownPath} className="mt-2 shrink-0" />
      </header>

      <main>
        {/* At a glance: the score leads, the globe illustrates it. Stats wait for
            a non-empty log, as on the dashboard. */}
        <div
          className={`mb-6 grid grid-cols-1 gap-6 ${trips.length > 0 ? "lg:grid-cols-[340px_1fr]" : ""}`}
        >
          <section className="panel rise p-6">
            <h2 className="eyebrow mb-4">Standing</h2>
            <ScoreArc kri={kri} />
          </section>
          {trips.length > 0 && (
            <div className="rise lg:self-center">
              <StatsPanel trips={trips} />
            </div>
          )}
        </div>

        <section className="panel rise mb-6 overflow-hidden p-6">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="heading text-lg font-semibold text-[var(--heading)]">Cultural globe</h2>
            <span className="eyebrow">colored by cultural distance</span>
          </div>
          <Suspense fallback={<GlobeFallback />}>
            <CultureGlobe trips={trips} home={home} homeName={homeName || home} theme={theme} scale={scale} />
          </Suspense>
        </section>

        <div className="space-y-6">
          <section className="panel rise p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="heading text-lg font-semibold text-[var(--heading)]">Travel log</h2>
              <span className="mono text-xs text-[var(--text-dim)]">
                {trips.length} {trips.length === 1 ? "entry" : "entries"}
              </span>
            </div>
            <TripsTable trips={trips} readOnly scale={scale} />
          </section>

          {trips.length > 0 && (
            <section className="panel rise p-6">
              <h2 className="heading mb-4 text-lg font-semibold text-[var(--heading)]">Trip impact</h2>
              <ImpactChart trips={trips} />
            </section>
          )}
        </div>

        {/* Compare entry, at the foot: it's an action to take after reading the
            log, and it navigates away from this page. */}
        <section className="panel rise mt-6 p-6">
          <h2 className="eyebrow mb-4">Compare</h2>
          <div className="flex max-w-2xl flex-wrap items-center gap-3">
            <a
              href={compareUrl([token])}
              className="rounded-xl border px-3 py-2 text-sm font-medium text-[var(--text)] transition-colors hover:border-[var(--color-brass)]"
            >
              Compare with my log →
            </a>
            <span className="text-xs text-[var(--text-dim)]">or</span>
            <form
              className="flex flex-1 flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const other = extractShareToken(otherLink);
                if (other) location.assign(compareUrl([token, other]));
              }}
            >
              <input
                value={otherLink}
                onChange={(e) => setOtherLink(e.target.value)}
                placeholder="paste another share link…"
                className="mono min-w-[180px] flex-1 rounded-xl border bg-transparent px-3 py-2 text-xs text-[var(--heading)] outline-none focus:border-[var(--color-brass)]"
                style={{ background: "var(--surface-2)" }}
              />
              <button
                type="submit"
                disabled={!otherLink.trim()}
                className="rounded-xl border px-3 py-2 text-sm font-medium text-[var(--text)] transition-colors hover:border-[var(--color-brass)] disabled:opacity-50"
              >
                Compare two links
              </button>
            </form>
          </div>
        </section>
      </main>
    </div>
  );
}
