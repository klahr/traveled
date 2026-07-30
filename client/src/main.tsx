import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import "katex/dist/katex.min.css";
import "./index.css";
import App from "./App";

// The two link-only routes are lazy: a visitor on the normal dashboard would
// otherwise download and parse both of them (and vice versa) before anything
// renders, even though exactly one route ever mounts per page load.
const SharedView = lazy(() => import("./components/SharedView"));
const CompareView = lazy(() => import("./components/CompareView"));

// Routing (query-param based, no router dependency):
//   ?compare=A[,B] → head-to-head compare view
//   ?share=<token> → read-only shared view
//   otherwise      → the full app
const params = new URLSearchParams(location.search);
const compare = params.get("compare");
const shareToken = params.get("share");

function RouteFallback() {
  return (
    <div className="mx-auto grid min-h-[60vh] max-w-6xl place-items-center px-4">
      <p className="mono text-sm text-[var(--text-dim)]">Loading…</p>
    </div>
  );
}

function Root() {
  if (compare) {
    const tokens = compare.split(",").map((t) => t.trim()).filter(Boolean);
    if (tokens.length > 0) {
      return (
        <Suspense fallback={<RouteFallback />}>
          <CompareView tokens={tokens} />
        </Suspense>
      );
    }
  }
  if (shareToken) {
    return (
      <Suspense fallback={<RouteFallback />}>
        <SharedView token={shareToken} />
      </Suspense>
    );
  }
  return <App />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
