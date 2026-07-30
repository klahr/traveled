// Small presentational bits shared across the dashboard and the read-only
// views, so their markup lives in one place instead of being copy-pasted.

// GlobeFallback is the placeholder shown while the lazy-loaded CultureGlobe
// (three.js / globe.gl) is still downloading. Its height matches the globe's so
// the layout doesn't jump when it swaps in.
export function GlobeFallback() {
  return (
    <div
      className="grid place-items-center text-sm text-[var(--text-dim)]"
      style={{ height: 460 }}
    >
      Spinning up the globe…
    </div>
  );
}

// ExpandToggle is the dashed "show more / show less" control under a truncated
// list. Long lists are collapsed by default so the page stays short and cheap to
// lay out; this is the one control that reveals the rest, shared by the trip
// impact chart and the travel log so both read and behave identically.
export function ExpandToggle({
  expanded,
  onToggle,
  showLabel,
  hideLabel,
  controls,
  className = "",
}: {
  expanded: boolean;
  onToggle: () => void;
  showLabel: string;
  hideLabel: string;
  // Id of the element this button reveals, so screen readers can follow it.
  controls: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      aria-controls={controls}
      className={`mono w-full rounded-xl border border-dashed py-2 text-xs text-[var(--text-dim)] transition-colors hover:border-[var(--color-brass)] hover:text-[var(--color-brass)] ${className}`}
    >
      {expanded ? hideLabel : showLabel}
    </button>
  );
}

// ChartYourOwnLink is the brass "Chart your own →" call-to-action that sends a
// visitor from a read-only / compare view to a fresh, editable app. `className`
// appends layout tweaks (e.g. header alignment) onto the shared button styling.
export function ChartYourOwnLink({ href, className = "" }: { href: string; className?: string }) {
  return (
    <a href={href} className={`btn-brass rounded-xl px-4 py-2 text-sm font-semibold ${className}`}>
      Chart your own →
    </a>
  );
}
