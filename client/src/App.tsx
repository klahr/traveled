import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { fetchCountries } from "./api";
import type { Country, Trip } from "./types";
import { totalKRI } from "./lib/kri";
import SearchableSelect from "./components/SearchableSelect";
import ScoreArc from "./components/ScoreArc";
import TripForm from "./components/TripForm";
import TripsTable from "./components/TripsTable";
import StatsPanel from "./components/StatsPanel";
import ImpactChart from "./components/ImpactChart";
import Formula from "./components/Formula";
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

const HOME_KEY = "kri.home";
const TRIPS_KEY = "kri.trips";
const THEME_KEY = "kri.theme";

// A tiny id generator (no crypto dependency needed for local rows).
let seq = 0;
function newId() {
  seq += 1;
  return `${Date.now().toString(36)}-${seq}`;
}

export default function App() {
  const [home, setHome] = useState<string>(() => localStorage.getItem(HOME_KEY) ?? "SE");
  const [homeName, setHomeName] = useState<string>("Sweden");
  const [countries, setCountries] = useState<Country[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [theme, setTheme] = useState<"dark" | "light">(
    () => (localStorage.getItem(THEME_KEY) as "dark" | "light") ?? "dark",
  );

  const [trips, setTrips] = useState<Trip[]>(() => {
    try {
      const raw = localStorage.getItem(TRIPS_KEY);
      return raw ? (JSON.parse(raw) as Trip[]) : [];
    } catch {
      return [];
    }
  });

  // Anonymous progress sync: `code` is the recovery token (null = local only).
  const [code, setCode] = useState<string | null>(() => getStoredCode());
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("idle");
  const [shareToken, setShareToken] = useState<string | null>(() => getStoredShare());
  // Until hydrated, we hold off auto-saving so the startup pull can't be
  // clobbered by an initial push of stale local state.
  const [hydrated, setHydrated] = useState(false);

  // Theme: reflect onto <html> and persist.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem(TRIPS_KEY, JSON.stringify(trips));
  }, [trips]);

  useEffect(() => {
    localStorage.setItem(HOME_KEY, home);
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
        const byCode = new Map(data.countries.map((c) => [c.code, c]));
        setTrips((prev) =>
          prev.map((t) => {
            const c = byCode.get(t.code);
            return c ? { ...t, cd: c.cd, country: c.country } : t;
          }),
        );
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
    (code: string, days: number, multiRegion: boolean) => {
      const c = countries.find((x) => x.code === code);
      if (!c) return;
      setTrips((prev) => [
        { id: newId(), code: c.code, country: c.country, cd: c.cd, days, multiRegion },
        ...prev,
      ]);
    },
    [countries],
  );

  const deleteTrip = useCallback((id: string) => {
    setTrips((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const kri = useMemo(() => totalKRI(trips), [trips]);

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
            Cultural distance isn't measured in kilometers. Log your trips and
            chart how far you've ventured across the world's cultural map — from{" "}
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
          Couldn't reach the culture server: {error}. Is the Go backend running
          on port 8080?
        </div>
      )}

      {/* ── Cultural globe ───────────────────────────────────── */}
      <section className="panel rise mb-6 overflow-hidden p-6">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="heading text-lg font-semibold text-[var(--heading)]">
            Your cultural globe
          </h2>
          <div className="flex items-center gap-3 text-xs text-[var(--text-dim)]">
            <span className="eyebrow">cultural distance</span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: "var(--color-teal)" }} /> near
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: "var(--color-brass)" }} /> mid
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: "var(--color-coral)" }} /> far
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full ring-1 ring-[var(--color-brass)]" style={{ background: "var(--heading)" }} /> {homeName}
            </span>
          </div>
        </div>
        <Suspense
          fallback={
            <div
              className="grid place-items-center text-sm text-[var(--text-dim)]"
              style={{ height: 460 }}
            >
              Spinning up the globe…
            </div>
          }
        >
          <CultureGlobe trips={trips} home={home} homeName={homeName} theme={theme} />
        </Suspense>
      </section>

      {/* ── Main grid ────────────────────────────────────────── */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[380px_1fr]">
        {/* Left column: log a trip */}
        <aside className="space-y-6">
          <section className="panel rise p-6">
            <h2 className="heading mb-5 text-lg font-semibold text-[var(--heading)]">
              Log a trip
            </h2>
            {loading ? (
              <p className="mono text-sm text-[var(--text-dim)]">Loading countries…</p>
            ) : (
              <TripForm countries={countries} onAdd={addTrip} />
            )}
          </section>

          <section className="panel rise p-6">
            <div className="eyebrow mb-4">Standing</div>
            <ScoreArc kri={kri} />
          </section>

          <section className="panel rise p-6">
            <div className="eyebrow mb-4">Progress</div>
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
          </section>
        </aside>

        {/* Right column: dashboard */}
        <main className="space-y-6">
          <section className="rise">
            <StatsPanel trips={trips} />
          </section>

          <section className="panel rise p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="heading text-lg font-semibold text-[var(--heading)]">
                Travel log
              </h2>
              <span className="mono text-xs text-[var(--text-dim)]">
                {trips.length} {trips.length === 1 ? "entry" : "entries"}
              </span>
            </div>
            <TripsTable trips={trips} onDelete={deleteTrip} />
          </section>

          {trips.length > 0 && (
            <section className="panel rise p-6">
              <div className="mb-1 flex items-baseline justify-between">
                <h2 className="heading text-lg font-semibold text-[var(--heading)]">
                  Trip impact
                </h2>
                <span className="eyebrow">score contribution</span>
              </div>
              <p className="mb-5 text-sm text-[var(--text-dim)]">
                Which destinations stretched your cultural range the most —
                trips are pooled by country, and the percentage is each one's
                share of your total KRI.
              </p>
              <ImpactChart trips={trips} />
            </section>
          )}
        </main>
      </div>

      <footer className="mt-12 border-t pt-8">
        <div className="eyebrow mb-3">How the score works</div>

        <div className="mb-6 space-y-3 overflow-x-auto text-[var(--heading)]">
          <Formula
            tex={String.raw`\text{Country score} = \textcolor{#4fb0a5}{\text{CD}} \times \textcolor{#c8a24b}{\log_{10}(\text{total days} + 1)} \times \textcolor{#e2664f}{\text{region factor}}`}
          />
          <Formula
            tex={String.raw`\text{KRI} = \sum_{\text{countries}} \text{Country score}`}
          />
        </div>

        <div className="grid max-w-3xl grid-cols-1 gap-x-8 gap-y-4 text-sm text-[var(--text-dim)] sm:grid-cols-3">
          <p>
            <span className="mono font-bold" style={{ color: "var(--color-teal)" }}>CD</span>{" "}
            is how <em>culturally</em> far the place is from home — not miles, but
            differences in things like how people handle rules, family, and risk.
            0 means &ldquo;basically home,&rdquo; 100 means &ldquo;about as different as Earth gets.&rdquo;
          </p>
          <p>
            The <span className="mono font-bold" style={{ color: "var(--color-brass)" }}>log</span>{" "}
            bit is why 100 days isn&rsquo;t 100× one day. Your first days abroad teach
            you the most; after a while it levels off. All your days in a country
            are pooled first, so ten quick hops count the same as one long stay —
            no gaming it by splitting trips.
          </p>
          <p>
            The <span className="mono font-bold" style={{ color: "var(--color-coral)" }}>region factor</span>{" "}
            is a little nudge: stay put and it&rsquo;s ×1.0, roam across several regions
            and it&rsquo;s ×1.3. Covering more ground stretches you more, so it earns a
            bit extra.
          </p>
        </div>

        <p className="mt-6 max-w-3xl text-sm text-[var(--text-dim)]">
          Add up every country&rsquo;s score and that&rsquo;s your <span className="text-[var(--text)]">KRI</span> —
          one number for how far you&rsquo;ve wandered across the world&rsquo;s cultural map.
        </p>

        <div className="mt-8 max-w-3xl border-t pt-8">
          <div className="eyebrow mb-3">How cultural distance is measured</div>
          <div className="mb-4 overflow-x-auto text-[var(--heading)]">
            <Formula
              tex={String.raw`\textcolor{#4fb0a5}{\text{CD}} = \frac{\sqrt{\sum_{i=1}^{8}\left(h_i - c_i\right)^2}}{d_{\max}} \times 100`}
            />
          </div>
          <p className="text-sm leading-relaxed text-[var(--text-dim)]">
            Each country is a point in 8 cultural dimensions (Hofstede + the World
            Values Survey), each scored 0–100.{" "}
            <Formula display={false} tex={String.raw`h_i`} /> and{" "}
            <Formula display={false} tex={String.raw`c_i`} /> are your home&rsquo;s
            and the destination&rsquo;s scores on dimension{" "}
            <Formula display={false} tex={String.raw`i`} />; the numerator is the
            straight-line (Euclidean) distance between the two points. Dividing by{" "}
            <Formula display={false} tex={String.raw`d_{\max}`} /> — the largest
            distance between any two countries in the data set — rescales CD to
            0–100, so the most culturally different pair on record sits at exactly
            100.
          </p>
        </div>
      </footer>
    </div>
  );
}
