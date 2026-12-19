/**
 * Local storage utilities for app settings.
 *
 * All functions use the async storageAdapter, which uses Capacitor Preferences
 * on native platforms and localStorage on web. This ensures native offline
 * support works correctly.
 *
 * Exception: initDarkMode() stays synchronous — it must run before first render
 * to prevent a flash of unstyled content on web.
 */

import { storageAdapter } from './storageAdapter';

const STORAGE_KEYS = {
  DARK_MODE: 'boop:darkMode',
  LLM_MODE: 'boop:llmMode',
  LIST_SORT: 'boop:listSort',
  HAPTICS_ENABLED: 'boop:hapticsEnabled',
  ONBOARDING_COMPLETE: 'boop:onboardingComplete',
  NOTIFICATIONS_ENABLED: 'boop:notificationsEnabled',
  REMINDER_MINUTES: 'boop:reminderMinutes',
  BIOMETRIC_LOCK_ENABLED: 'boop:biometricLockEnabled',
} as const;

export type SortOption = 'name-asc' | 'name-desc' | 'newest' | 'oldest';

/**
 * LLM mode is a display-only appearance for computer-use agents: high
 * contrast, dense, labelled, no motion. It sits beside light and dark and
 * remembers the dark preference underneath, so leaving it restores that.
 * It never changes what data is loaded or what the user may do.
 *
 * `?appearance=llm` turns it on for this tab only (sessionStorage), so an
 * agent can open a page in LLM mode without touching saved settings;
 * `?appearance=standard` turns that tab-only override off.
 */
const LLM_SESSION_KEY = 'boop:llmModeSession';
const LLM_CLASS = 'llm';
let sessionFallback = false;

function readLlmSession(): boolean {
  try {
    return sessionStorage.getItem(LLM_SESSION_KEY) === 'true';
  } catch {
    return sessionFallback;
  }
}

function writeLlmSession(enabled: boolean): void {
  sessionFallback = enabled;
  try {
    if (enabled) sessionStorage.setItem(LLM_SESSION_KEY, 'true');
    else sessionStorage.removeItem(LLM_SESSION_KEY);
  } catch {
    // Storage blocked: the class still applies for this page view.
  }
}

/** Reads `?appearance=` once at startup; only `llm` and `standard` do anything. */
function applyAppearanceParam(): void {
  const url = new URL(window.location.href);
  const param = url.searchParams.get('appearance');
  if (param !== 'llm' && param !== 'standard') return;
  writeLlmSession(param === 'llm');
  // Consume once before the router mounts. Reloading after Exit must stay out.
  url.searchParams.delete('appearance');
  window.history.replaceState(window.history.state, '', url.href);
}

/** Puts the html classes and data attribute in step with the two preferences. */
export function applyAppearance(dark: boolean, llm: boolean): void {
  const root = document.documentElement;
  // LLM mode uses one fixed light, high-contrast palette, so `dark:` utilities stay off.
  root.classList.toggle('dark', dark && !llm);
  root.classList.toggle(LLM_CLASS, llm);
  root.dataset.boopAppearance = llm ? 'llm' : dark ? 'dark' : 'light';
}

export function isLlmModeActive(): boolean {
  return typeof document !== 'undefined' && document.documentElement.classList.contains(LLM_CLASS);
}

/**
 * Initialize dark mode (and LLM mode) from storage synchronously.
 * Must be called before first render to avoid FOUC.
 * Reads localStorage directly — storageAdapter is async and would yield too late.
 */
export function initDarkMode(): void {
  if (typeof window === 'undefined') return;
  const stored = localStorage.getItem(STORAGE_KEYS.DARK_MODE);
  const isDark =
    stored !== null
      ? stored === 'true'
      : window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyAppearanceParam();
  const isLlm = localStorage.getItem(STORAGE_KEYS.LLM_MODE) === 'true' || readLlmSession();
  applyAppearance(isDark, isLlm);
}

export async function getDarkMode(): Promise<boolean> {
  const stored = await storageAdapter.get(STORAGE_KEYS.DARK_MODE);
  if (stored !== null) return stored === 'true';
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export async function setDarkMode(enabled: boolean): Promise<void> {
  await storageAdapter.set(STORAGE_KEYS.DARK_MODE, String(enabled));
  applyAppearance(enabled, isLlmModeActive());
}

export async function getLlmMode(): Promise<boolean> {
  const stored = await storageAdapter.get(STORAGE_KEYS.LLM_MODE);
  return stored === 'true' || (typeof window !== 'undefined' && readLlmSession());
}

/** Saves LLM mode; turning it off also clears a tab-only `?appearance=llm`. */
export async function setLlmMode(enabled: boolean, dark: boolean): Promise<void> {
  const temporary = readLlmSession();
  writeLlmSession(false);
  applyAppearance(dark, enabled);
  // A tab-only visit and exit should leave an unset preference untouched.
  if (!enabled && temporary && await storageAdapter.get(STORAGE_KEYS.LLM_MODE) !== 'true') return;
  await storageAdapter.set(STORAGE_KEYS.LLM_MODE, String(enabled));
}

export async function getListSort(): Promise<SortOption> {
  const stored = await storageAdapter.get(STORAGE_KEYS.LIST_SORT);
  return (stored as SortOption) || 'newest';
}

export async function setListSort(sort: SortOption): Promise<void> {
  await storageAdapter.set(STORAGE_KEYS.LIST_SORT, sort);
}

export async function getHapticsEnabled(): Promise<boolean> {
  const stored = await storageAdapter.get(STORAGE_KEYS.HAPTICS_ENABLED);
  return stored !== 'false'; // Default to enabled
}

export async function setHapticsEnabled(enabled: boolean): Promise<void> {
  await storageAdapter.set(STORAGE_KEYS.HAPTICS_ENABLED, String(enabled));
}

export async function isOnboardingComplete(): Promise<boolean> {
  const stored = await storageAdapter.get(STORAGE_KEYS.ONBOARDING_COMPLETE);
  return stored === 'true';
}

export async function completeOnboarding(): Promise<void> {
  await storageAdapter.set(STORAGE_KEYS.ONBOARDING_COMPLETE, 'true');
}

export async function getNotificationsEnabled(): Promise<boolean> {
  const stored = await storageAdapter.get(STORAGE_KEYS.NOTIFICATIONS_ENABLED);
  return stored === 'true';
}

export async function setNotificationsEnabled(enabled: boolean): Promise<void> {
  await storageAdapter.set(STORAGE_KEYS.NOTIFICATIONS_ENABLED, String(enabled));
}

export async function getReminderMinutes(): Promise<number> {
  const stored = await storageAdapter.get(STORAGE_KEYS.REMINDER_MINUTES);
  return stored ? parseInt(stored, 10) : 60;
}

export async function setReminderMinutes(minutes: number): Promise<void> {
  await storageAdapter.set(STORAGE_KEYS.REMINDER_MINUTES, String(minutes));
}

export async function getBiometricLockEnabled(): Promise<boolean> {
  const stored = await storageAdapter.get(STORAGE_KEYS.BIOMETRIC_LOCK_ENABLED);
  return stored === 'true';
}

export async function setBiometricLockEnabled(enabled: boolean): Promise<void> {
  await storageAdapter.set(STORAGE_KEYS.BIOMETRIC_LOCK_ENABLED, String(enabled));
}
