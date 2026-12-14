import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { App } from '@capacitor/app';

let launchHandled = false;

/** Where 1Keep sends the app back to (convex/lib/oneKeep.ts NATIVE_RETURN), a claimed https link. */
const ONEKEEP_APP_RETURN = '/auth/1keep/app';

/**
 * The in-app path for a URL the app was opened with, or null to ignore it: only
 * https://boop.ad links. The 1Keep return is finished on /auth/1keep/done in the app.
 */
export function appPathFor(value: string): string | null {
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.origin !== 'https://boop.ad') return null;
  if (url.pathname === ONEKEEP_APP_RETURN) return url.search ? null : `/auth/1keep/done${url.hash}`;
  return `${url.pathname}${url.search}${url.hash}`;
}
let nativeEventDelivered = false;

export async function initDeepLinks(navigate: (path: string) => void, signal?: AbortSignal) {
  const handles: PluginListenerHandle[] = [];
  let stopped = signal?.aborted ?? false;
  const cleanup = () => {
    stopped = true;
    signal?.removeEventListener('abort', cleanup);
    for (const handle of handles.splice(0)) void handle.remove();
  };
  if (!Capacitor.isNativePlatform() || stopped) return cleanup;
  signal?.addEventListener('abort', cleanup, { once: true });
  const listen = async (handle: Promise<PluginListenerHandle>) => {
    const registered = await handle;
    if (stopped) await registered.remove();
    else handles.push(registered);
  };
  const open = (value: string) => {
    if (stopped) return;
    const path = appPathFor(value);
    if (path) navigate(path);
  };
  try {
    await listen(App.addListener('appUrlOpen', event => {
      if (stopped) return;
      // Capacitor retains the cold-start event until a listener consumes it.
      // A delivered event takes precedence over the later launch lookup.
      if (appPathFor(event.url)) nativeEventDelivered = true;
      open(event.url);
    }));
    if (stopped) return cleanup;
    await listen(App.addListener('backButton', ({ canGoBack }) => {
      if (stopped) return;
      if (canGoBack) window.history.back();
      else void App.exitApp();
    }));
    if (!stopped && !launchHandled) {
      const launch = await App.getLaunchUrl();
      // An aborted StrictMode setup must not consume the next setup's launch.
      if (!stopped && !launchHandled) {
        launchHandled = true;
        if (launch?.url && !nativeEventDelivered) open(launch.url);
      }
    }
    return cleanup;
  } catch (error) {
    cleanup();
    throw error;
  }
}
