import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Eye,
  Loader2,
  Tag,
  Workflow,
} from 'lucide-react';
import {
  filterTemplatesByTagAndQuery,
  getAllTemplateTags,
} from '../../core/template-tags';
import { WORKFLOW_TEMPLATES } from '../../core/templates';
import type { WorkflowTemplate } from '../../core/types';
import { TemplatePreviewModal } from '../templates/TemplatePreviewModal';

interface FeaturedTemplatesProps {
  connections: Array<{ provider: string; connection_status: string }>;
  creatingTemplateId: string | null;
  onSelectTemplate: (templateId: string) => void;
  onBrowseAll: () => void;
}

interface TemplateCardProps {
  template: WorkflowTemplate;
  missingProviders: string[];
  isCreating: boolean;
  disabled: boolean;
  onPreview: (template: WorkflowTemplate) => void;
  onUseDirect: (templateId: string) => void;
}

function TemplateCard({
  template,
  missingProviders,
  isCreating,
  disabled,
  onPreview,
  onUseDirect,
}: TemplateCardProps) {
  return (
    <div
      data-testid={`featured-template-${template.id}`}
      className="group rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#222E40]/60 hover:border-[#2563EB] dark:hover:border-[#60A5FA] hover:shadow-sm p-4 flex flex-col justify-between gap-3 transition-all"
    >
      <button
        type="button"
        onClick={() => onPreview(template)}
        className="text-left focus:outline-none"
      >
        <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span>{template.category}</span>
          <span className="tabular-nums">{template.graph.nodes.length} nodes</span>
        </div>

        <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 group-hover:text-[#2563EB] dark:group-hover:text-[#60A5FA] mt-1.5 transition-colors">
          {template.name}
        </h3>

        <p className="text-xs text-slate-600 dark:text-slate-400 mt-1.5 line-clamp-2 leading-relaxed">
          {template.description}
        </p>

        <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
          {template.tags.map((tag) => (
            <span
              key={tag}
              className="px-1.5 py-0.5 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B2434] text-slate-600 dark:text-slate-300"
            >
              {tag}
            </span>
          ))}
        </div>
      </button>

      <div className="pt-2.5 border-t border-slate-100 dark:border-slate-700/60 flex items-center justify-between gap-2 text-xs">
        {template.requiredProviders.length === 0 ? (
          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>Ready</span>
          </span>
        ) : missingProviders.length === 0 ? (
          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>Ready</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-medium truncate">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Needs: {missingProviders.join(', ')}</span>
          </span>
        )}

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid={`preview-template-${template.id}`}
            onClick={() => onPreview(template)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-[#2563EB] hover:text-[#2563EB] dark:hover:text-[#60A5FA] font-medium whitespace-nowrap"
          >
            <Eye className="w-3 h-3" />
            <span>Preview</span>
          </button>

          <button
            type="button"
            disabled={disabled}
            onClick={() => onUseDirect(template.id)}
            className="inline-flex items-center gap-1 font-semibold text-[#2563EB] dark:text-[#60A5FA] hover:underline disabled:opacity-60 whitespace-nowrap"
          >
            {isCreating ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Creating...</span>
              </>
            ) : (
              <>
                <span>Use</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

export function FeaturedTemplates({
  connections,
  creatingTemplateId,
  onSelectTemplate,
  onBrowseAll,
}: FeaturedTemplatesProps) {
  const [selectedTag, setSelectedTag] = useState('All');
  const [previewTemplate, setPreviewTemplate] = useState<WorkflowTemplate | null>(null);

  const connectedProviders = useMemo(
    () =>
      new Set<string>(
        connections.filter((c) => c.connection_status === 'connected').map((c) => c.provider)
      ),
    [connections]
  );

  const availableTags = useMemo(
    () => ['All', ...getAllTemplateTags(WORKFLOW_TEMPLATES)],
    []
  );

  const featured = useMemo(() => {
    const matches = filterTemplatesByTagAndQuery(WORKFLOW_TEMPLATES, selectedTag);
    return matches.slice(0, 6);
  }, [selectedTag]);

  return (
    <section
      aria-label="Featured Templates"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434] p-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
        <div className="flex items-center gap-2">
          <Workflow className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
              Featured Templates
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Filter by category tag, preview with a dry-run Test Run, or launch directly in the editor.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onBrowseAll}
          className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline whitespace-nowrap self-start sm:self-auto"
        >
          Browse all {WORKFLOW_TEMPLATES.length} templates
        </button>
      </div>

      {/* Category Tag Filter Bar */}
      <div
        role="tablist"
        aria-label="Filter featured templates by tag"
        className="flex flex-wrap items-center gap-1.5 mb-4"
      >
        <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400 mr-1">
          <Tag className="w-3.5 h-3.5" />
          <span>Tags:</span>
        </span>
        {availableTags.map((tag) => {
          const active = selectedTag === tag;
          return (
            <button
              key={tag}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`featured-tag-${tag}`}
              onClick={() => setSelectedTag(tag)}
              className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                active
                  ? 'border-[#2563EB] bg-blue-50 dark:bg-blue-950/60 text-[#2563EB] dark:text-[#60A5FA]'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]/60 text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-600'
              }`}
            >
              {tag}
            </button>
          );
        })}
      </div>

      {featured.length === 0 ? (
        <p className="text-xs text-slate-500 dark:text-slate-400 py-6 text-center">
          No templates matched tag "{selectedTag}".
        </p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {featured.map((tpl) => {
            const missing = tpl.requiredProviders.filter((p) => !connectedProviders.has(p));
            return (
              <TemplateCard
                key={tpl.id}
                template={tpl}
                missingProviders={missing}
                isCreating={creatingTemplateId === tpl.id}
                disabled={creatingTemplateId !== null}
                onPreview={(t) => setPreviewTemplate(t)}
                onUseDirect={onSelectTemplate}
              />
            );
          })}
        </div>
      )}

      {previewTemplate && (
        <TemplatePreviewModal
          template={previewTemplate}
          missingProviders={previewTemplate.requiredProviders.filter(
            (p) => !connectedProviders.has(p)
          )}
          creating={creatingTemplateId === previewTemplate.id}
          onClose={() => setPreviewTemplate(null)}
          onUseTemplate={(tplId) => {
            onSelectTemplate(tplId);
          }}
        />
      )}
    </section>
  );
}
