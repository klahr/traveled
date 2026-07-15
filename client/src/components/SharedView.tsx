import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { fetchCountries } from "../api";
import { compareUrl, extractShareToken, loadShared } from "../lib/account";
import { totalKRI } from "../lib/kri";
import type { Trip } from "../types";
import ScoreArc from "./ScoreArc";
import StatsPanel from "./StatsPanel";
import ImpactChart from "./ImpactChart";
import TripsTable from "./TripsTable";

const CultureGlobe = lazy(() => import("./CultureGlobe"));

const THEME_KEY = "kri.theme";

// Read-only dashboard rendered when the app is opened with ?share=<token>.
// It shows someone else's progress — globe, stats, and trip log — with no
// editing controls and no account panel.
export default function SharedView({ token }: { token: string }) {
  const [trips, setTrips] = useState<Trip[]>([]);
  const [home, setHome] = useState("SE");
  const [homeName, setHomeName] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [otherLink, setOtherLink] = useState("");
  const theme = (localStorage.getItem(THEME_KEY) as "dark" | "light") ?? "dark";

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    let cancelled = false;
    loadShared(token)
      .then((state) => {
        if (cancelled) return;
        setTrips(state.trips);
        setHome(state.home);
        // Best-effort: resolve the home country's display name for the globe.
        return fetchCountries(state.home)
          .then((d) => !cancelled && setHomeName(d.homeName))
          .catch(() => !cancelled && setHomeName(state.home));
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
          <p className="heading mb-2 text-xl text-[var(--heading)]">Can&rsquo;t open this link</p>
          <p className="mb-6 text-sm text-[var(--text-dim)]">{error}</p>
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
            <span className="text-[var(--text)]">{homeName || home}</span>. You&rsquo;re
            viewing it read-only.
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

      {/* Compare entry */}
      <section className="panel rise mb-6 flex flex-wrap items-center gap-3 p-4">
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
      </section>

      <section className="panel rise mb-6 overflow-hidden p-6">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="heading text-lg font-semibold text-[var(--heading)]">Cultural globe</h2>
          <span className="eyebrow">colored by cultural distance</span>
        </div>
        <Suspense
          fallback={
            <div className="grid place-items-center text-sm text-[var(--text-dim)]" style={{ height: 460 }}>
              Spinning up the globe…
            </div>
          }
        >
          <CultureGlobe trips={trips} home={home} homeName={homeName || home} theme={theme} />
        </Suspense>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_340px]">
        <main className="space-y-6">
          <section className="rise">
            <StatsPanel trips={trips} />
          </section>

          <section className="panel rise p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="heading text-lg font-semibold text-[var(--heading)]">Travel log</h2>
              <span className="mono text-xs text-[var(--text-dim)]">
                {trips.length} {trips.length === 1 ? "entry" : "entries"}
              </span>
            </div>
            <TripsTable trips={trips} readOnly />
          </section>

          {trips.length > 0 && (
            <section className="panel rise p-6">
              <h2 className="heading mb-4 text-lg font-semibold text-[var(--heading)]">Trip impact</h2>
              <ImpactChart trips={trips} />
            </section>
          )}
        </main>

        <aside>
          <section className="panel rise p-6">
            <div className="eyebrow mb-4">Standing</div>
            <ScoreArc kri={kri} />
          </section>
        </aside>
      </div>
    </div>
  );
}
