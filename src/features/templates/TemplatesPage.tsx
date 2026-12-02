import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Search,
  Tag,
  Workflow,
  X,
} from 'lucide-react';
import {
  filterTemplatesByTagAndQuery,
  getAllTemplateTags,
} from '../../core/template-tags';
import { WORKFLOW_TEMPLATES } from '../../core/templates';
import type { ConnectionRecord, WorkflowTemplate } from '../../core/types';
import { apiFetch } from '../../lib/api';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';
import { AppShell } from '../../components/layout/AppShell';
import { TemplatePreviewModal } from './TemplatePreviewModal';

export function TemplatesPage() {
  const { navigate } = useRouter();
  const { addToast } = useAppStore();
  const [selectedTag, setSelectedTag] = useState('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [connections, setConnections] = useState<ConnectionRecord[]>([]);
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const [previewTemplate, setPreviewTemplate] = useState<WorkflowTemplate | null>(null);

  useEffect(() => {
    apiFetch<{ connections: ConnectionRecord[] }>('/api/connections')
      .then((res) => setConnections(res.connections))
      .catch(() => {});
  }, []);

  const tags = useMemo(
    () => ['All', ...getAllTemplateTags(WORKFLOW_TEMPLATES)],
    []
  );

  const connectedProviders = useMemo(
    () =>
      new Set<string>(
        connections.filter((c) => c.connection_status === 'connected').map((c) => c.provider)
      ),
    [connections]
  );

  const filtered = useMemo(
    () => filterTemplatesByTagAndQuery(WORKFLOW_TEMPLATES, selectedTag, searchQuery),
    [selectedTag, searchQuery]
  );

  const handleUseTemplate = async (tplId: string) => {
    const tpl = WORKFLOW_TEMPLATES.find((t) => t.id === tplId);
    if (!tpl) return;
    setCreatingId(tplId);
    try {
      const res = await apiFetch<{ id: string }>('/api/workflows', {
        method: 'POST',
        body: JSON.stringify({
          name: tpl.name,
          description: tpl.description,
          tags: tpl.tags,
          graph: tpl.graph,
        }),
      });
      addToast({ type: 'success', title: 'Workflow created from template' });
      setPreviewTemplate(null);
      navigate(`/workflows/${res.id}/editor`);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to use template',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setCreatingId(null);
    }
  };

  return (
    <AppShell title="Workflow Templates">
      <div className="space-y-5">
        {/* Search + Tag Filters */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label="Filter templates by tag"
            className="flex flex-wrap items-center gap-1.5"
          >
            <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400 mr-1">
              <Tag className="w-3.5 h-3.5" />
              <span>Filter:</span>
            </span>
            {tags.map((tag) => {
              const active = selectedTag === tag;
              return (
                <button
                  key={tag}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`catalog-tag-${tag}`}
                  onClick={() => setSelectedTag(tag)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md border whitespace-nowrap transition-colors ${
                    active
                      ? 'border-[#2563EB] bg-blue-50 dark:bg-blue-950/60 text-[#2563EB] dark:text-[#60A5FA]'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-600'
                  }`}
                >
                  {tag}
                </button>
              );
            })}
          </div>

          <div className="relative w-full lg:w-72 shrink-0">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search templates or tags..."
              aria-label="Search workflow templates"
              className="w-full pl-9 pr-8 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#2563EB]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear template search"
                className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            No templates matched your filter. Try selecting "All" or clearing the search box.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {filtered.map((tpl) => {
              const missing = tpl.requiredProviders.filter((p) => !connectedProviders.has(p));
              return (
                <div
                  key={tpl.id}
                  data-testid={`catalog-template-${tpl.id}`}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] p-5 flex flex-col justify-between gap-4 hover:border-[#2563EB]/60 transition-colors"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span>{tpl.category}</span>
                      <span className="tabular-nums">{tpl.graph.nodes.length} nodes</span>
                    </div>
                    <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100 mt-1.5">
                      {tpl.name}
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-2 leading-relaxed">
                      {tpl.description}
                    </p>

                    <div className="flex flex-wrap items-center gap-1.5 mt-3">
                      {tpl.tags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => setSelectedTag(tag)}
                          className="px-2 py-0.5 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#222E40] text-slate-600 dark:text-slate-300 hover:border-[#2563EB]"
                        >
                          {tag}
                        </button>
                      ))}
                    </div>

                    {tpl.requiredProviders.length > 0 && (
                      <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
                        {missing.length === 0 ? (
                          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Required connectors ready
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-medium">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            Setup needed: {missing.join(', ')}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid={`catalog-preview-${tpl.id}`}
                      onClick={() => setPreviewTemplate(tpl)}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-[#2563EB] text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Preview</span>
                    </button>

                    <button
                      type="button"
                      disabled={creatingId === tpl.id}
                      onClick={() => handleUseTemplate(tpl.id)}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-medium transition-colors"
                    >
                      <Workflow className="w-3.5 h-3.5" />
                      <span>{creatingId === tpl.id ? 'Creating...' : 'Use Template'}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {previewTemplate && (
        <TemplatePreviewModal
          template={previewTemplate}
          missingProviders={previewTemplate.requiredProviders.filter(
            (p) => !connectedProviders.has(p)
          )}
          creating={creatingId === previewTemplate.id}
          onClose={() => setPreviewTemplate(null)}
          onUseTemplate={handleUseTemplate}
        />
      )}
    </AppShell>
  );
}
