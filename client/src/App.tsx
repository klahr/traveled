import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchCountries } from "./api";
import type { Country, Trip } from "./types";
import { rebaseTrips, totalKRI } from "./lib/kri";
import { cdScale } from "./lib/cdColor";
import {
  type Theme,
  applyTheme,
  readLocalHome,
  readLocalTrips,
  readTheme,
  writeLocalHome,
  writeLocalTrips,
} from "./lib/storage";
import SearchableSelect from "./components/SearchableSelect";
import ScoreArc from "./components/ScoreArc";
import TripForm from "./components/TripForm";
import TripsTable from "./components/TripsTable";
import StatsPanel from "./components/StatsPanel";
import ImpactChart from "./components/ImpactChart";
import Formula from "./components/Formula";
import { GlobeFallback } from "./components/ui";
import AccountPanel, { type SyncStatus } from "./components/AccountPanel";
import {
  ApiError,
  createAccount,
  createShare,
  getLocalUpdatedAt,
  getStoredCode,
  getStoredShare,
  loadState,
  revokeShare,
  saveState,
  setLocalUpdatedAt,
  setStoredCode,
  setStoredShare,
} from "./lib/account";

// Lazy-loaded: pulls in three.js / globe.gl only when the globe mounts, keeping
// the initial bundle small.
const CultureGlobe = lazy(() => import("./components/CultureGlobe"));

// A tiny id generator (no crypto dependency needed for local rows).
let seq = 0;
function newId() {
  seq += 1;
  return `${Date.now().toString(36)}-${seq}`;
}

export default function App() {
  const [home, setHome] = useState<string>(readLocalHome);
  const [homeName, setHomeName] = useState<string>("Sweden");
  const [countries, setCountries] = useState<Country[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(readTheme);

  const [trips, setTrips] = useState<Trip[]>(readLocalTrips);
  // Id of the trip currently open for editing in the log form (null = add mode).
  const [editingId, setEditingId] = useState<string | null>(null);
  const formRef = useRef<HTMLElement | null>(null);

  // Anonymous progress sync: `code` is the recovery token (null = local only).
  const [code, setCode] = useState<string | null>(() => getStoredCode());
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("idle");
  const [shareToken, setShareToken] = useState<string | null>(() => getStoredShare());
  // Until hydrated, we hold off auto-saving so the startup pull can't be
  // clobbered by an initial push of stale local state.
  const [hydrated, setHydrated] = useState(false);

  // Theme: reflect onto <html> and persist.
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    writeLocalTrips(trips);
  }, [trips]);

  useEffect(() => {
    writeLocalHome(home);
  }, [home]);

  // Persist the recovery code and share token locally.
  useEffect(() => {
    setStoredCode(code);
  }, [code]);

  useEffect(() => {
    setStoredShare(shareToken);
  }, [shareToken]);

  // On startup, if a code is stored, pull from the server first. Adopt the
  // server copy only if it's newer than what this device last synced; otherwise
  // keep local (it may hold unsaved edits) and let the auto-save push it up.
  // Auto-save stays disabled until this resolves, so the pull can't be raced.
  useEffect(() => {
    const stored = getStoredCode();
    if (!stored) {
      setHydrated(true);
      return;
    }
    let cancelled = false;
    loadState(stored)
      .then((remote) => {
        if (cancelled) return;
        if (remote.updatedAt > getLocalUpdatedAt()) {
          setTrips(remote.trips);
          setHome(remote.home);
          setLocalUpdatedAt(remote.updatedAt);
          setSyncStatus("saved");
        }
      })
      .catch(() => {
        /* offline or bad code — keep local; auto-save will retry later */
      })
      .finally(() => {
        if (!cancelled) setHydrated(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // While an account is active (and after hydration), debounce-save
  // {home, trips} to the server on any change, recording the server's new
  // timestamp. Conflicts across devices resolve last-writer-wins.
  useEffect(() => {
    if (!code || !hydrated) return;
    setSyncStatus("saving");
    const id = setTimeout(() => {
      saveState(code, { home, trips })
        .then((updatedAt) => {
          setLocalUpdatedAt(updatedAt);
          setSyncStatus("saved");
        })
        .catch(async (err) => {
          // The account behind this code no longer exists (e.g. the server's
          // data was reset). Re-provision transparently so local trips aren't
          // stranded, then keep syncing under the new code.
          if (err instanceof ApiError && err.status === 404) {
            try {
              const fresh = await createAccount();
              setLocalUpdatedAt(await saveState(fresh, { home, trips }));
              setShareToken(null); // old share pointed at the lost account
              setCode(fresh);
              setSyncStatus("saved");
            } catch {
              setSyncStatus("error");
            }
          } else {
            setSyncStatus("error");
          }
        });
    }, 700);
    return () => clearTimeout(id);
  }, [code, home, trips, hydrated]);

  const handleCreateAccount = useCallback(async () => {
    const newCode = await createAccount();
    // Setting the code triggers the debounced save above, pushing current
    // local trips up to the fresh account.
    setCode(newCode);
  }, []);

  const handleRestore = useCallback(async (inputCode: string) => {
    const remote = await loadState(inputCode);
    setTrips(remote.trips);
    setHome(remote.home); // re-fetches + re-bases CDs onto the restored home
    setLocalUpdatedAt(remote.updatedAt);
    setShareToken(null); // any local share belonged to the previous account
    setCode(inputCode);
  }, []);

  const handleForget = useCallback(() => {
    setCode(null);
    setLocalUpdatedAt(0);
    setShareToken(null);
    setSyncStatus("idle");
  }, []);

  const handleCreateShare = useCallback(async () => {
    if (!code) return;
    try {
      setShareToken(await createShare(code));
    } catch (err) {
      // Account lost server-side: re-create it, push local trips, then share.
      if (err instanceof ApiError && err.status === 404) {
        const fresh = await createAccount();
        setLocalUpdatedAt(await saveState(fresh, { home, trips }));
        setCode(fresh);
        setShareToken(await createShare(fresh));
      } else {
        throw err;
      }
    }
  }, [code, home, trips]);

  const handleStopShare = useCallback(async () => {
    if (code && shareToken) await revokeShare(code, shareToken);
    setShareToken(null);
  }, [code, shareToken]);

  // Fetch (and re-fetch) countries whenever the home country changes.
  // Existing trips are re-based onto the new home's cultural distances so the
  // whole dashboard stays internally consistent.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchCountries(home)
      .then((data) => {
        if (cancelled) return;
        setCountries(data.countries);
        setHomeName(data.homeName);
        // Re-base each trip onto the fresh home's cultural distances, dropping
        // any code that names no real country (see rebaseTrips).
        const cdByCode = new Map(
          data.countries.map((c) => [c.code, { cd: c.cd, country: c.country }]),
        );
        setTrips((prev) => rebaseTrips(prev, cdByCode));
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [home]);

  const addTrip = useCallback(
    (code: string, days: number, regionFactor: number) => {
      const c = countries.find((x) => x.code === code);
      if (!c) return;
      setTrips((prev) => [
        { id: newId(), code: c.code, country: c.country, cd: c.cd, days, regionFactor },
        ...prev,
      ]);
    },
    [countries],
  );

  const updateTrip = useCallback(
    (id: string, code: string, days: number, regionFactor: number) => {
      const c = countries.find((x) => x.code === code);
      if (!c) return;
      setTrips((prev) =>
        prev.map((t) =>
          t.id === id
            ? { ...t, code: c.code, country: c.country, cd: c.cd, days, regionFactor }
            : t,
        ),
      );
      setEditingId(null);
    },
    [countries],
  );

  const deleteTrip = useCallback((id: string) => {
    setTrips((prev) => prev.filter((t) => t.id !== id));
    // If the deleted trip was being edited, drop back to add mode.
    setEditingId((cur) => (cur === id ? null : cur));
  }, []);

  const startEdit = useCallback((id: string) => {
    setEditingId(id);
    // Bring the log form into view (it sits above the table on mobile).
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  // The trip being edited, if it still exists (a home change can rebase trips
  // out from under an active edit — fall back to add mode when it's gone).
  const editingTrip = useMemo(
    () => (editingId ? trips.find((t) => t.id === editingId) ?? null : null),
    [editingId, trips],
  );

  const kri = useMemo(() => totalKRI(trips), [trips]);

  // Where near/mid/far sit for this home, and the spread of distances they were
  // cut from. Derived from the freshly fetched country list, so it re-bases with
  // the home the same way the trips do; the globe, the destination picker and
  // the log's CD badges all share it, so their colors can't disagree.
  const scale = useMemo(
    () => cdScale(countries.map((c) => c.cd), homeName),
    [countries, homeName],
  );

  const hasTrips = trips.length > 0;

  // Destinations offered by the trip form: everywhere but home. Home sits at
  // cultural distance 0 from itself, so logging it can only ever score 0 — a row
  // that reads as a bug rather than a trip. The home picker in the masthead
  // still gets the full list (it has to, to display the current selection).
  //
  // One exception: a trip that names the current home stays selectable while
  // it's open for editing. That happens when you log a country and later make it
  // your home, and dropping it from the list would blank the destination field
  // mid-edit.
  const destinations = useMemo(
    () => countries.filter((c) => c.code !== home || c.code === editingTrip?.code),
    [countries, home, editingTrip],
  );

  // The trip form has two homes, and which one it takes says what the page is
  // for at that moment. With a log to read it's the left rail of the dashboard,
  // below the globe. With an empty log it moves up beside the score, above the
  // globe: on a first visit the only useful thing here is logging a trip, and it
  // has no business being two screens down. Declared once and placed below, so
  // the two positions can't drift apart.
  const logTripPanel = (
    <section ref={formRef} className="panel rise p-6 lg:self-start">
      <h2 className="heading mb-5 text-lg font-semibold text-[var(--heading)]">
        {editingTrip ? "Edit trip" : "Log a trip"}
      </h2>
      {loading ? (
        <p className="mono text-sm text-[var(--text-dim)]">Loading countries…</p>
      ) : (
        <TripForm
          countries={destinations}
          scale={scale}
          onAdd={addTrip}
          editing={editingTrip}
          onUpdate={updateTrip}
          onCancelEdit={() => setEditingId(null)}
        />
      )}
    </section>
  );

  return (
    <div className="relative z-10 mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      {/* ── Masthead ─────────────────────────────────────────── */}
      <header className="mb-10 flex flex-wrap items-end justify-between gap-6">
        <div>
          <div className="eyebrow mb-2 flex items-center gap-2">
            <span aria-hidden>◍</span> Kultur · Rese · Index
          </div>
          <h1 className="heading text-4xl font-bold leading-[1.05] text-[var(--heading)] sm:text-5xl">
            How far from home
            <br />
            have you <span style={{ color: "var(--color-brass)" }}>traveled</span>?
          </h1>
          <p className="mt-3 max-w-md text-sm text-[var(--text-dim)]">
            Cultural distance isn’t measured in kilometers. Log your trips and
            chart how far you’ve ventured across the world’s cultural map — from{" "}
            <span className="text-[var(--text)]">{homeName}</span>.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="min-w-[200px]">
            <label htmlFor="home-country" className="eyebrow mb-2 block">
              Home country
            </label>
            <SearchableSelect
              id="home-country"
              countries={countries}
              value={home}
              onChange={setHome}
              placeholder="Select home…"
            />
          </div>
          <button
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            aria-label="Toggle color theme"
            className="mt-6 shrink-0 rounded-xl border p-3 transition-colors hover:border-[var(--color-brass)]"
            style={{ background: "var(--surface-2)" }}
          >
            {theme === "dark" ? "☀︎" : "☾"}
          </button>
        </div>
      </header>

      {error && (
        <div
          className="mb-6 rounded-xl border p-4 text-sm"
          style={{ borderColor: "var(--color-coral)", color: "var(--color-coral)", background: "color-mix(in oklab, var(--color-coral) 12%, transparent)" }}
        >
          Couldn’t reach the culture server: {error}. Is the Go backend running
          on port 8080?
        </div>
      )}

      <main>
        {/* ── At a glance ──────────────────────────────────────── */}
        {/* The KRI is the headline of the whole page, so it leads — above the
            globe, which illustrates it. The compare view already opens on its two
            score arcs; this puts the dashboard on the same footing.

            Beside the score: the summary stats, or — before there's anything to
            summarise — the trip form. Four tiles all reading zero tell a first
            visitor nothing, and the arc alone would leave the row half empty. */}
        <div className="mb-6 grid grid-cols-1 gap-6 lg:grid-cols-[380px_1fr]">
          <section className="panel rise p-6">
            <h2 className="eyebrow mb-4">Standing</h2>
            <ScoreArc kri={kri} />
          </section>

          {hasTrips ? (
            /* Centered in its cell: two rows of tiles are still shorter than the
               arc, and stretching them to its height would leave them hollow. */
            <div className="rise lg:self-center">
              <StatsPanel trips={trips} />
            </div>
          ) : (
            logTripPanel
          )}
        </div>

        {/* ── Cultural globe ───────────────────────────────────── */}
        <section className="panel rise mb-6 overflow-hidden p-6">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="heading text-lg font-semibold text-[var(--heading)]">
              Your cultural globe
            </h2>
            <div className="flex items-center gap-3 text-xs text-[var(--text-dim)]">
              {/* The three bands are cut from this home's own spread of
                  distances, so the CD ranges behind them move with the home
                  picker. They're in the tooltips rather than the legend itself:
                  the colors are the useful part at a glance, and three numeric
                  ranges would crowd a row that already carries four items. */}
              <span className="eyebrow">cultural distance from {homeName}</span>
              <span className="flex items-center gap-1.5" title={`CD under ${Math.round(scale.nearMax)}`}>
                <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: "var(--color-teal)" }} /> near
              </span>
              <span className="flex items-center gap-1.5" title={`CD ${Math.round(scale.nearMax)}–${Math.round(scale.midMax)}`}>
                <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: "var(--color-brass)" }} /> mid
              </span>
              <span className="flex items-center gap-1.5" title={`CD over ${Math.round(scale.midMax)}`}>
                <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: "var(--color-coral)" }} /> far
              </span>
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-full ring-1 ring-[var(--color-brass)]" style={{ background: "var(--heading)" }} /> {homeName}
              </span>
            </div>
          </div>
          <Suspense fallback={<GlobeFallback />}>
            <CultureGlobe trips={trips} home={home} homeName={homeName} theme={theme} scale={scale} />
          </Suspense>
        </section>

        {/* ── Main grid ────────────────────────────────────────── */}
        {/* Two columns once there's a log to read — form on the left, log and
            charts on the right. Until then the form is up in the row above and
            this drops to one column, holding just the empty logbook card. */}
        <div className={`grid grid-cols-1 gap-6 ${hasTrips ? "lg:grid-cols-[380px_1fr]" : ""}`}>
          {hasTrips && logTripPanel}

          {/* Right column: dashboard */}
          <div className="space-y-6">
            <section className="panel rise p-6">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="heading text-lg font-semibold text-[var(--heading)]">
                  Travel log
                </h2>
                <span className="mono text-xs text-[var(--text-dim)]">
                  {trips.length} {trips.length === 1 ? "entry" : "entries"}
                </span>
              </div>
              <TripsTable trips={trips} onDelete={deleteTrip} onEdit={startEdit} editingId={editingId} scale={scale} />
            </section>

            {hasTrips && (
              <section className="panel rise p-6">
                <div className="mb-1 flex items-baseline justify-between">
                  <h2 className="heading text-lg font-semibold text-[var(--heading)]">
                    Trip impact
                  </h2>
                  <span className="eyebrow">score contribution</span>
                </div>
                <p className="mb-5 text-sm text-[var(--text-dim)]">
                  Which destinations stretched your cultural range the most —
                  trips are pooled by country, and each figure is that
                  destination’s actual contribution to your KRI, so the column
                  adds up to your score.
                </p>
                <ImpactChart trips={trips} />
              </section>
            )}
          </div>
        </div>

        {/* ── Saving, sharing, comparing ───────────────────────── */}
        {/* Plumbing rather than dashboard: it belongs after the log and the charts,
            not beside them. (It was already ordered last on mobile — this gives
            desktop the same reading order.) The inner cap keeps the recovery code
            and the two link fields at a readable measure in a full-width panel. */}
        <section className="panel rise mt-6 p-6">
          <h2 className="eyebrow mb-4">Progress</h2>
          <div className="max-w-2xl">
            <AccountPanel
              code={code}
              syncStatus={syncStatus}
              shareToken={shareToken}
              onCreate={handleCreateAccount}
              onRestore={handleRestore}
              onForget={handleForget}
              onCreateShare={handleCreateShare}
              onStopShare={handleStopShare}
            />
          </div>
        </section>
      </main>

      <footer className="mt-12 border-t pt-8">
        <h2 className="eyebrow mb-3">How the score works</h2>

        <div className="mb-6 space-y-3 overflow-x-auto text-[var(--heading)]">
          <Formula
            tex={String.raw`\text{Country score} = \textcolor{#4fb0a5}{\text{CD}} \times \textcolor{#c8a24b}{\log_{10}(\text{total days} + \tfrac12)} \times \textcolor{#e2664f}{\text{region factor}}`}
          />
          <Formula
            tex={String.raw`\text{KRI} = \sum_{i=1}^{N} \frac{s_{(i)}}{\sqrt{i}}`}
          />
        </div>

        <div className="grid max-w-3xl grid-cols-1 gap-x-8 gap-y-4 text-sm text-[var(--text-dim)] sm:grid-cols-3">
          <p>
            <span className="mono font-bold" style={{ color: "var(--color-teal)" }}>CD</span>{" "}
            is how <em>culturally</em> far the place is from home — not kilometers, but
            differences in things like how people handle rules, family, and risk.
            0 means “basically home,” 100 means “about as different as Earth gets.”
          </p>
          <p>
            The <span className="mono font-bold" style={{ color: "var(--color-brass)" }}>log</span>{" "}
            bit is why 100 days isn’t 100× one day. Your first days abroad teach
            you the most; after a while it levels off. All your days in a country
            are pooled first, so ten quick hops count the same as one long stay —
            no gaming it by splitting trips.
          </p>
          <p>
            The <span className="mono font-bold" style={{ color: "var(--color-coral)" }}>region factor</span>{" "}
            is a little nudge for how much you got around: one spot is ×1.0, up to
            all over the country at ×1.3, in a few steps between. Covering more ground
            stretches you more, so it earns a bit extra.
          </p>
        </div>

        <p className="mt-6 max-w-3xl text-sm text-[var(--text-dim)]">
          To get your <span className="text-[var(--text)]">KRI</span>, your countries are ranked from
          biggest score to smallest{" "}
          (<span className="mono">s<sub>(i)</sub></span> is the{" "}
          <span className="mono">i</span>-th biggest) and each counts a little less than the one above it —
          the top country in full, the next about ×0.7, then ×0.58, and so on. Going deep or reaching
          genuinely new cultures keeps its full weight, while collecting quick stamps in ever more
          countries gives less and less. The result is one number for how far you’ve wandered across
          the world’s cultural map.
        </p>

        <div className="mt-8 max-w-3xl border-t pt-8">
          <h2 className="eyebrow mb-3">How cultural distance is measured</h2>
          <div className="mb-4 overflow-x-auto text-[var(--heading)]">
            <Formula
              tex={String.raw`\textcolor{#4fb0a5}{\text{CD}} = \frac{\sqrt{\sum_{i=1}^{8}\left(h_i - c_i\right)^2}}{d_{\max}} \times 100`}
            />
          </div>
          <p className="text-sm leading-relaxed text-[var(--text-dim)]">
            Each country is a point in 8 cultural dimensions ({" "}
            <a
              className="underline decoration-dotted underline-offset-2 hover:opacity-80"
              style={{ color: "var(--color-teal)" }}
              href="https://en.wikipedia.org/wiki/Hofstede%27s_cultural_dimensions_theory"
              target="_blank"
              rel="noopener noreferrer"
            >
              Hofstede
            </a>{" "}
            + the{" "}
            <a
              className="underline decoration-dotted underline-offset-2 hover:opacity-80"
              style={{ color: "var(--color-teal)" }}
              href="https://en.wikipedia.org/wiki/World_Values_Survey"
              target="_blank"
              rel="noopener noreferrer"
            >
              World Values Survey
            </a>
            ), each scored 0–100.{" "}
            <Formula display={false} tex={String.raw`h_i`} /> and{" "}
            <Formula display={false} tex={String.raw`c_i`} /> are your home’s
            and the destination’s scores on dimension{" "}
            <Formula display={false} tex={String.raw`i`} />; the numerator is the
            straight-line ({" "}
            <a
              className="underline decoration-dotted underline-offset-2 hover:opacity-80"
              style={{ color: "var(--color-teal)" }}
              href="https://en.wikipedia.org/wiki/Euclidean_distance"
              target="_blank"
              rel="noopener noreferrer"
            >
              Euclidean
            </a>
            ) distance between the two points. Dividing by{" "}
            <Formula display={false} tex={String.raw`d_{\max}`} /> — the largest
            distance between any two countries in the data set — rescales CD to
            0–100, so the most culturally different pair on record sits at exactly
            100.
          </p>
          <p className="mt-4 text-sm leading-relaxed text-[var(--text-dim)]">
            The <span className="text-[var(--text)]">near / mid / far</span>{" "}
            colors on the globe and in your log read that number{" "}
            <em>against your own home</em>, not against a fixed cutoff. Because
            CD is scaled to the most different pair on Earth, a home that sits
            off on its own — {" "}
            <span className="text-[var(--text)]">Sweden</span> is the extreme
            case — puts nearly the whole world past any absolute “far” line, and
            everything but the neighbours ends up one color. So the three bands
            are cut from the spread of distances you actually have available:
            near is the closest slice of the world <em>as seen from home</em>,
            far the genuinely distant end. The number itself never moves — only
            where the colors change.
          </p>
          <p className="mt-4 text-sm leading-relaxed text-[var(--text-dim)]">
            One thing to keep in mind: everything is measured{" "}
            <em>from where you call home</em>. The very same trips read as bigger
            from a culturally out-of-the-way home and smaller from a central one —
            so your KRI is personal to your vantage point, not a leaderboard number
            you can hold up against someone whose home differs. The rank tiers are
            tuned for the default home ({" "}
            <span className="text-[var(--text)]">Sweden</span>, which happens to sit
            unusually far from most other cultures). Head-to-head{" "}
            <span className="text-[var(--text)]">Compare</span> sidesteps this by
            scoring both logs from the same neutral center instead.
          </p>
        </div>
      </footer>
    </div>
  );
}
