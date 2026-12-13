/**
 * Settings → 1Keep: link this boop account to a 1Keep, so it can sign in with
 * 1Keep, or unlink it. Linking only ever happens from this signed-in session
 * (convex/oneKeep.ts). Rendered only when ONEKEEP_SIGNIN_ENABLED is on.
 */
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { useAuth } from "../hooks/useAuth";
import { startOneKeep } from "../lib/oneKeep";

export function OneKeepLink() {
  const { token } = useAuth();
  // Plain Convex hooks with the session passed explicitly: these are not
  // actor operations, so the authenticated client registry doesn't add it.
  const status = useQuery(api.oneKeep.linkStatus, token ? { authToken: token } : "skip");
  const unlink = useMutation(api.oneKeep.unlink);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (status === undefined) return <p className="text-sm text-[var(--boop-muted)]">Loading…</p>;
  if (!status.enabled) return <p className="text-sm text-[var(--boop-muted)]">1Keep sign-in isn't available here yet.</p>;

  const link = async () => {
    setError(null);
    setBusy(true);
    try {
      await startOneKeep("link", token);
      setTimeout(() => setBusy(false), 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't open 1Keep. Try again.");
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!token) return;
    setError(null);
    setBusy(true);
    try { await unlink({ authToken: token }); }
    catch { setError("Couldn't unlink 1Keep. Try again."); }
    finally { setBusy(false); }
  };

  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-sm font-medium text-[var(--boop-ink)]">{status.linked ? "Linked" : "Not linked"}</p>
        <p className="text-xs text-[var(--boop-muted)]">
          {status.linked
            ? "You can sign in to boop with 1Keep. Email sign-in still works."
            : "Link a 1Keep to sign in to boop with it."}
        </p>
        {error && <p className="mt-1 text-xs text-red-600 dark:text-red-400" role="alert">{error}</p>}
      </div>
      <button
        type="button"
        onClick={status.linked ? remove : link}
        disabled={busy || !token}
        className="shrink-0 px-3 py-2 rounded-xl text-sm font-semibold border border-[var(--boop-line)] bg-[var(--boop-card)] text-[var(--boop-ink)] hover:bg-[var(--boop-panel)] disabled:opacity-50"
      >
        {status.linked ? "Unlink" : busy ? "Opening 1Keep…" : "Link 1Keep"}
      </button>
    </div>
  );
}
