import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "katex/dist/katex.min.css";
import "./index.css";
import App from "./App";
import SharedView from "./components/SharedView";

// A public share link opens a read-only view; everything else is the full app.
const shareToken = new URLSearchParams(location.search).get("share");

createRoot(document.getElementById("root")!).render(
  <StrictMode>{shareToken ? <SharedView token={shareToken} /> : <App />}</StrictMode>,
);
