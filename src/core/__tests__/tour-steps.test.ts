import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePopoverPosition,
  GUIDED_TOUR_STEPS,
  isEditorPath,
} from '../../components/tour/tourSteps';

test('GUIDED_TOUR_STEPS covers both Main Navigation and Workflow Editor with unique IDs', () => {
  const ids = new Set(GUIDED_TOUR_STEPS.map((s) => s.id));
  assert.equal(ids.size, GUIDED_TOUR_STEPS.length);

  const navSteps = GUIDED_TOUR_STEPS.filter((s) => s.section === 'Main Navigation');
  const editorSteps = GUIDED_TOUR_STEPS.filter((s) => s.section === 'Workflow Editor');
  assert.ok(navSteps.length >= 3, 'Should include multiple Main Navigation tour steps');
  assert.ok(editorSteps.length >= 3, 'Should include multiple Workflow Editor tour steps');
  assert.ok(navSteps.some((s) => s.id === 'global-search'), 'Should highlight global search in navbar');
});

test('isEditorPath matches workflow editor routes accurately', () => {
  assert.equal(isEditorPath('/workflows/abc-123/editor'), true);
  assert.equal(isEditorPath('/workflows'), false);
  assert.equal(isEditorPath('/dashboard'), false);
  assert.equal(isEditorPath('/workflows/abc-123/settings'), false);
});

test('computePopoverPosition keeps dialog clamped inside desktop and mobile viewports', () => {
  const desktop = { width: 1440, height: 900 };
  const popover = { width: 360, height: 250 };

  const rightOfSidebar = computePopoverPosition(
    { left: 0, top: 0, right: 256, bottom: 900, width: 256, height: 900 },
    desktop,
    popover,
    'right'
  );
  assert.ok(rightOfSidebar.left >= 256 + 14);
  assert.ok(rightOfSidebar.left + popover.width <= desktop.width - 16);
  assert.ok(rightOfSidebar.top >= 16 && rightOfSidebar.top + popover.height <= desktop.height - 16);

  const mobile = { width: 390, height: 844 };
  const mobilePopover = { width: 358, height: 260 };
  const clampedMobile = computePopoverPosition(
    { left: 320, top: 10, right: 380, bottom: 50, width: 60, height: 40 },
    mobile,
    mobilePopover,
    'left'
  );
  assert.ok(clampedMobile.left >= 16);
  assert.ok(clampedMobile.left + mobilePopover.width <= mobile.width - 16);
  assert.ok(clampedMobile.top >= 16);
  assert.ok(clampedMobile.top + mobilePopover.height <= mobile.height - 16);
});
