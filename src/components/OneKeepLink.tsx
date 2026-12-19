/**
 * Settings → 1Keep: link this boop account to a 1Keep, so it can sign in with
 * 1Keep, or unlink it. Linking only ever happens from this signed-in session
 * (convex/oneKeep.ts). Rendered only when ONEKEEP_SIGNIN_ENABLED is on.
 */
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { useAuth } from "../hooks/useAuth";
import { startOneKeep, unlinkThenSignOut } from "../lib/oneKeep";

export function OneKeepLink() {
  const { token, logout } = useAuth();
  // Plain Convex hooks with the session passed explicitly: these are not
  // actor operations, so the authenticated client registry doesn't add it.
  // Set while unlinking from a device that signed in with this 1Keep: the
  // session is about to be revoked, so stop the status query first (a revoked
  // session makes it throw) and sign out once the unlink lands.
  const [leaving, setLeaving] = useState(false);
  // The unlink went through but signing out here didn't (another sign-in or
  // sign-out was in progress): say so, never "Couldn't unlink".
  const [signOutStuck, setSignOutStuck] = useState(false);
  const status = useQuery(api.oneKeep.linkStatus, token && !leaving ? { authToken: token } : "skip");
  const unlink = useMutation(api.oneKeep.unlink);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const question = useRef<HTMLParagraphElement>(null);
  // The Unlink button that opened the question is gone: take keyboard and
  // screen-reader focus to the question itself.
  useEffect(() => { if (confirming) question.current?.focus(); }, [confirming]);

  const goToSignIn = async () => {
    try { await logout(); }
    catch { window.location.assign("/login"); }
  };

  if (leaving && signOutStuck) {
    return (
      <div className="flex items-center justify-between gap-3" role="status">
        <p className="text-sm text-[var(--boop-muted)]">1Keep is unlinked and you're signed out on this device.</p>
        <button type="button" onClick={goToSignIn}
          className="shrink-0 px-3 py-2 rounded-xl text-sm font-semibold border border-[var(--boop-line)] bg-[var(--boop-card)] text-[var(--boop-ink)] hover:bg-[var(--boop-panel)]">
          Go to sign-in
        </button>
      </div>
    );
  }
  if (leaving) return <p className="text-sm text-[var(--boop-muted)]" role="status">Unlinking and signing you out…</p>;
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
    const signsOutHere = status?.unlinkEffects?.signsOutHere === true;
    if (signsOutHere) setLeaving(true);
    // This device signed in with that 1Keep, so its session ends with the unlink: go to sign-in.
    const outcome = await unlinkThenSignOut({ unlink: () => unlink({ authToken: token }), signsOutHere, logout });
    setBusy(false);
    if (outcome === "unlink-failed") { setLeaving(false); setError("Couldn't unlink 1Keep. Try again."); return; }
    setConfirming(false);
    if (outcome === "sign-out-failed") setSignOutStuck(true);
  };

  if (status.linked && confirming) {
    const effects = status.unlinkEffects;
    const lines = [
      effects?.signsOutHere ? "Signs you out here too: you signed in on this device with 1Keep." : null,
      effects && effects.oneKeepSessions > 0 ? `Signs out ${plural(effects.oneKeepSessions, "other device")} signed in with 1Keep.` : null,
      effects?.signsOutLinker ? "Signs out the other device you linked 1Keep from." : null,
      effects && effects.apiKeys > 0 ? `Turns off ${plural(effects.apiKeys, "API key")} made from those sign-ins since the link. This can't be undone.` : null,
    ].filter((l): l is string => l !== null);
    return (
      <div className="flex flex-col gap-2" role="alertdialog" aria-modal="false" aria-labelledby="onekeep-unlink-q" aria-describedby="onekeep-unlink-effects">
        <p id="onekeep-unlink-q" ref={question} tabIndex={-1} className="text-sm font-medium text-[var(--boop-ink)] outline-none">Unlink 1Keep?</p>
        <ul id="onekeep-unlink-effects" className="text-xs text-[var(--boop-muted)] list-disc pl-4">
          <li>You won't be able to sign in with 1Keep. Email sign-in still works.</li>
          {lines.map(l => <li key={l}>{l}</li>)}
        </ul>
        {error && <p className="text-xs text-red-600 dark:text-red-400" role="alert">{error}</p>}
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={() => setConfirming(false)} disabled={busy}
            className="px-3 py-2 rounded-xl text-sm font-semibold border border-[var(--boop-line)] bg-[var(--boop-card)] text-[var(--boop-ink)] hover:bg-[var(--boop-panel)] disabled:opacity-50">
            Cancel
          </button>
          <button type="button" onClick={remove} disabled={busy || !token}
            className="px-3 py-2 rounded-xl text-sm font-semibold border border-red-600 text-red-600 dark:text-red-400 bg-[var(--boop-card)] hover:bg-[var(--boop-panel)] disabled:opacity-50">
            {busy ? "Unlinking…" : "Unlink"}
          </button>
        </div>
      </div>
    );
  }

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
        onClick={status.linked ? () => { setError(null); setConfirming(true); } : link}
        disabled={busy || !token}
        className="shrink-0 px-3 py-2 rounded-xl text-sm font-semibold border border-[var(--boop-line)] bg-[var(--boop-card)] text-[var(--boop-ink)] hover:bg-[var(--boop-panel)] disabled:opacity-50"
      >
        {status.linked ? "Unlink" : busy ? "Opening 1Keep…" : "Link 1Keep"}
      </button>
    </div>
  );
}

function plural(n: number, noun: string) {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}
