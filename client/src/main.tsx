import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "katex/dist/katex.min.css";
import "./index.css";
import App from "./App";
import SharedView from "./components/SharedView";
import CompareView from "./components/CompareView";

// Routing (query-param based, no router dependency):
//   ?compare=A[,B] → head-to-head compare view
//   ?share=<token> → read-only shared view
//   otherwise      → the full app
const params = new URLSearchParams(location.search);
const compare = params.get("compare");
const shareToken = params.get("share");

function Root() {
  if (compare) {
    const tokens = compare.split(",").map((t) => t.trim()).filter(Boolean);
    if (tokens.length > 0) return <CompareView tokens={tokens} />;
  }
  if (shareToken) return <SharedView token={shareToken} />;
  return <App />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
