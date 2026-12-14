/**
 * First thing at startup, before Sentry or PostHog read the page address: on a
 * 1Keep return page, take the fragment (the one-time code) off the address bar
 * and hold it here for src/pages/OneKeepDone.tsx. Kept free of imports so
 * src/main.tsx can run it before anything else.
 */
let held: string | null = null;

type Loc = Pick<Location, "pathname" | "search" | "hash">;
type Hist = Pick<History, "state" | "replaceState">;

export function holdOneKeepReturn(loc: Loc = window.location, hist: Hist = window.history): void {
  if (!loc.pathname.startsWith("/auth/1keep/") || !loc.hash) return;
  held = loc.hash;
  hist.replaceState(hist.state, "", `${loc.pathname}${loc.search}`);
}

/** The return fragment: the one held at startup, or (in the app, after a deep link) the current one. */
export function oneKeepReturnHash(loc: Pick<Location, "hash"> = window.location): string {
  return held ?? loc.hash;
}

/** Forget the held fragment once the return page has read it. */
export function clearHeldOneKeepReturn(): void {
  held = null;
}
