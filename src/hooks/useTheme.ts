import { useEffect, useLayoutEffect, useState, useCallback, useSyncExternalStore } from 'react';

type Theme = 'light' | 'dark';

const STORAGE_KEY = 'quick_chat_theme';

function readStoredTheme(): string | null {
  const bridgeStorage = typeof window !== 'undefined' ? window.__QC_BRIDGE__?.storage : undefined;
  if (bridgeStorage) {
    try {
      const fromBridge = bridgeStorage.getItem(STORAGE_KEY);
      if (fromBridge !== null) return fromBridge;
    } catch { /* Fall back to localStorage. */ }
  }
  let legacy: string | null = null;
  try {
    legacy = localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (legacy !== null && bridgeStorage) {
    try { bridgeStorage.setItem(STORAGE_KEY, legacy); } catch { /* Best-effort migration. */ }
  }
  return legacy;
}

function writeStoredTheme(value: Theme): void {
  const bridgeStorage = typeof window !== 'undefined' ? window.__QC_BRIDGE__?.storage : undefined;
  if (bridgeStorage) {
    try { bridgeStorage.setItem(STORAGE_KEY, value); } catch { /* Keep session theme. */ }
  }
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch { /* Keep the selected theme for this session. */ }
}

function getInitialTheme(): Theme {
  if (typeof window === 'undefined') return 'light';
  const stored = readStoredTheme();
  if (stored === 'dark' || stored === 'light') return stored;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

const getDocumentTheme = (): Theme =>
  document.documentElement.classList.contains('dark') ? 'dark' : 'light';

function subscribeToTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
}

/** Rich content also observes theme changes when its parent is memoized. */
export function useDocumentTheme(): Theme {
  return useSyncExternalStore(subscribeToTheme, getDocumentTheme, () => 'light');
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    writeStoredTheme(theme);
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme(prev => prev === 'dark' ? 'light' : 'dark');
  }, []);

  const setThemeValue = useCallback((value: Theme) => {
    setTheme(value);
  }, []);

  return { theme, toggleTheme, setTheme: setThemeValue, mounted };
}
