import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  filterCommandItems,
  GLOBAL_NAVIGATION_COMMANDS,
  matchNavigationChord,
  shouldIgnoreShortcutTarget,
} from '../command-palette';
import { ErrorBoundary } from '../../components/ui/ErrorBoundary';

test('filterCommandItems filters pages and actions by label, keyword, and multi-token query', () => {
  const all = filterCommandItems(GLOBAL_NAVIGATION_COMMANDS, '');
  assert.equal(all.length, GLOBAL_NAVIGATION_COMMANDS.length);

  const dashMatches = filterCommandItems(GLOBAL_NAVIGATION_COMMANDS, 'dash');
  assert.ok(dashMatches.some((item) => item.id === 'nav-dashboard'));

  const wfMatches = filterCommandItems(GLOBAL_NAVIGATION_COMMANDS, 'workflows');
  assert.ok(wfMatches.some((item) => item.id === 'nav-workflows'));

  const multiToken = filterCommandItems(GLOBAL_NAVIGATION_COMMANDS, 'create workflow');
  assert.equal(multiToken.length, 1);
  assert.equal(multiToken[0].id, 'action-new-workflow');

  assert.deepEqual(filterCommandItems(GLOBAL_NAVIGATION_COMMANDS, 'zzzz_nonexistent'), []);
});

test('matchNavigationChord resolves G+key chords accurately', () => {
  assert.equal(matchNavigationChord('g', 'd'), '/dashboard');
  assert.equal(matchNavigationChord('G', 'W'), '/workflows');
  assert.equal(matchNavigationChord('g', 'e'), '/executions');
  assert.equal(matchNavigationChord('g', 'c'), '/connections');
  assert.equal(matchNavigationChord('g', 'z'), null);
  assert.equal(matchNavigationChord('k', 'd'), null);
});

test('shouldIgnoreShortcutTarget skips form inputs and contentEditable elements', () => {
  assert.equal(shouldIgnoreShortcutTarget({ tagName: 'INPUT' }), true);
  assert.equal(shouldIgnoreShortcutTarget({ tagName: 'textarea' }), true);
  assert.equal(shouldIgnoreShortcutTarget({ tagName: 'SELECT' }), true);
  assert.equal(shouldIgnoreShortcutTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(shouldIgnoreShortcutTarget({ tagName: 'DIV', isContentEditable: false }), false);
  assert.equal(shouldIgnoreShortcutTarget(null), false);
});

test('ErrorBoundary captures error state, renders Something went wrong UI, and resets cleanly', () => {
  const err = new Error('Unexpected node crash');
  const nextState = ErrorBoundary.getDerivedStateFromError(err);
  assert.equal(nextState.hasError, true);
  assert.equal(nextState.error?.message, 'Unexpected node crash');

  let resetCalled = false;
  const instance = new ErrorBoundary({
    children: React.createElement('div', null, 'Safe content'),
    onReset: () => {
      resetCalled = true;
    },
  });
  instance.state = nextState;

  const fallbackHtml = renderToStaticMarkup(instance.render() as React.ReactElement);
  assert.ok(fallbackHtml.includes('Something went wrong'));
  assert.ok(fallbackHtml.includes('Unexpected node crash'));
  assert.ok(fallbackHtml.includes('data-testid="error-boundary-reset"'));
  assert.ok(fallbackHtml.includes('Reset'));

  let updatedState: { hasError?: boolean; error?: Error | null } | null = null;
  instance.setState = ((partial: unknown) => {
    updatedState = partial as { hasError?: boolean; error?: Error | null };
  }) as typeof instance.setState;

  instance.handleReset();
  assert.equal(resetCalled, true);
  assert.deepEqual(updatedState, { hasError: false, error: null });
});
