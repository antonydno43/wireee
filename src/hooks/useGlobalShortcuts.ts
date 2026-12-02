import { useEffect, useRef } from 'react';
import {
  matchNavigationChord,
  shouldIgnoreShortcutTarget,
} from '../core/command-palette';

export interface UseGlobalShortcutsOptions {
  enabled?: boolean;
  paletteOpen: boolean;
  onTogglePalette: () => void;
  onClosePalette: () => void;
  onNavigate: (path: string) => void;
}

export function useGlobalShortcuts({
  enabled = true,
  paletteOpen,
  onTogglePalette,
  onClosePalette,
  onNavigate,
}: UseGlobalShortcutsOptions): void {
  const chordPrefixRef = useRef<{ key: string; expiresAt: number } | null>(null);

  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Cmd+K or Ctrl+K toggles the global Command Palette anywhere
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        chordPrefixRef.current = null;
        onTogglePalette();
        return;
      }

      if (paletteOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          onClosePalette();
        }
        return;
      }

      // Skip single-key / chord navigation when typing in form controls or using modifiers
      if (e.metaKey || e.ctrlKey || e.altKey) {
        chordPrefixRef.current = null;
        return;
      }
      if (shouldIgnoreShortcutTarget(e.target as HTMLElement | null)) {
        chordPrefixRef.current = null;
        return;
      }

      const now = Date.now();
      const pending = chordPrefixRef.current;

      if (pending && now <= pending.expiresAt) {
        const targetPath = matchNavigationChord(pending.key, e.key);
        chordPrefixRef.current = null;
        if (targetPath) {
          e.preventDefault();
          onNavigate(targetPath);
        }
        return;
      }

      if (e.key.toLowerCase() === 'g' && !e.shiftKey) {
        chordPrefixRef.current = {
          key: 'g',
          expiresAt: now + 900,
        };
      } else {
        chordPrefixRef.current = null;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enabled, paletteOpen, onTogglePalette, onClosePalette, onNavigate]);
}
