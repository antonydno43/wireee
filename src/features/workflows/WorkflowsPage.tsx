import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Copy,
  Download,
  FolderPlus,
  PauseCircle,
  Play,
  Plus,
  Power,
  Search,
  Star,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { WorkflowRecord } from '../../core/types';
import type { WorkflowsOverviewStats } from '../../core/workflows-stats';
import {
  getBundleExportFilename,
  getWorkflowExportFilename,
} from '../../core/workflow-portability';
import {
  areAllVisibleSelected,
  areSomeVisibleSelected,
  pruneSelection,
  toggleSelectAllVisible,
  toggleWorkflowSelection,
} from '../../core/workflow-bulk';
import {
  SUGGESTED_WORKFLOW_TAGS,
  filterAndSortWorkflows,
  getAllWorkflowTags,
  normalizeWorkflowTags,
} from '../../core/workflow-filters';
import { apiFetch } from '../../lib/api';
import { downloadJsonFile as downloadJsonBlob } from '../../lib/download';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';
import { AppShell } from '../../components/layout/AppShell';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { ImportWorkflowModal } from './ImportWorkflowModal';
import { WorkflowsStatsPanel } from './WorkflowsStatsPanel';

interface FolderItem {
  id: string;
  name: string;
}

export function WorkflowsPage() {
  const { navigate, search } = useRouter();
  const { addToast } = useAppStore();

  const [workflows, setWorkflows] = useState<WorkflowRecord[]>([]);
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'draft' | 'inactive' | 'archived'>('all');
  const [tagFilter, setTagFilter] = useState<string>('all');
  const [folderFilter, setFolderFilter] = useState<string>('all');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [sortBy, setSortBy] = useState<'updated' | 'name'>('updated');

  const [createModalOpen, setCreateModalOpen] = useState(() => new URLSearchParams(search).get('new') === '1');

  // Keep the create modal in sync with ?new=1 while already mounted — the
  // header "New Workflow" button and the command palette navigate to
  // /workflows?new=1 even when this page is the current route.
  useEffect(() => {
    if (new URLSearchParams(search).get('new') === '1') {
      setCreateModalOpen(true);
    }
  }, [search]);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newFolderId, setNewFolderId] = useState('');
  const [newTagsInput, setNewTagsInput] = useState('');

  const [editingTagsWf, setEditingTagsWf] = useState<WorkflowRecord | null>(null);
  const [editingTagsInput, setEditingTagsInput] = useState('');
  const [savingTags, setSavingTags] = useState(false);

  const [importModalOpen, setImportModalOpen] = useState(false);
  const [exportingBackup, setExportingBackup] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; name: string; permanent: boolean } | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkBusy, setBulkBusy] = useState<'pause' | 'duplicate' | 'delete' | 'export' | null>(null);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const selectAllRef = useRef<HTMLInputElement>(null);

  const [stats, setStats] = useState<WorkflowsOverviewStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsError, setStatsError] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    setStatsLoading(true);
    setStatsError(null);
    try {
      const statsRes = await apiFetch<WorkflowsOverviewStats>('/api/workflows/stats');
      setStats(statsRes);
    } catch (err) {
      setStatsError(err instanceof Error ? err.message : 'Failed to load workflow stats.');
    } finally {
      setStatsLoading(false);
    }
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    setStatsLoading(true);
    try {
      const [wfRes, folderRes, statsRes] = await Promise.all([
        apiFetch<{ workflows: WorkflowRecord[] }>('/api/workflows'),
        apiFetch<{ folders: FolderItem[] }>('/api/folders'),
        apiFetch<WorkflowsOverviewStats>('/api/workflows/stats').catch((err) => {
          setStatsError(err instanceof Error ? err.message : 'Failed to load workflow stats.');
          return null;
        }),
      ]);
      setWorkflows(wfRes.workflows);
      setFolders(folderRes.folders);
      if (statsRes) {
        setStats(statsRes);
        setStatsError(null);
      }
      setSelectedIds((prev) => pruneSelection(prev, wfRes.workflows.map((w) => w.id)));
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load workflows',
        message: err instanceof Error ? err.message : 'Unknown error',
      });
    } finally {
      setLoading(false);
      setStatsLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const availableTags = useMemo(() => getAllWorkflowTags(workflows), [workflows]);

  const filtered = useMemo(() => {
    return filterAndSortWorkflows(workflows, {
      query,
      status: statusFilter,
      tag: tagFilter,
      folderId: folderFilter,
      onlyFavorites,
      sortBy,
    });
  }, [workflows, query, statusFilter, tagFilter, folderFilter, onlyFavorites, sortBy]);

  const hasActiveFilters =
    query.trim().length > 0 ||
    statusFilter !== 'all' ||
    tagFilter !== 'all' ||
    folderFilter !== 'all' ||
    onlyFavorites;

  const clearAllFilters = () => {
    setQuery('');
    setStatusFilter('all');
    setTagFilter('all');
    setFolderFilter('all');
    setOnlyFavorites(false);
  };

  const visibleIds = useMemo(() => filtered.map((w) => w.id), [filtered]);
  const allVisibleSelected = useMemo(
    () => areAllVisibleSelected(selectedIds, visibleIds),
    [selectedIds, visibleIds]
  );
  const someVisibleSelected = useMemo(
    () => areSomeVisibleSelected(selectedIds, visibleIds),
    [selectedIds, visibleIds]
  );

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const handleBulkAction = async (action: 'pause' | 'duplicate' | 'delete') => {
    if (selectedIds.length === 0) return;
    setBulkBusy(action);
    try {
      const res = await apiFetch<{ ok: boolean; affectedCount: number; createdIds?: string[] }>(
        '/api/workflows/bulk',
        {
          method: 'POST',
          body: JSON.stringify({
            action,
            ids: selectedIds,
            permanent: action === 'delete',
          }),
        }
      );
      if (action === 'pause') {
        addToast({
          type: 'info',
          title: `Paused ${res.affectedCount} workflow${res.affectedCount === 1 ? '' : 's'}`,
        });
      } else if (action === 'duplicate') {
        addToast({
          type: 'success',
          title: `Duplicated ${res.affectedCount} workflow${res.affectedCount === 1 ? '' : 's'}`,
        });
      } else {
        addToast({
          type: 'success',
          title: `Deleted ${res.affectedCount} workflow${res.affectedCount === 1 ? '' : 's'}`,
        });
      }
      setConfirmBulkDelete(false);
      setSelectedIds([]);
      await loadData();
    } catch (err) {
      addToast({
        type: 'error',
        title: `Bulk ${action} failed`,
        message: err instanceof Error ? err.message : 'Unable to complete bulk action.',
      });
    } finally {
      setBulkBusy(null);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    try {
      const tags = normalizeWorkflowTags(newTagsInput);
      const res = await apiFetch<{ id: string }>('/api/workflows', {
        method: 'POST',
        body: JSON.stringify({
          name: newName.trim(),
          description: newDesc.trim(),
          folder_id: newFolderId || null,
          tags,
        }),
      });
      setCreateModalOpen(false);
      setNewName('');
      setNewDesc('');
      setNewTagsInput('');
      addToast({ type: 'success', title: 'Workflow created' });
      navigate(`/workflows/${res.id}/editor`);
    } catch (err) {
      addToast({ type: 'error', title: 'Create failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const openEditTagsModal = (wf: WorkflowRecord) => {
    setEditingTagsWf(wf);
    setEditingTagsInput((wf.tags || []).join(', '));
  };

  const handleSaveTags = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTagsWf) return;
    setSavingTags(true);
    try {
      const nextTags = normalizeWorkflowTags(editingTagsInput);
      const res = await apiFetch<{ tags?: string[] }>(`/api/workflows/${editingTagsWf.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ tags: nextTags }),
      });
      const persisted = res.tags || nextTags;
      setWorkflows((prev) =>
        prev.map((w) => (w.id === editingTagsWf.id ? { ...w, tags: persisted } : w))
      );
      setEditingTagsWf(null);
      addToast({ type: 'success', title: 'Workflow tags updated' });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to update tags',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setSavingTags(false);
    }
  };

  const handleImported = async (res: { id: string; importedCount: number; setupSteps: string[] }) => {
    if (res.importedCount > 1) {
      addToast({
        type: 'success',
        title: `Imported ${res.importedCount} workflows`,
        message: res.setupSteps[0] || 'Saved to your workspace as draft workflows.',
      });
      await loadData();
    } else {
      addToast({
        type: 'success',
        title: 'Workflow imported',
        message: res.setupSteps[0] || 'Saved as a new draft workflow.',
      });
      navigate(`/workflows/${res.id}/editor`);
    }
  };

  const handleCreateFolder = async () => {
    if (!newFolderName.trim()) return;
    try {
      await apiFetch('/api/folders', {
        method: 'POST',
        body: JSON.stringify({ name: newFolderName.trim() }),
      });
      setNewFolderName('');
      loadData();
    } catch (err) {
      addToast({ type: 'error', title: 'Folder creation failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleToggleFavorite = async (wf: WorkflowRecord) => {
    await apiFetch(`/api/workflows/${wf.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_favorite: !wf.is_favorite }),
    });
    setWorkflows((prev) =>
      prev.map((w) => (w.id === wf.id ? { ...w, is_favorite: !wf.is_favorite } : w))
    );
  };

  const handleToggleActive = async (wf: WorkflowRecord) => {
    try {
      if (wf.status === 'active') {
        await apiFetch(`/api/workflows/${wf.id}/deactivate`, { method: 'POST' });
        addToast({ type: 'info', title: `"${wf.name}" deactivated` });
      } else {
        await apiFetch(`/api/workflows/${wf.id}/activate`, { method: 'POST' });
        addToast({ type: 'success', title: `"${wf.name}" activated` });
      }
      loadData();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Status update failed',
        message: err instanceof Error ? err.message : 'Fix validation errors in the editor first.',
      });
    }
  };

  const handleDuplicate = async (wf: WorkflowRecord) => {
    try {
      await apiFetch(`/api/workflows/${wf.id}/duplicate`, { method: 'POST' });
      addToast({ type: 'success', title: `Duplicated "${wf.name}"` });
      loadData();
    } catch (err) {
      addToast({ type: 'error', title: 'Duplicate failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const downloadJsonFile = (payload: unknown, filename: string) => downloadJsonBlob(payload, filename);

  const handleExport = async (wf: WorkflowRecord) => {
    try {
      const payload = await apiFetch<Record<string, unknown>>(`/api/workflows/${wf.id}/export`);
      downloadJsonFile(payload, getWorkflowExportFilename(wf.name));
      addToast({ type: 'success', title: `Exported "${wf.name}" JSON` });
    } catch (err) {
      addToast({ type: 'error', title: 'Export failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleExportBundle = async (ids?: string[]) => {
    if (ids && ids.length === 1) {
      const target = workflows.find((w) => w.id === ids[0]);
      if (target) {
        setBulkBusy('export');
        try {
          await handleExport(target);
        } finally {
          setBulkBusy(null);
        }
        return;
      }
    }

    if (ids) {
      setBulkBusy('export');
    } else {
      setExportingBackup(true);
    }

    try {
      const bundle = await apiFetch<{ workflowCount: number } & Record<string, unknown>>(
        '/api/workflows/export-bundle',
        {
          method: 'POST',
          body: JSON.stringify(ids ? { ids } : { includeArchived: false }),
        }
      );
      downloadJsonFile(bundle, getBundleExportFilename());
      addToast({
        type: 'success',
        title: `Exported ${bundle.workflowCount} workflow${bundle.workflowCount === 1 ? '' : 's'} backup`,
      });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Backup export failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setExportingBackup(false);
      setBulkBusy(null);
    }
  };

  const handleDeleteConfirmed = async () => {
    if (!confirmDelete) return;
    try {
      await apiFetch(
        `/api/workflows/${confirmDelete.id}${confirmDelete.permanent ? '?permanent=true' : ''}`,
        { method: 'DELETE' }
      );
      addToast({
        type: 'success',
        title: confirmDelete.permanent ? 'Workflow permanently deleted' : 'Workflow archived',
      });
      setConfirmDelete(null);
      loadData();
    } catch (err) {
      addToast({ type: 'error', title: 'Delete failed', message: err instanceof Error ? err.message : '' });
    }
  };

  return (
    <AppShell
      title="Workflows"
      action={
        <div className="flex items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            data-testid="export-backup-btn"
            disabled={exportingBackup || workflows.length === 0}
            onClick={() => handleExportBundle()}
            aria-label="Export Backup JSON"
            className="hidden md:inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40] text-xs sm:text-sm font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <Download className="w-4 h-4" />
            <span>{exportingBackup ? 'Exporting...' : 'Export Backup'}</span>
          </button>
          <button
            type="button"
            data-testid="import-json-btn"
            onClick={() => setImportModalOpen(true)}
            aria-label="Import JSON"
            className="inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40] text-xs sm:text-sm font-medium hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <Upload className="w-4 h-4" />
            <span className="hidden sm:inline">Import JSON</span>
            <span className="sm:hidden">Import</span>
          </button>
          <button
            type="button"
            onClick={() => setCreateModalOpen(true)}
            aria-label="New Workflow"
            className="inline-flex items-center gap-1.5 px-3 sm:px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white text-xs sm:text-sm font-medium whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span className="hidden sm:inline">New Workflow</span>
            <span className="sm:hidden">New</span>
          </button>
        </div>
      }
    >
      <div className={`space-y-5 ${selectedIds.length > 0 ? 'pb-24' : ''}`}>
        {/* Stats Dashboard Panel */}
        <WorkflowsStatsPanel
          stats={stats}
          loading={statsLoading}
          error={statsError}
          onRefresh={loadStats}
          onInspectExecution={(executionId) => navigate(`/executions/${executionId}`)}
        />

        {/* Search & Filter Bar */}
        <section
          aria-label="Search and filter workflows"
          data-testid="workflows-search-filter-bar"
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434] p-4 space-y-3"
        >
          <div className="flex flex-col lg:flex-row gap-3 lg:items-center justify-between">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <div className="relative flex-1 min-w-[220px] max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                <input
                  type="text"
                  data-testid="workflows-search-input"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search by name, tag, or status..."
                  aria-label="Search workflows by name, tag, or status"
                  className="w-full pl-9 pr-8 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40] focus:outline-none focus:border-[#2563EB]"
                />
                {query && (
                  <button
                    type="button"
                    data-testid="workflows-search-clear"
                    onClick={() => setQuery('')}
                    aria-label="Clear search query"
                    className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div
                role="tablist"
                aria-label="Filter by workflow status"
                className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#222E40]"
              >
                {(['all', 'active', 'draft', 'inactive', 'archived'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === st}
                    data-testid={`status-filter-${st}`}
                    onClick={() => setStatusFilter(st)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize whitespace-nowrap transition-colors ${
                      statusFilter === st
                        ? 'bg-white dark:bg-[#1B2434] text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter by tag"
                data-testid="tag-filter-select"
                value={tagFilter}
                onChange={(e) => setTagFilter(e.target.value)}
                className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
              >
                <option value="all">All Tags</option>
                {availableTags.map((tag) => (
                  <option key={tag} value={tag}>
                    {tag}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by folder"
                value={folderFilter}
                onChange={(e) => setFolderFilter(e.target.value)}
                className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
              >
                <option value="all">All Folders</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>

              <button
                type="button"
                data-testid="favorites-filter-btn"
                onClick={() => setOnlyFavorites((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border whitespace-nowrap ${
                  onlyFavorites
                    ? 'border-amber-400 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                <Star className="w-3.5 h-3.5" />
                <span>Favorites</span>
              </button>

              <select
                aria-label="Sort workflows"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as 'updated' | 'name')}
                className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
              >
                <option value="updated">Last Modified</option>
                <option value="name">Name (A–Z)</option>
              </select>
            </div>
          </div>

          {(availableTags.length > 0 || hasActiveFilters) && (
            <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {availableTags.length > 0 && (
                  <>
                    <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400 mr-1">
                      <Tag className="w-3.5 h-3.5" />
                      <span>Tags:</span>
                    </span>
                    <button
                      type="button"
                      data-testid="tag-filter-all"
                      onClick={() => setTagFilter('all')}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                        tagFilter === 'all'
                          ? 'border-[#2563EB] bg-blue-50 dark:bg-blue-950/60 text-[#2563EB] dark:text-[#60A5FA]'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-slate-300'
                      }`}
                    >
                      All
                    </button>
                    {availableTags.map((tag) => {
                      const active = tagFilter.toLowerCase() === tag.toLowerCase();
                      return (
                        <button
                          key={tag}
                          type="button"
                          data-testid={`tag-filter-${tag}`}
                          onClick={() => setTagFilter(active ? 'all' : tag)}
                          className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                            active
                              ? 'border-[#2563EB] bg-blue-50 dark:bg-blue-950/60 text-[#2563EB] dark:text-[#60A5FA]'
                              : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-slate-300'
                          }`}
                        >
                          {tag}
                        </button>
                      );
                    })}
                  </>
                )}
              </div>

              <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400 ml-auto">
                <span data-testid="workflows-result-count" className="tabular-nums">
                  Showing {filtered.length} of {workflows.length}
                </span>
                {hasActiveFilters && (
                  <button
                    type="button"
                    data-testid="clear-workflow-filters"
                    onClick={clearAllFilters}
                    className="font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline whitespace-nowrap"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Folder & Backup quick bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="New folder name..."
              aria-label="New folder name"
              className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
            />
            <button
              type="button"
              onClick={handleCreateFolder}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>Add Folder</span>
            </button>
          </div>
          <button
            type="button"
            disabled={exportingBackup || workflows.length === 0}
            onClick={() => handleExportBundle()}
            className="md:hidden inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{exportingBackup ? 'Exporting...' : 'Export Backup'}</span>
          </button>
        </div>

        {/* Workflow List */}
        {loading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-20 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#1B2434] animate-pulse" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434] p-12 text-center">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
              {hasActiveFilters ? 'No workflows match your filters' : 'No workflows yet'}
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              {hasActiveFilters
                ? 'Try adjusting your search query, status tab, or tag filter.'
                : 'Create a new automation workflow or import an existing Flow Studio JSON file.'}
            </p>
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={clearAllFilters}
                className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-[#2563EB] text-sm font-medium"
              >
                <X className="w-4 h-4" />
                <span>Reset Filters</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setCreateModalOpen(true)}
                className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#2563EB] text-white text-sm font-medium"
              >
                <Plus className="w-4 h-4" />
                <span>Create First Workflow</span>
              </button>
            )}
          </div>
        ) : (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-3 pl-4 pr-2 w-10">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      data-testid="select-all-workflows"
                      checked={allVisibleSelected}
                      onChange={() => setSelectedIds((prev) => toggleSelectAllVisible(prev, visibleIds))}
                      aria-label="Select all visible workflows"
                      className="h-4 w-4 rounded border-slate-300 dark:border-slate-600 text-[#2563EB] focus:ring-[#2563EB] cursor-pointer accent-[#2563EB]"
                    />
                  </th>
                  <th className="py-3 px-4">Workflow</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Last Execution</th>
                  <th className="py-3 px-4">Modified</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {filtered.map((wf) => {
                  const isSelected = selectedIds.includes(wf.id);
                  return (
                  <tr
                    key={wf.id}
                    data-testid={`workflow-row-${wf.id}`}
                    className={`transition-colors ${
                      isSelected
                        ? 'bg-blue-50/70 dark:bg-blue-950/30'
                        : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <td className="py-3.5 pl-4 pr-2 w-10">
                      <input
                        type="checkbox"
                        data-testid={`select-workflow-${wf.id}`}
                        checked={isSelected}
                        onChange={() => setSelectedIds((prev) => toggleWorkflowSelection(prev, wf.id))}
                        aria-label={`Select ${wf.name}`}
                        className="h-4 w-4 rounded border-slate-300 dark:border-slate-600 text-[#2563EB] focus:ring-[#2563EB] cursor-pointer accent-[#2563EB]"
                      />
                    </td>
                    <td className="py-3.5 px-4 min-w-[180px]">
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => handleToggleFavorite(wf)}
                          aria-label={wf.is_favorite ? `Remove ${wf.name} from favorites` : `Favorite ${wf.name}`}
                          className="text-slate-400 hover:text-amber-500"
                        >
                          <Star
                            className={`w-4 h-4 ${wf.is_favorite ? 'fill-amber-400 text-amber-500' : ''}`}
                          />
                        </button>
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => navigate(`/workflows/${wf.id}/editor`)}
                            className="text-left group block"
                          >
                            <p className="font-medium text-slate-900 dark:text-slate-100 group-hover:text-[#2563EB]">
                              {wf.name}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                              v{wf.draft_version_number || 1} draft
                              {wf.published_version_number ? ` · v${wf.published_version_number} published` : ''}
                            </p>
                          </button>
                          {(wf.tags && wf.tags.length > 0) && (
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1">
                              {wf.tags.map((tag) => (
                                <button
                                  key={tag}
                                  type="button"
                                  onClick={() => setTagFilter(tag)}
                                  className="text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-[#2563EB] dark:hover:text-[#60A5FA] whitespace-nowrap"
                                >
                                  #{tag}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <span
                        className={`text-xs font-medium capitalize ${
                          wf.status === 'active'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : wf.status === 'archived'
                              ? 'text-slate-400'
                              : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {wf.status}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600 dark:text-slate-400 tabular-nums whitespace-nowrap">
                      {wf.last_execution ? (
                        <button
                          type="button"
                          onClick={() => navigate(`/executions/${wf.last_execution!.id}`)}
                          className="hover:underline"
                        >
                          {wf.last_execution.status} · {wf.last_execution.duration_ms ?? 0}ms
                        </button>
                      ) : (
                        'Never run'
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                      {new Date(wf.updated_at).toLocaleString()}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => navigate(`/workflows/${wf.id}/editor`)}
                          className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:border-[#2563EB] hover:text-[#2563EB] inline-flex items-center gap-1"
                        >
                          <Play className="w-3 h-3" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          data-testid={`edit-tags-${wf.id}`}
                          onClick={() => openEditTagsModal(wf)}
                          aria-label={`Edit tags for ${wf.name}`}
                          title="Edit tags"
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <Tag className="w-3.5 h-3.5 text-slate-500" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleActive(wf)}
                          aria-label={wf.status === 'active' ? `Deactivate ${wf.name}` : `Activate ${wf.name}`}
                          title={wf.status === 'active' ? 'Deactivate' : 'Activate'}
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <Power className={`w-3.5 h-3.5 ${wf.status === 'active' ? 'text-emerald-600' : 'text-slate-500'}`} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDuplicate(wf)}
                          aria-label={`Duplicate ${wf.name}`}
                          title="Duplicate"
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleExport(wf)}
                          aria-label={`Export ${wf.name}`}
                          title="Export JSON"
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                        {wf.status !== 'archived' && (
                          <button
                            type="button"
                            onClick={() => setConfirmDelete({ id: wf.id, name: wf.name, permanent: false })}
                            aria-label={`Archive ${wf.name}`}
                            title="Archive"
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:text-amber-600"
                          >
                            <Archive className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setConfirmDelete({ id: wf.id, name: wf.name, permanent: true })}
                          aria-label={`Delete ${wf.name}`}
                          title="Delete permanently"
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:text-rose-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Floating Bulk Action Bar */}
      {selectedIds.length > 0 && (
        <div
          role="region"
          aria-label="Bulk workflow actions"
          data-testid="bulk-action-bar"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-40 w-max max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-[#1B2434]/95 backdrop-blur-md shadow-xl px-3.5 sm:px-4 py-2.5 flex flex-wrap items-center justify-center gap-2 sm:gap-3"
        >
          <div className="flex items-center gap-2 pr-2 sm:border-r border-slate-200 dark:border-slate-700">
            <span className="inline-flex items-center justify-center min-w-6 h-6 px-2 rounded-md bg-[#2563EB] text-white text-xs font-semibold tabular-nums">
              {selectedIds.length}
            </span>
            <span className="text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap">
              selected
            </span>
            <button
              type="button"
              data-testid="bulk-clear-btn"
              onClick={() => setSelectedIds([])}
              aria-label="Clear selection"
              title="Clear selection"
              className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              data-testid="bulk-pause-btn"
              disabled={bulkBusy !== null}
              onClick={() => handleBulkAction('pause')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40] hover:border-amber-500 hover:text-amber-600 dark:hover:text-amber-400 text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <PauseCircle className="w-3.5 h-3.5" />
              <span>{bulkBusy === 'pause' ? 'Pausing...' : 'Pause'}</span>
            </button>

            <button
              type="button"
              data-testid="bulk-duplicate-btn"
              disabled={bulkBusy !== null}
              onClick={() => handleBulkAction('duplicate')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40] hover:border-[#2563EB] hover:text-[#2563EB] dark:hover:text-[#60A5FA] text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>{bulkBusy === 'duplicate' ? 'Duplicating...' : 'Duplicate'}</span>
            </button>

            <button
              type="button"
              data-testid="bulk-export-btn"
              disabled={bulkBusy !== null}
              onClick={() => handleExportBundle(selectedIds)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40] hover:border-[#2563EB] hover:text-[#2563EB] dark:hover:text-[#60A5FA] text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{bulkBusy === 'export' ? 'Exporting...' : 'Export JSON'}</span>
            </button>

            <button
              type="button"
              data-testid="bulk-delete-btn"
              disabled={bulkBusy !== null}
              onClick={() => setConfirmBulkDelete(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{bulkBusy === 'delete' ? 'Deleting...' : 'Delete'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Create Modal */}
      {createModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form
            onSubmit={handleCreate}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] p-6 shadow-xl space-y-4"
          >
            <h2 className="font-display text-lg font-semibold">Create New Workflow</h2>
            <div>
              <label htmlFor="wf-name" className="block text-sm font-medium mb-1">
                Workflow Name
              </label>
              <input
                id="wf-name"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g., VIP Order Notification"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
              />
            </div>
            <div>
              <label htmlFor="wf-desc" className="block text-sm font-medium mb-1">
                Description
              </label>
              <textarea
                id="wf-desc"
                rows={2}
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="What does this automation do?"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
              />
            </div>
            {folders.length > 0 && (
              <div>
                <label htmlFor="wf-folder" className="block text-sm font-medium mb-1">
                  Folder (Optional)
                </label>
                <select
                  id="wf-folder"
                  value={newFolderId}
                  onChange={(e) => setNewFolderId(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
                >
                  <option value="">No Folder</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>{f.name}</option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label htmlFor="wf-tags" className="block text-sm font-medium mb-1">
                Tags (comma-separated)
              </label>
              <input
                id="wf-tags"
                value={newTagsInput}
                onChange={(e) => setNewTagsInput(e.target.value)}
                placeholder="e.g., Marketing, Data Sync"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
              />
              <div className="flex flex-wrap gap-1.5 mt-2">
                {SUGGESTED_WORKFLOW_TAGS.slice(0, 6).map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => {
                      const current = normalizeWorkflowTags(newTagsInput);
                      if (!current.some((t) => t.toLowerCase() === tag.toLowerCase())) {
                        setNewTagsInput([...current, tag].join(', '));
                      }
                    }}
                    className="px-2 py-0.5 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 hover:border-[#2563EB] text-slate-600 dark:text-slate-300"
                  >
                    + {tag}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreateModalOpen(false)}
                className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-sm font-medium rounded-lg bg-[#2563EB] text-white"
              >
                Create & Open Editor
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Workflow Tags Modal */}
      {editingTagsWf && (
        <div role="dialog" aria-modal="true" data-testid="edit-tags-modal" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form
            onSubmit={handleSaveTags}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Edit Workflow Tags</h2>
              <button
                type="button"
                onClick={() => setEditingTagsWf(null)}
                aria-label="Close edit tags modal"
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Assign tags to <span className="font-medium text-slate-800 dark:text-slate-200">{editingTagsWf.name}</span> to organize and filter workflows quickly.
            </p>
            <div>
              <label htmlFor="edit-wf-tags" className="block text-sm font-medium mb-1">
                Tags (comma-separated)
              </label>
              <input
                id="edit-wf-tags"
                data-testid="edit-tags-input"
                value={editingTagsInput}
                onChange={(e) => setEditingTagsInput(e.target.value)}
                placeholder="e.g., Marketing, Notifications"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
              />
              <div className="flex flex-wrap gap-1.5 mt-2">
                {SUGGESTED_WORKFLOW_TAGS.map((tag) => {
                  const active = normalizeWorkflowTags(editingTagsInput).some(
                    (t) => t.toLowerCase() === tag.toLowerCase()
                  );
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => {
                        const current = normalizeWorkflowTags(editingTagsInput);
                        const next = active
                          ? current.filter((t) => t.toLowerCase() !== tag.toLowerCase())
                          : [...current, tag];
                        setEditingTagsInput(next.join(', '));
                      }}
                      className={`px-2 py-0.5 text-[11px] font-medium rounded border transition-colors ${
                        active
                          ? 'border-[#2563EB] bg-blue-50 dark:bg-blue-950/60 text-[#2563EB] dark:text-[#60A5FA]'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-slate-300'
                      }`}
                    >
                      {active ? `✓ ${tag}` : `+ ${tag}`}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingTagsWf(null)}
                className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                data-testid="save-tags-btn"
                disabled={savingTags}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-[#2563EB] hover:bg-blue-700 disabled:opacity-60 text-white"
              >
                {savingTags ? 'Saving...' : 'Save Tags'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Import Modal */}
      <ImportWorkflowModal
        open={importModalOpen}
        folders={folders}
        onClose={() => setImportModalOpen(false)}
        onImported={handleImported}
      />

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={confirmDelete?.permanent ? 'Permanently delete workflow?' : 'Archive workflow?'}
        description={
          confirmDelete?.permanent
            ? `Deleting "${confirmDelete?.name}" will remove the workflow and its execution history permanently.`
            : `Archiving "${confirmDelete?.name}" disables its schedules and moves it to Archived status while preserving execution history.`
        }
        confirmLabel={confirmDelete?.permanent ? 'Delete Permanently' : 'Archive'}
        destructive={Boolean(confirmDelete?.permanent)}
        onConfirm={handleDeleteConfirmed}
        onCancel={() => setConfirmDelete(null)}
      />

      <ConfirmDialog
        open={confirmBulkDelete}
        title={`Delete ${selectedIds.length} selected workflow${selectedIds.length === 1 ? '' : 's'}?`}
        description={`This will permanently delete ${selectedIds.length} selected workflow${selectedIds.length === 1 ? '' : 's'} along with their schedules, webhook endpoints, and execution history.`}
        confirmLabel={bulkBusy === 'delete' ? 'Deleting...' : 'Delete Selected'}
        destructive
        onConfirm={() => handleBulkAction('delete')}
        onCancel={() => setConfirmBulkDelete(false)}
      />
    </AppShell>
  );
}
