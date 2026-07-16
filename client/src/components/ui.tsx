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
