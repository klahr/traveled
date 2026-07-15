import { useEffect, useRef, useState } from "react";
import { compareUrl, extractShareToken, formatCode, shareUrl } from "../lib/account";
import ConfirmDialog from "./ConfirmDialog";

export type SyncStatus = "idle" | "saving" | "saved" | "error";

interface Props {
  code: string | null;
  syncStatus: SyncStatus;
  shareToken: string | null;
  onCreate: () => Promise<void>;
  onRestore: (code: string) => Promise<void>;
  onForget: () => void;
  onCreateShare: () => Promise<void>;
  onStopShare: () => Promise<void>;
}

const surfaceBtn =
  "rounded-xl border px-3 py-2 text-sm font-medium text-[var(--text)] transition-colors hover:border-[var(--color-brass)]";

// Copy text to the clipboard, with a fallback for insecure contexts (plain
// HTTP on a LAN, common on phones) where navigator.clipboard is unavailable.
async function copyToClipboard(text: string): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to the legacy path
    }
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.readOnly = true;
    ta.style.position = "fixed";
    ta.style.top = "-1000px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export default function AccountPanel({
  code,
  syncStatus,
  shareToken,
  onCreate,
  onRestore,
  onForget,
  onCreateShare,
  onStopShare,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [entering, setEntering] = useState(false);
  const [input, setInput] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [confirmForget, setConfirmForget] = useState(false);
  const [compareLink, setCompareLink] = useState("");
  const prevCode = useRef<string | null>(code);

  // Reveal the code automatically the first time an account appears (i.e. just
  // after creation), so the user can't miss saving it.
  useEffect(() => {
    if (code && !prevCode.current) setRevealed(true);
    prevCode.current = code;
  }, [code]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  async function copy(text: string, key: string) {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopied(key);
      setError(null);
      setTimeout(() => setCopied(null), 1500);
    } else {
      setError("Couldn't copy automatically — long-press to select and copy it.");
    }
  }

  // ── Signed in / synced ────────────────────────────────────────────────
  if (code) {
    const status =
      syncStatus === "saving"
        ? "Saving…"
        : syncStatus === "error"
          ? "Sync error — will retry on next change"
          : "Saved";
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-sm">
          <span
            className="inline-block h-2 w-2 rounded-full"
            style={{ background: syncStatus === "error" ? "var(--color-coral)" : "var(--color-teal)" }}
          />
          <span className="text-[var(--heading)]">Synced across devices</span>
          <span className="mono ml-auto text-xs text-[var(--text-dim)]">{status}</span>
        </div>

        {revealed ? (
          <div
            className="rounded-xl border p-3"
            style={{ background: "var(--surface-2)", borderColor: "var(--color-brass)" }}
          >
            <p className="mb-2 text-xs text-[var(--text-dim)]">
              Your recovery code — the <strong className="text-[var(--text)]">only</strong> way
              to reach this progress on another device. Store it somewhere safe;
              it can&rsquo;t be recovered.
            </p>
            <div className="mono select-all break-all text-sm text-[var(--heading)]">
              {formatCode(code)}
            </div>
            <div className="mt-2 flex gap-2">
              <button type="button" onClick={() => copy(formatCode(code), "code")} className={surfaceBtn}>
                {copied === "code" ? "Copied ✓" : "Copy"}
              </button>
              <button type="button" onClick={() => setRevealed(false)} className={surfaceBtn}>
                Hide
              </button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => setRevealed(true)} className={surfaceBtn}>
            Show recovery code
          </button>
        )}

        {/* ── Public share link ── */}
        <div className="border-t pt-3">
          <div className="mb-2 text-sm text-[var(--heading)]">Share a public link</div>
          {shareToken ? (
            <div className="rounded-xl border p-3" style={{ background: "var(--surface-2)" }}>
              <div className="mono select-all break-all text-xs text-[var(--heading)]">
                {shareUrl(shareToken)}
              </div>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => copy(shareUrl(shareToken), "link")}
                  className={surfaceBtn}
                >
                  {copied === "link" ? "Copied ✓" : "Copy link"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => run(onStopShare)}
                  className={surfaceBtn}
                >
                  Stop sharing
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => run(onCreateShare)}
              className={surfaceBtn}
            >
              Create public link
            </button>
          )}
          <p className="mt-2 text-xs text-[var(--text-dim)]">
            Anyone with the link can view your travel log (read-only). They
            can&rsquo;t edit it or see your recovery code.
          </p>
        </div>

        {/* ── Compare with a friend ── */}
        <div className="border-t pt-3">
          <div className="mb-2 text-sm text-[var(--heading)]">Compare with a friend</div>
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const other = extractShareToken(compareLink);
              if (other) location.assign(compareUrl([other]));
            }}
          >
            <input
              value={compareLink}
              onChange={(e) => setCompareLink(e.target.value)}
              placeholder="paste their share link…"
              className="mono min-w-[150px] flex-1 rounded-xl border bg-transparent px-3 py-2 text-xs text-[var(--heading)] outline-none focus:border-[var(--color-brass)]"
              style={{ background: "var(--surface-2)" }}
            />
            <button type="submit" disabled={!compareLink.trim()} className={surfaceBtn + " disabled:opacity-50"}>
              Compare
            </button>
          </form>
          <p className="mt-2 text-xs text-[var(--text-dim)]">
            See your log head-to-head with theirs.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setConfirmForget(true)}
          className="text-xs text-[var(--text-dim)] underline-offset-2 hover:text-[var(--color-coral)] hover:underline"
        >
          Forget on this device
        </button>
        <p className="text-xs text-[var(--text-dim)]">
          Forgetting only removes the code here — your trips stay on this device
          and remain saved under the code.
        </p>
        {error && <p className="text-sm text-[var(--color-coral)]">{error}</p>}

        <ConfirmDialog
          open={confirmForget}
          title="Forget on this device?"
          message={
            <>
              This removes the recovery code from this device. Your trips stay
              here, and remain saved under the code — so make sure you&rsquo;ve
              saved it if you want to sync again later.
            </>
          }
          confirmLabel="Forget"
          onConfirm={() => {
            setConfirmForget(false);
            onForget();
          }}
          onCancel={() => setConfirmForget(false)}
        />
      </div>
    );
  }

  // ── Local only ────────────────────────────────────────────────────────
  return (
    <div className="space-y-3">
      <p className="text-sm text-[var(--text-dim)]">
        Your trips are saved on this device only. Create a free, anonymous
        account — no email or password, just a recovery code you keep — to sync
        across devices.
      </p>

      {entering ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (input.trim()) run(() => onRestore(input.trim()));
          }}
          className="space-y-2"
        >
          <input
            autoFocus
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Paste your recovery code"
            className="mono w-full rounded-xl border bg-transparent px-3 py-2 text-sm text-[var(--heading)] outline-none focus:border-[var(--color-brass)]"
            style={{ background: "var(--surface-2)" }}
          />
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy || !input.trim()}
              className="rounded-xl px-3 py-2 text-sm font-semibold text-[#0e1525] disabled:opacity-50"
              style={{ background: "linear-gradient(135deg, var(--color-brass-soft), var(--color-brass))" }}
            >
              {busy ? "Restoring…" : "Restore"}
            </button>
            <button
              type="button"
              onClick={() => {
                setEntering(false);
                setError(null);
                setInput("");
              }}
              className={surfaceBtn}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => run(onCreate)}
            className="rounded-xl px-4 py-2 text-sm font-semibold text-[#0e1525] transition-transform active:scale-[0.98] disabled:opacity-50"
            style={{
              background: "linear-gradient(135deg, var(--color-brass-soft), var(--color-brass))",
              boxShadow: "0 10px 30px -12px var(--color-brass)",
            }}
          >
            {busy ? "Creating…" : "Save my progress"}
          </button>
          <button type="button" onClick={() => setEntering(true)} className={surfaceBtn}>
            I have a code
          </button>
        </div>
      )}
      {error && <p className="text-sm text-[var(--color-coral)]">{error}</p>}
    </div>
  );
}
