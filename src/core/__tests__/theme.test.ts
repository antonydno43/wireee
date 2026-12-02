import test from 'node:test';
import assert from 'node:assert/strict';
import { getNextTheme, resolveInitialTheme, THEME_STORAGE_KEY } from '../theme.ts';

test('resolveInitialTheme respects explicit stored theme and falls back to OS preference', () => {
  assert.equal(THEME_STORAGE_KEY, 'flow_studio_theme');
  assert.equal(resolveInitialTheme('dark', false), 'dark');
  assert.equal(resolveInitialTheme('light', true), 'light');
  assert.equal(resolveInitialTheme(null, true), 'dark');
  assert.equal(resolveInitialTheme(null, false), 'light');
  assert.equal(resolveInitialTheme('invalid', false), 'light');
});

test('getNextTheme toggles cleanly between light and dark', () => {
  assert.equal(getNextTheme('light'), 'dark');
  assert.equal(getNextTheme('dark'), 'light');
});
