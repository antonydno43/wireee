import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractTemplateDefaultTriggerData,
  filterTemplatesByTagAndQuery,
  getAllTemplateTags,
} from '../template-tags';
import { WORKFLOW_TEMPLATES } from '../templates';

test('getAllTemplateTags includes Marketing, Data Sync, and Notifications', () => {
  const tags = getAllTemplateTags(WORKFLOW_TEMPLATES);
  assert.ok(tags.includes('Marketing'));
  assert.ok(tags.includes('Data Sync'));
  assert.ok(tags.includes('Notifications'));
  for (const tpl of WORKFLOW_TEMPLATES) {
    assert.ok(tpl.tags.length > 0, `Template ${tpl.id} must have at least one tag`);
  }
});

test('filterTemplatesByTagAndQuery filters templates accurately by tag and search query', () => {
  const all = filterTemplatesByTagAndQuery(WORKFLOW_TEMPLATES, 'All');
  assert.equal(all.length, WORKFLOW_TEMPLATES.length);

  const marketing = filterTemplatesByTagAndQuery(WORKFLOW_TEMPLATES, 'Marketing');
  assert.ok(marketing.length >= 2);
  assert.ok(marketing.every((t) => t.tags.includes('Marketing')));

  const dataSync = filterTemplatesByTagAndQuery(WORKFLOW_TEMPLATES, 'Data Sync');
  assert.ok(dataSync.length >= 3);
  assert.ok(dataSync.every((t) => t.tags.includes('Data Sync')));

  const notifications = filterTemplatesByTagAndQuery(WORKFLOW_TEMPLATES, 'Notifications');
  assert.ok(notifications.length >= 3);
  assert.ok(notifications.every((t) => t.tags.includes('Notifications')));

  const narrowed = filterTemplatesByTagAndQuery(WORKFLOW_TEMPLATES, 'Notifications', 'Discord');
  assert.equal(narrowed.length, 1);
  assert.equal(narrowed[0].id, 'tpl_outlook_notify');
});

test('extractTemplateDefaultTriggerData returns sample input for manual and webhook templates', () => {
  const vipTpl = WORKFLOW_TEMPLATES.find((t) => t.id === 'tpl_vip_order_routing')!;
  const vipData = extractTemplateDefaultTriggerData(vipTpl) as { amount: number };
  assert.equal(vipData.amount, 1500);

  const webhookTpl = WORKFLOW_TEMPLATES.find((t) => t.id === 'tpl_webhook_email')!;
  const webhookData = extractTemplateDefaultTriggerData(webhookTpl) as {
    body: { email: string };
  };
  assert.equal(webhookData.body.email, 'maya@example.com');
});
