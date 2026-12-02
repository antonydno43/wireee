export type ThemeMode = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'flow_studio_theme';

export function resolveInitialTheme(
  storedValue: string | null | undefined,
  prefersDark = false
): ThemeMode {
  if (storedValue === 'dark') return 'dark';
  if (storedValue === 'light') return 'light';
  return prefersDark ? 'dark' : 'light';
}

export function getNextTheme(current: ThemeMode): ThemeMode {
  return current === 'light' ? 'dark' : 'light';
}

export function readStoredTheme(): ThemeMode {
  try {
    if (typeof window === 'undefined') return 'light';
    const stored = window.localStorage?.getItem(THEME_STORAGE_KEY);
    const prefersDark =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
        : false;
    return resolveInitialTheme(stored, prefersDark);
  } catch {
    return 'light';
  }
}

export function persistTheme(theme: ThemeMode): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    }
  } catch {
    // Ignore storage quota or sandbox restrictions
  }
}

export function applyDocumentTheme(theme: ThemeMode): void {
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.style.colorScheme = theme;
  }
}
