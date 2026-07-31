import { useEffect, useMemo, useRef, useState } from "react";
import type { Country } from "../types";
import { type CdScale, cdCloserThan, cdTier } from "../lib/cdColor";

interface Props {
  countries: Country[];
  value: string | null;
  onChange: (code: string) => void;
  placeholder: string;
  // When true, each option shows its CD readout (used in the trip form).
  showCD?: boolean;
  // The home's distance scale, for coloring and ranking those readouts. Only
  // meaningful alongside showCD.
  scale?: CdScale;
  id?: string;
}

// Fold a string for search: strip diacritics and punctuation, lowercase, and
// collapse whitespace. So "Türkiye" → "turkiye", "Côte d'Ivoire" → "cote d
// ivoire", "St. Lucia" → "st lucia" — making the picker accent/punctuation
// insensitive.
function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Common English exonyms / alternate spellings that don't substring-match the
// display name (which uses endonyms/official names), keyed by ISO code. These
// are extra search terms only — the displayed name is unchanged.
const SEARCH_ALIASES: Record<string, string[]> = {
  TR: ["turkey"],
  CI: ["ivory coast"],
  US: ["usa", "america", "united states of america"],
  GB: ["uk", "britain", "great britain", "england"],
  AE: ["uae"],
  CZ: ["czech republic"],
  SZ: ["swaziland"],
  NL: ["holland"],
  PS: ["palestine"],
  VA: ["holy see"],
  CD: ["drc", "democratic republic of the congo", "zaire"],
  CG: ["republic of the congo"],
  TL: ["east timor"],
  CV: ["cabo verde"],
  KN: ["saint kitts and nevis"],
  LC: ["saint lucia"],
  VC: ["saint vincent and the grenadines"],
};

// An accessible, searchable country picker. Filters by name (accent- and
// punctuation-insensitive), common English aliases, or ISO code; supports full
// keyboard navigation, and closes on outside click / Escape.
export default function SearchableSelect({
  countries,
  value,
  onChange,
  placeholder,
  showCD = false,
  scale,
  id,
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const selected = countries.find((c) => c.code === value) ?? null;

  const filtered = useMemo(() => {
    const q = fold(query);
    if (!q) return countries;
    const rawCode = query.trim().toLowerCase();
    return countries.filter((c) => {
      if (c.code.toLowerCase().includes(rawCode)) return true;
      const hay = [fold(c.country), ...(SEARCH_ALIASES[c.code] ?? []).map(fold)].join(" ");
      return hay.includes(q);
    });
  }, [countries, query]);

  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  useEffect(() => {
    setActive(0);
  }, [query, open]);

  // Keep the highlighted option scrolled into view.
  useEffect(() => {
    const el = listRef.current?.children[active] as HTMLElement | undefined;
    el?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function choose(code: string) {
    onChange(code);
    setOpen(false);
    setQuery("");
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (!open && (e.key === "ArrowDown" || e.key === "Enter")) {
      setOpen(true);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (filtered[active]) choose(filtered[active].code);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        id={id}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onKeyDown}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left transition-colors hover:border-[var(--color-brass)]/60"
        style={{ background: "var(--surface-2)" }}
      >
        <span className={selected ? "heading text-[0.98rem]" : "text-[0.95rem] text-[var(--text-dim)]"}>
          {selected ? selected.country : placeholder}
        </span>
        <span className="flex items-center gap-2">
          {selected && showCD && (
            <span className="mono rounded-md px-2 py-0.5 text-xs" style={{ background: "var(--surface)", color: "var(--color-teal)" }}>
              CD {Math.round(selected.cd)}
            </span>
          )}
          <svg
            width="14" height="14" viewBox="0 0 24 24" fill="none"
            className={`transition-transform ${open ? "rotate-180" : ""}`}
            style={{ color: "var(--text-dim)" }}
          >
            <path d="M6 9l6 6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </button>

      {open && (
        <div
          className="panel absolute z-30 mt-2 w-full overflow-hidden rise"
          style={{ boxShadow: "0 24px 60px -20px rgba(0,0,0,0.6)" }}
        >
          <div className="border-b p-2">
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Search by name or code…"
              className="mono w-full rounded-lg border-0 bg-transparent px-3 py-2 text-sm text-[var(--text)] outline-none placeholder:text-[var(--text-dim)]"
            />
          </div>
          <ul
            ref={listRef}
            role="listbox"
            className="scroll-thin max-h-72 overflow-y-auto py-1"
          >
            {filtered.length === 0 && (
              <li className="px-4 py-6 text-center text-sm text-[var(--text-dim)]">
                No country matches “{query}”.
              </li>
            )}
            {filtered.map((c, i) => (
              <li
                key={c.code}
                role="option"
                aria-selected={c.code === value}
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(c.code)}
                className="flex cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-sm transition-colors"
                style={{
                  background: i === active ? "var(--surface-2)" : "transparent",
                  color: c.code === value ? "var(--color-brass-soft)" : "var(--text)",
                }}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <span className="mono text-xs text-[var(--text-dim)]">{c.code}</span>
                  <span className="truncate">{c.country}</span>
                </span>
                {showCD && <CDReadout cd={c.cd} scale={scale} />}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// Small colored readout for a CD value (0..100): teal → brass → coral as
// distance grows. Tiered by the shared cdTier so the badge color always matches
// the globe's for the same country — which means it needs the same home-relative
// scale the globe is using (see cdScale). Without it, the absolute breakpoints
// apply and the tooltip drops to the bare number.
export function CDReadout({ cd, scale }: { cd: number; scale?: CdScale }) {
  const color = {
    near: "var(--color-teal)",
    mid: "var(--color-brass)",
    far: "var(--color-coral)",
  }[cdTier(cd, scale)];
  return (
    <span className="mono shrink-0 text-xs" style={{ color }} title={cdTitle(cd, scale)}>
      {Math.round(cd)}
    </span>
  );
}

// The badge's tooltip. The number alone is the thing that surprises people —
// Spain reads 59 from Sweden, which sounds remote until you know it beats 88% of
// the world from there. CD is normalized against the most dissimilar pair on
// Earth, so an out-of-the-way home inflates every distance its owner ever sees;
// the rank is what makes the absolute number legible without changing it.
function cdTitle(cd: number, scale?: CdScale): string {
  const n = Math.round(cd);
  const share = scale ? cdCloserThan(cd, scale) : null;
  if (share === null) return `CD ${n}`;

  const from = scale?.homeName ? `, from ${scale.homeName}` : "";
  const pct = Math.round(share * 100);
  // At the very top of the scale "closer than 0% of the world" is a silly way to
  // say "nowhere is farther".
  if (pct === 0) return `CD ${n} — nowhere is farther${from}`;
  return `CD ${n} — closer than ${pct}% of the world${from}`;
}
