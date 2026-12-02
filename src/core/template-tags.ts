import type { WorkflowTemplate } from './types';

export const PRIMARY_TEMPLATE_TAGS = ['Marketing', 'Data Sync', 'Notifications'] as const;

export function getAllTemplateTags(templates: WorkflowTemplate[]): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];

  for (const tag of PRIMARY_TEMPLATE_TAGS) {
    if (templates.some((t) => t.tags.includes(tag))) {
      seen.add(tag);
      ordered.push(tag);
    }
  }

  for (const tpl of templates) {
    for (const tag of tpl.tags) {
      if (!seen.has(tag)) {
        seen.add(tag);
        ordered.push(tag);
      }
    }
  }

  return ordered;
}

export function filterTemplatesByTagAndQuery(
  templates: WorkflowTemplate[],
  selectedTag: string,
  searchQuery = ''
): WorkflowTemplate[] {
  const q = searchQuery.trim().toLowerCase();
  return templates.filter((tpl) => {
    const matchesTag = selectedTag === 'All' || tpl.tags.includes(selectedTag);
    if (!matchesTag) return false;
    if (!q) return true;
    return (
      tpl.name.toLowerCase().includes(q) ||
      tpl.description.toLowerCase().includes(q) ||
      tpl.category.toLowerCase().includes(q) ||
      tpl.tags.some((tag) => tag.toLowerCase().includes(q))
    );
  });
}

export function extractTemplateDefaultTriggerData(template: WorkflowTemplate): unknown {
  const triggerNode = template.graph.nodes.find(
    (n) => n.type === 'trigger' || (n.data?.nodeType || '').endsWith('_trigger')
  );
  if (!triggerNode) return {};
  const cfg = triggerNode.data?.config || {};
  if (cfg.testPayload !== undefined) {
    if (typeof cfg.testPayload === 'string') {
      try {
        return JSON.parse(cfg.testPayload);
      } catch {
        return { raw: cfg.testPayload };
      }
    }
    return cfg.testPayload;
  }
  if (triggerNode.data?.nodeType === 'schedule_trigger') {
    return {
      scheduledFor: '2026-11-28T09:00:00.000Z',
      cronExpression: String(cfg.cronExpression || '0 9 * * *'),
      timezone: String(cfg.timezone || 'UTC'),
    };
  }
  if (triggerNode.data?.nodeType === 'webhook_trigger') {
    return {
      method: String(cfg.httpMethod || 'POST'),
      headers: { 'content-type': 'application/json' },
      query: {},
      body: { event: 'sample.event', id: 'evt_101' },
    };
  }
  return {};
}
