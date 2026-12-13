import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { App } from '@capacitor/app';

let launchHandled = false;

/** Where 1Keep sends the app back to (convex/lib/oneKeep.ts NATIVE_RETURN). */
const ONEKEEP_RETURN = 'ad.boop.app:/auth/1keep/done';

/**
 * The in-app path for a URL the app was opened with, or null to ignore it:
 * https://boop.ad links, and exactly the 1Keep return on the app's own scheme.
 */
export function appPathFor(value: string): string | null {
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.origin === 'https://boop.ad') return `${url.pathname}${url.search}${url.hash}`;
  if (`${url.protocol}${url.pathname}` === ONEKEEP_RETURN && !url.host && !url.search) return `/auth/1keep/done${url.hash}`;
  return null;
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
