/**
 * Where 1Keep sends the person back to: https://<boop>/auth/1keep/done on the
 * web; in the app, https://boop.ad/auth/1keep/app opens the app (Universal Links /
 * App Links) and src/lib/deeplinks.ts brings it here. The
 * one-time code is in the fragment; it is taken off the address bar at once
 * and redeemed with the verifier this device kept (src/lib/oneKeep.ts).
 */
import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import { parseOneKeepReturn, redeemOneKeep, takePendingFlow } from "../lib/oneKeep";
import { ONEKEEP_SIGNIN_ENABLED } from "../lib/featureFlags";
import { clearHeldOneKeepReturn, oneKeepReturnHash } from "../lib/oneKeepBoot";

type View =
  | { kind: "working" }
  | { kind: "linked" }
  | { kind: "unlinked" }
  | { kind: "error"; message: string; intent: "signin" | "link" | null };

const RETURN_ERRORS = {
  cancelled: "You cancelled signing in with 1Keep.",
  expired: "That took too long, so the sign-in expired.",
  failed: "1Keep couldn't finish signing you in.",
};

export function OneKeepDone() {
  const { isLoading, isAuthenticated, token, adoptSession } = useAuth();
  const navigate = useNavigate();
  const [view, setView] = useState<View>({ kind: "working" });
  // The fragment is read once, before anything else can change the URL.
  // On the web it was taken off the address bar at startup (src/lib/oneKeepBoot.ts).
  const returned = useRef(parseOneKeepReturn(oneKeepReturnHash()));
  const ran = useRef(false);

  useEffect(() => {
    // The code must not stay in the address bar, in history, or held in memory.
    clearHeldOneKeepReturn();
    if (window.location.hash) window.history.replaceState(window.history.state, "", window.location.pathname);
  }, []);

  useEffect(() => {
    if (!ONEKEEP_SIGNIN_ENABLED || isLoading || ran.current) return;
    ran.current = true;
    void (async () => {
      const pending = await takePendingFlow();
      const result = returned.current;
      if (!result) return setView({ kind: "error", message: "Nothing came back from 1Keep.", intent: pending?.intent ?? null });
      if ("error" in result) return setView({ kind: "error", message: RETURN_ERRORS[result.error], intent: pending?.intent ?? null });
      if (!pending) return setView({ kind: "error", message: "This sign-in wasn't started on this device, or it expired.", intent: null });
      if (pending.intent === "signin" && isAuthenticated) return navigate("/d", { replace: true });
      if (pending.intent === "link" && !token) return setView({ kind: "error", message: "Sign in to boop again, then link 1Keep from Settings.", intent: "link" });
      try {
        const redeemed = await redeemOneKeep(result.code, pending, token);
        if (redeemed.status === "linked") return setView({ kind: "linked" });
        if (redeemed.status === "unlinked") return setView({ kind: "unlinked" });
        await adoptSession(redeemed.token, redeemed.user);
        navigate("/d", { replace: true });
      } catch (err) {
        setView({ kind: "error", message: err instanceof Error ? err.message : "Couldn't finish signing in with 1Keep.", intent: pending.intent });
      }
    })();
  }, [isLoading, isAuthenticated, token, adoptSession, navigate]);

  if (!ONEKEEP_SIGNIN_ENABLED) return <Navigate to="/login" replace />;

  return (
    <div className="min-h-screen flex flex-col items-center justify-center p-4" style={{ background: "var(--boop-bg)" }}>
      <div className="boop-sheet max-w-md w-full p-8 text-center" role="status" aria-live="polite">
        {view.kind === "working" && (
          <p className="text-[var(--boop-muted)]">Finishing with 1Keep…</p>
        )}
        {view.kind === "linked" && (
          <>
            <h1 className="text-xl font-bold text-[var(--boop-ink)] mb-2">1Keep linked</h1>
            <p className="text-sm text-[var(--boop-muted)] mb-6">Next time, you can sign in to boop with 1Keep.</p>
            <Link to="/d" className="inline-block bg-amber-500 text-white py-3 px-5 rounded-xl font-semibold hover:bg-amber-600">Back to boop</Link>
          </>
        )}
        {view.kind === "unlinked" && (
          <>
            <h1 className="text-xl font-bold text-[var(--boop-ink)] mb-2">This 1Keep isn't linked to boop yet</h1>
            <p className="text-sm text-[var(--boop-muted)] mb-6">
              Sign in with your email code, then open Settings and choose Link 1Keep. After that, 1Keep signs you straight in.
            </p>
            <Link to="/login" className="inline-block bg-amber-500 text-white py-3 px-5 rounded-xl font-semibold hover:bg-amber-600">Sign in with email</Link>
          </>
        )}
        {view.kind === "error" && (
          <>
            <h1 className="text-xl font-bold text-[var(--boop-ink)] mb-2">Couldn't finish with 1Keep</h1>
            <p className="text-sm text-[var(--boop-muted)] mb-6">{view.message}</p>
            <Link
              to={view.intent === "link" && isAuthenticated ? "/d" : "/login"}
              className="inline-block bg-amber-500 text-white py-3 px-5 rounded-xl font-semibold hover:bg-amber-600"
            >
              {view.intent === "link" && isAuthenticated ? "Back to boop" : "Back to sign in"}
            </Link>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * https://boop.ad/auth/1keep/app opened in a browser instead of the app: the app isn't
 * installed, or the phone didn't hand the link to it. The code is useless here without
 * the app's verifier, so drop it from the address bar and say where to finish.
 */
export function OneKeepOpenInApp() {
  // With the switch off this page doesn't exist, the same as /auth/1keep/done.
  if (!ONEKEEP_SIGNIN_ENABLED) return <Navigate to="/login" replace />;
  return <OpenInAppNotice />;
}

function OpenInAppNotice() {
  useEffect(() => {
    clearHeldOneKeepReturn();
    if (window.location.hash) window.history.replaceState(window.history.state, "", window.location.pathname);
  }, []);
  return (
    <div className="min-h-screen flex flex-col items-center justify-center p-4" style={{ background: "var(--boop-bg)" }}>
      <div className="boop-sheet max-w-md w-full p-8 text-center" role="status">
        <h1 className="text-xl font-bold text-[var(--boop-ink)] mb-2">Finish in the boop app</h1>
        <p className="text-sm text-[var(--boop-muted)] mb-6">
          This 1Keep sign-in was started in the boop app, so it can only finish there. Open the app and try again.
        </p>
        <Link to="/login" className="inline-block bg-amber-500 text-white py-3 px-5 rounded-xl font-semibold hover:bg-amber-600">Sign in on the web instead</Link>
      </div>
    </div>
  );
}
