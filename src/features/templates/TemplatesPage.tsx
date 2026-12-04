import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  LayoutTemplate,
  Pencil,
  Search,
  Tag,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';
import {
  filterTemplatesByTagAndQuery,
  getAllTemplateTags,
} from '../../core/template-tags';
import { normalizeWorkflowTags } from '../../core/workflow-filters';
import { WORKFLOW_TEMPLATES } from '../../core/templates';
import type { ConnectionRecord, WorkflowTemplate } from '../../core/types';
import { apiFetch } from '../../lib/api';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';
import { useCreateWorkflowFromTemplate } from '../../hooks/useCreateWorkflowFromTemplate';
import { AppShell } from '../../components/layout/AppShell';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { TemplatePreviewModal } from './TemplatePreviewModal';

/**
 * F13 — Personal Template Library.
 *
 * Two tabs: the existing "Featured Templates" catalog and "My Templates",
 * the signed-in workspace's saved workflow templates (created from the
 * workflow editor's "Save as template" action).
 */

interface UserTemplateItem {
  id: string;
  name: string;
  description: string;
  tags: string[];
  created_at: string;
  updated_at: string;
}

export function TemplatesPage() {
  const { navigate } = useRouter();
  const { addToast } = useAppStore();
  const createFromTemplate = useCreateWorkflowFromTemplate();
  const [tab, setTab] = useState<'featured' | 'mine'>('featured');
  const [selectedTag, setSelectedTag] = useState('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [connections, setConnections] = useState<ConnectionRecord[]>([]);
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const [previewTemplate, setPreviewTemplate] = useState<WorkflowTemplate | null>(null);

  // F13 — personal templates state.
  const [myTemplates, setMyTemplates] = useState<UserTemplateItem[]>([]);
  const [mineLoading, setMineLoading] = useState(true);
  const [instantiatingId, setInstantiatingId] = useState<string | null>(null);
  const [editingTemplate, setEditingTemplate] = useState<UserTemplateItem | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editTagsInput, setEditTagsInput] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<UserTemplateItem | null>(null);
  const [deletingTemplate, setDeletingTemplate] = useState(false);

  useEffect(() => {
    apiFetch<{ connections: ConnectionRecord[] }>('/api/connections')
      .then((res) => setConnections(res.connections))
      .catch(() => {});
  }, []);

  const loadMyTemplates = useCallback(async () => {
    setMineLoading(true);
    try {
      const res = await apiFetch<{ templates: UserTemplateItem[] }>('/api/user-templates');
      setMyTemplates(Array.isArray(res.templates) ? res.templates : []);
    } catch (err) {
      setMyTemplates([]);
      addToast({
        type: 'error',
        title: 'Failed to load templates',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setMineLoading(false);
    }
  }, [addToast]);

  // Load personal templates lazily whenever the "My Templates" tab shows.
  useEffect(() => {
    if (tab === 'mine') {
      void loadMyTemplates();
    }
  }, [tab, loadMyTemplates]);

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
    if (!WORKFLOW_TEMPLATES.some((t) => t.id === tplId)) return;
    setCreatingId(tplId);
    const createdId = await createFromTemplate(tplId);
    if (createdId) {
      setPreviewTemplate(null);
    }
    setCreatingId(null);
  };

  const handleUseMyTemplate = async (tpl: UserTemplateItem) => {
    if (instantiatingId) return;
    setInstantiatingId(tpl.id);
    try {
      const res = await apiFetch<{ id: string }>(
        `/api/user-templates/${encodeURIComponent(tpl.id)}/instantiate`,
        { method: 'POST' }
      );
      if (!res?.id) {
        throw new Error('The server did not return a workflow id.');
      }
      addToast({ type: 'success', title: `Created workflow from "${tpl.name}"` });
      navigate(`/workflows/${res.id}/editor`);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not create workflow',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setInstantiatingId(null);
    }
  };

  const openEditTemplate = (tpl: UserTemplateItem) => {
    setEditingTemplate(tpl);
    setEditName(tpl.name);
    setEditDescription(tpl.description || '');
    setEditTagsInput((Array.isArray(tpl.tags) ? tpl.tags : []).join(', '));
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTemplate) return;
    setSavingEdit(true);
    try {
      const nextTags = normalizeWorkflowTags(editTagsInput);
      const res = await apiFetch<{ template?: UserTemplateItem }>(
        `/api/user-templates/${encodeURIComponent(editingTemplate.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            name: editName.trim(),
            description: editDescription.trim(),
            tags: nextTags,
          }),
        }
      );
      const updated = res.template || {
        ...editingTemplate,
        name: editName.trim(),
        description: editDescription.trim(),
        tags: nextTags,
      };
      setMyTemplates((prev) => prev.map((t) => (t.id === editingTemplate.id ? updated : t)));
      setEditingTemplate(null);
      addToast({ type: 'success', title: 'Template updated' });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to update template',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteTemplate = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeletingTemplate(true);
    try {
      await apiFetch(`/api/user-templates/${encodeURIComponent(target.id)}`, {
        method: 'DELETE',
      });
      setDeleteTarget(null);
      setMyTemplates((prev) => prev.filter((t) => t.id !== target.id));
      addToast({ type: 'success', title: `Deleted template "${target.name}"` });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to delete template',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setDeletingTemplate(false);
    }
  };

  const tabButtonClass = (active: boolean) =>
    `px-3.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
      active
        ? 'bg-white dark:bg-surface-1 text-slate-900 dark:text-white shadow-xs'
        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
    }`;

  return (
    <AppShell title="Workflow Templates">
      <div className="space-y-5">
        {/* F13 — Featured | My Templates tab switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label="Template library views"
            data-testid="templates-tab-switcher"
            className="inline-flex items-center gap-1 p-1 rounded-lg fs-chip"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'featured'}
              data-testid="templates-tab-featured"
              onClick={() => setTab('featured')}
              className={tabButtonClass(tab === 'featured')}
            >
              Featured Templates
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'mine'}
              data-testid="templates-tab-mine"
              onClick={() => setTab('mine')}
              className={tabButtonClass(tab === 'mine')}
            >
              My Templates
            </button>
          </div>
          {tab === 'mine' && !mineLoading && (
            <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {myTemplates.length} saved template{myTemplates.length === 1 ? '' : 's'}
            </p>
          )}
        </div>

        {tab === 'featured' ? (
          <>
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
                          ? 'border-accent bg-accent-soft text-accent'
                          : 'fs-border bg-white dark:bg-surface-1 text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-600'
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
                  className="w-full pl-9 pr-8 py-2 text-xs rounded-lg fs-raised text-slate-900 dark:text-slate-100 focus:outline-none focus:border-accent"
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
              <div className="rounded-xl fs-panel p-10 text-center text-sm text-slate-500 dark:text-slate-400">
                No templates matched your filter. Try selecting &ldquo;All&rdquo; or clearing the search box.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {filtered.map((tpl) => {
                  const missing = tpl.requiredProviders.filter((p) => !connectedProviders.has(p));
                  return (
                    <div
                      key={tpl.id}
                      data-testid={`catalog-template-${tpl.id}`}
                      className="rounded-xl fs-panel p-5 flex flex-col justify-between gap-4 hover:border-accent/60 transition-colors"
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
                              className="px-2 py-0.5 text-[11px] font-medium rounded border fs-border fs-chip text-slate-600 dark:text-slate-300 hover:border-accent"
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
                          className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg border fs-border hover:border-accent text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Preview</span>
                        </button>

                        <button
                          type="button"
                          disabled={creatingId === tpl.id}
                          onClick={() => handleUseTemplate(tpl.id)}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-accent hover:bg-accent-deep text-white text-xs font-medium transition-colors"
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
          </>
        ) : (
          /* F13 — My Templates (personal template library) */
          mineLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-48 rounded-xl fs-panel animate-pulse" />
              ))}
            </div>
          ) : myTemplates.length === 0 ? (
            <div className="rounded-xl fs-panel p-10 text-center" data-testid="my-templates-empty">
              <LayoutTemplate className="w-7 h-7 mx-auto mb-2 text-slate-400 opacity-60" />
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                No personal templates yet
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                Save any workflow as a template from the workflow editor.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {myTemplates.map((tpl) => {
                const tplTags = Array.isArray(tpl.tags) ? tpl.tags : [];
                return (
                  <div
                    key={tpl.id}
                    data-testid={`my-template-${tpl.id}`}
                    className="rounded-xl fs-panel p-5 flex flex-col justify-between gap-4 hover:border-accent/60 transition-colors"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span>Personal template</span>
                        <span className="tabular-nums">
                          Updated {new Date(tpl.updated_at).toLocaleDateString()}
                        </span>
                      </div>
                      <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100 mt-1.5">
                        {tpl.name}
                      </h2>
                      <p className="text-xs text-slate-600 dark:text-slate-400 mt-2 leading-relaxed line-clamp-2">
                        {tpl.description || 'No description.'}
                      </p>

                      {tplTags.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 mt-3">
                          {tplTags.map((tag) => (
                            <span
                              key={tag}
                              className="px-2 py-0.5 text-[11px] font-medium rounded border fs-border fs-chip text-slate-600 dark:text-slate-300 whitespace-nowrap"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        data-testid={`use-template-${tpl.id}`}
                        disabled={instantiatingId === tpl.id}
                        onClick={() => handleUseMyTemplate(tpl)}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-accent hover:bg-accent-deep text-white text-xs font-medium transition-colors disabled:opacity-60"
                      >
                        <Workflow className="w-3.5 h-3.5" />
                        <span>{instantiatingId === tpl.id ? 'Creating...' : 'Use Template'}</span>
                      </button>

                      <button
                        type="button"
                        data-testid={`edit-template-${tpl.id}`}
                        onClick={() => openEditTemplate(tpl)}
                        aria-label={`Edit template ${tpl.name}`}
                        title="Edit template"
                        className="p-2 rounded-lg border fs-border hover:border-accent hover:text-accent transition-colors shrink-0"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        data-testid={`delete-template-${tpl.id}`}
                        onClick={() => setDeleteTarget(tpl)}
                        aria-label={`Delete template ${tpl.name}`}
                        title="Delete template"
                        className="p-2 rounded-lg border fs-border hover:border-rose-400 hover:text-rose-600 dark:hover:text-rose-400 transition-colors shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )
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

      {/* F13 — edit personal template modal */}
      {editingTemplate && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="edit-template-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
        >
          <form
            onSubmit={handleSaveTemplate}
            className="w-full max-w-md rounded-xl fs-raised p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Edit Template</h2>
              <button
                type="button"
                onClick={() => setEditingTemplate(null)}
                aria-label="Close edit template modal"
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label htmlFor="tpl-name" className="block text-sm font-medium mb-1">
                Template Name
              </label>
              <input
                id="tpl-name"
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg fs-inset"
              />
            </div>

            <div>
              <label htmlFor="tpl-desc" className="block text-sm font-medium mb-1">
                Description
              </label>
              <textarea
                id="tpl-desc"
                rows={2}
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
                placeholder="What does this template automate?"
                className="w-full px-3 py-2 text-sm rounded-lg fs-inset"
              />
            </div>

            <div>
              <label htmlFor="tpl-tags" className="block text-sm font-medium mb-1">
                Tags (comma-separated)
              </label>
              <input
                id="tpl-tags"
                value={editTagsInput}
                onChange={(e) => setEditTagsInput(e.target.value)}
                placeholder="e.g., Marketing, Notifications"
                className="w-full px-3 py-2 text-sm rounded-lg fs-inset"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingTemplate(null)}
                className="px-4 py-2 text-sm font-medium rounded-lg border fs-border"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-accent hover:bg-accent-deep disabled:opacity-60 text-white"
              >
                {savingEdit ? 'Saving...' : 'Save Template'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* F13 — delete personal template confirmation */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete template?"
        description={`Deleting "${deleteTarget?.name}" removes it from your personal template library. Workflows created from it are not affected.`}
        confirmLabel={deletingTemplate ? 'Deleting...' : 'Delete Template'}
        destructive
        onConfirm={handleDeleteTemplate}
        onCancel={() => setDeleteTarget(null)}
      />
    </AppShell>
  );
}
