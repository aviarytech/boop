/**
 * Hook for managing app settings with reactive updates.
 */

import { useState, useEffect, useCallback, createContext, useContext, type ReactNode } from 'react';
import {
  getDarkMode,
  setDarkMode as storeDarkMode,
  getLlmMode,
  setLlmMode as storeLlmMode,
  applyAppearance,
  isLlmModeActive,
  getListSort,
  setListSort as storeListSort,
  getHapticsEnabled,
  setHapticsEnabled as storeHapticsEnabled,
  getBiometricLockEnabled,
  setBiometricLockEnabled as storeBiometricLockEnabled,
  type SortOption,
} from '../lib/storage';
import { haptic as triggerHaptic } from '../lib/haptics';
import { useLlmIconLabels } from '../lib/llmIconLabels';

interface SettingsContextValue {
  darkMode: boolean;
  setDarkMode: (enabled: boolean) => void;
  toggleDarkMode: () => void;
  /** Display-only LLM appearance; see lib/storage.ts. */
  llmMode: boolean;
  setLlmMode: (enabled: boolean) => void;
  listSort: SortOption;
  setListSort: (sort: SortOption) => void;
  hapticsEnabled: boolean;
  setHapticsEnabled: (enabled: boolean) => void;
  biometricLockEnabled: boolean;
  setBiometricLockEnabled: (enabled: boolean) => void;
  haptic: (pattern?: 'light' | 'medium' | 'heavy' | 'success' | 'error' | 'warning' | 'selection') => void;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  // Initialize with sensible defaults; async load happens in useEffect below.
  const [darkMode, setDarkModeState] = useState(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false
  );
  const [llmMode, setLlmModeState] = useState(() => isLlmModeActive());
  useLlmIconLabels(llmMode);
  const [listSort, setListSortState] = useState<SortOption>('newest');
  const [hapticsEnabled, setHapticsEnabledState] = useState(true);
  const [biometricLockEnabled, setBiometricLockEnabledState] = useState(false);

  // Load persisted settings from async storage on mount.
  useEffect(() => {
    getDarkMode().then(setDarkModeState);
    // initDarkMode() applied classes from localStorage before render; native keeps
    // settings in Preferences, so line the LLM class up with the stored value.
    Promise.all([getDarkMode(), getLlmMode()]).then(([dark, llm]) => {
      setLlmModeState(llm);
      if (llm !== isLlmModeActive()) applyAppearance(dark, llm);
    });
    getListSort().then(setListSortState);
    getHapticsEnabled().then(setHapticsEnabledState);
    getBiometricLockEnabled().then(setBiometricLockEnabledState);
  }, []);

  // Listen for system dark mode changes
  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => {
      // Only follow system if no explicit preference is set
      if (localStorage.getItem('boop:darkMode') === null) {
        setDarkModeState(e.matches);
        applyAppearance(e.matches, isLlmModeActive());
      }
    };
    mediaQuery.addEventListener('change', handler);
    return () => mediaQuery.removeEventListener('change', handler);
  }, []);

  const setDarkMode = useCallback((enabled: boolean) => {
    setDarkModeState(enabled);
    storeDarkMode(enabled);
  }, []);

  const toggleDarkMode = useCallback(() => {
    setDarkMode(!darkMode);
  }, [darkMode, setDarkMode]);

  const setLlmMode = useCallback((enabled: boolean) => {
    setLlmModeState(enabled);
    storeLlmMode(enabled, darkMode);
  }, [darkMode]);

  const setListSort = useCallback((sort: SortOption) => {
    setListSortState(sort);
    storeListSort(sort);
  }, []);

  const setHapticsEnabled = useCallback((enabled: boolean) => {
    setHapticsEnabledState(enabled);
    storeHapticsEnabled(enabled);
  }, []);

  const setBiometricLockEnabled = useCallback((enabled: boolean) => {
    setBiometricLockEnabledState(enabled);
    storeBiometricLockEnabled(enabled);
  }, []);

  const haptic = useCallback(
    (pattern: 'light' | 'medium' | 'heavy' | 'success' | 'error' | 'warning' | 'selection' = 'light') => {
      if (hapticsEnabled) {
        triggerHaptic(pattern);
      }
    },
    [hapticsEnabled]
  );

  return (
    <SettingsContext.Provider
      value={{
        darkMode,
        setDarkMode,
        toggleDarkMode,
        llmMode,
        setLlmMode,
        listSort,
        setListSort,
        hapticsEnabled,
        setHapticsEnabled,
        biometricLockEnabled,
        setBiometricLockEnabled,
        haptic,
      }}
    >
      {children}
    </SettingsContext.Provider>
  );
}

export function useSettings(): SettingsContextValue {
  const context = useContext(SettingsContext);
  if (!context) {
    throw new Error('useSettings must be used within a SettingsProvider');
  }
  return context;
}
