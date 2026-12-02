import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkflowRecord } from '../types';
import {
  filterAndSortWorkflows,
  getAllWorkflowTags,
  normalizeWorkflowTags,
} from '../workflow-filters';

const SAMPLE_WORKFLOWS: WorkflowRecord[] = [
  {
    id: 'wf_1',
    workspace_id: 'ws_1',
    folder_id: 'fld_sales',
    name: 'Lead Enrichment Pipeline',
    description: 'Sync CRM leads from webhook',
    status: 'active',
    is_favorite: true,
    tags: ['Marketing', 'Data Sync'],
    current_draft_version_id: 'v1',
    published_version_id: 'v1',
    created_at: '2026-01-01T10:00:00Z',
    updated_at: '2026-01-03T10:00:00Z',
  },
  {
    id: 'wf_2',
    workspace_id: 'ws_1',
    folder_id: null,
    name: 'Daily Digest Mailer',
    description: 'Send morning summary email',
    status: 'draft',
    is_favorite: false,
    tags: ['Notifications', 'Scheduling'],
    current_draft_version_id: 'v2',
    published_version_id: null,
    created_at: '2026-01-01T11:00:00Z',
    updated_at: '2026-01-04T10:00:00Z',
  },
  {
    id: 'wf_3',
    workspace_id: 'ws_1',
    folder_id: 'fld_ops',
    name: 'Invoice Escalation',
    description: 'Retry overdue billing alerts',
    status: 'inactive',
    is_favorite: false,
    tags: ['Billing', 'Operations'],
    current_draft_version_id: 'v3',
    published_version_id: 'v3',
    created_at: '2026-01-01T12:00:00Z',
    updated_at: '2026-01-02T10:00:00Z',
  },
  {
    id: 'wf_4',
    workspace_id: 'ws_1',
    folder_id: null,
    name: 'Deprecated Hook',
    description: 'Old webhook handler',
    status: 'archived',
    is_favorite: false,
    tags: ['APIs & Webhooks'],
    current_draft_version_id: 'v4',
    published_version_id: null,
    created_at: '2026-01-01T08:00:00Z',
    updated_at: '2026-01-01T08:00:00Z',
  },
];

test('normalizeWorkflowTags deduplicates case-insensitively and parses comma or JSON strings', () => {
  assert.deepEqual(normalizeWorkflowTags(' Marketing , data sync, marketing , '), [
    'Marketing',
    'data sync',
  ]);
  assert.deepEqual(normalizeWorkflowTags('["Billing","billing","Operations"]'), [
    'Billing',
    'Operations',
  ]);
  assert.deepEqual(normalizeWorkflowTags(['  Ops ', '', 'Ops']), ['Ops']);
});

test('getAllWorkflowTags collects sorted unique tags across workflows', () => {
  assert.deepEqual(getAllWorkflowTags(SAMPLE_WORKFLOWS), [
    'APIs & Webhooks',
    'Billing',
    'Data Sync',
    'Marketing',
    'Notifications',
    'Operations',
    'Scheduling',
  ]);
});

test('filterAndSortWorkflows searches by name, tag keyword, and status keyword', () => {
  const base = {
    query: '',
    status: 'all' as const,
    tag: 'all',
    folderId: 'all',
    onlyFavorites: false,
    sortBy: 'updated' as const,
  };

  // Default "all" hides archived workflows and sorts newest first
  assert.deepEqual(
    filterAndSortWorkflows(SAMPLE_WORKFLOWS, base).map((w) => w.id),
    ['wf_2', 'wf_1', 'wf_3']
  );

  // Search by name
  assert.deepEqual(
    filterAndSortWorkflows(SAMPLE_WORKFLOWS, { ...base, query: 'enrichment' }).map((w) => w.id),
    ['wf_1']
  );

  // Search by tag keyword
  assert.deepEqual(
    filterAndSortWorkflows(SAMPLE_WORKFLOWS, { ...base, query: 'marketing' }).map((w) => w.id),
    ['wf_1']
  );

  // Search by status keyword
  assert.deepEqual(
    filterAndSortWorkflows(SAMPLE_WORKFLOWS, { ...base, query: 'inactive' }).map((w) => w.id),
    ['wf_3']
  );

  // Filter by status tab + tag dropdown + sort by name
  assert.deepEqual(
    filterAndSortWorkflows(SAMPLE_WORKFLOWS, {
      ...base,
      status: 'active',
      tag: 'Data Sync',
    }).map((w) => w.id),
    ['wf_1']
  );

  assert.deepEqual(
    filterAndSortWorkflows(SAMPLE_WORKFLOWS, { ...base, status: 'archived' }).map((w) => w.id),
    ['wf_4']
  );

  assert.deepEqual(
    filterAndSortWorkflows(SAMPLE_WORKFLOWS, { ...base, sortBy: 'name' }).map((w) => w.id),
    ['wf_2', 'wf_3', 'wf_1']
  );
});
