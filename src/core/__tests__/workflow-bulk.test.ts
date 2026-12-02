import test from 'node:test';
import assert from 'node:assert/strict';
import {
  areAllVisibleSelected,
  areSomeVisibleSelected,
  pruneSelection,
  toggleSelectAllVisible,
  toggleWorkflowSelection,
} from '../workflow-bulk.ts';

test('toggleWorkflowSelection adds and removes individual IDs without mutating input', () => {
  const initial = ['wf_1'];
  const added = toggleWorkflowSelection(initial, 'wf_2');
  assert.deepEqual(added, ['wf_1', 'wf_2']);
  assert.deepEqual(initial, ['wf_1']);

  const removed = toggleWorkflowSelection(added, 'wf_1');
  assert.deepEqual(removed, ['wf_2']);
});

test('toggleSelectAllVisible selects all visible IDs and deselects only visible IDs when all are selected', () => {
  const withHidden = ['wf_hidden'];
  const selectedAll = toggleSelectAllVisible(withHidden, ['wf_1', 'wf_2']);
  assert.deepEqual(selectedAll, ['wf_hidden', 'wf_1', 'wf_2']);

  assert.equal(areAllVisibleSelected(selectedAll, ['wf_1', 'wf_2']), true);
  assert.equal(areSomeVisibleSelected(['wf_1'], ['wf_1', 'wf_2']), true);
  assert.equal(areSomeVisibleSelected(selectedAll, ['wf_1', 'wf_2']), false);

  const deselectedVisible = toggleSelectAllVisible(selectedAll, ['wf_1', 'wf_2']);
  assert.deepEqual(deselectedVisible, ['wf_hidden']);
});

test('pruneSelection removes deleted workflow IDs cleanly', () => {
  assert.deepEqual(pruneSelection(['wf_1', 'wf_2', 'wf_3'], ['wf_2']), ['wf_2']);
  assert.deepEqual(pruneSelection([], ['wf_2']), []);
});
