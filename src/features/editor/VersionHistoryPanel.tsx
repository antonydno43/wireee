import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  GitBranch,
  GitCompare,
  History,
  Loader2,
  RotateCcw,
  X,
} from 'lucide-react';
import type { WorkflowGraph, WorkflowVersionRecord } from '../../core/types';
import { computeVersionDiff, formatVersionMeta } from '../../core/version-history';
import { apiFetch } from '../../lib/api';

interface VersionHistoryPanelProps {
  workflowId: string;
  versions: WorkflowVersionRecord[];
  currentDraftVersionId: string | null;
  publishedVersionId: string | null;
  currentGraph: WorkflowGraph;
  savingSnapshot: boolean;
  restoringVersionId: string | null;
  onCreateSnapshot: (label: string) => Promise<void>;
  onRestoreVersion: (versionId: string) => Promise<void>;
  onClose: () => void;
}

/** F12 — response of GET /api/workflows/:id/versions/diff?a=&b= */
interface VersionDiffNodeMeta {
  id: string;
  label: string;
  type: string;
}

interface VersionDiffPayload {
  a: { version_number: number; created_at: string; snapshot_label?: string | null };
  b: { version_number: number; created_at: string; snapshot_label?: string | null };
  nodes: {
    added: VersionDiffNodeMeta[];
    removed: VersionDiffNodeMeta[];
    changed: Array<{ node_id: string; label: string; fields: string[] }>;
  };
  connections: {
    added: Array<{ from: string; to: string }>;
    removed: Array<{ from: string; to: string }>;
  };
  summary: { added: number; removed: number; changed: number };
}

function formatDiffVersionMeta(side: VersionDiffPayload['a']): string {
  const label = (side.snapshot_label || '').trim();
  return `v${side.version_number}${label ? ` · ${label}` : ''} — ${new Date(
    side.created_at
  ).toLocaleString()}`;
}

export function VersionHistoryPanel({
  workflowId,
  versions,
  currentDraftVersionId,
  publishedVersionId,
  currentGraph,
  savingSnapshot,
  restoringVersionId,
  onCreateSnapshot,
  onRestoreVersion,
  onClose,
}: VersionHistoryPanelProps) {
  const [snapshotLabel, setSnapshotLabel] = useState('');
  const [expandedVersionId, setExpandedVersionId] = useState<string | null>(
    () => versions[0]?.id || null
  );
  const [confirmingVersionId, setConfirmingVersionId] = useState<string | null>(null);
  const topVersionIdRef = useRef<string | null>(versions[0]?.id || null);

  // F12 — two-select version diff state
  const [diffAId, setDiffAId] = useState<string | null>(null);
  const [diffBId, setDiffBId] = useState<string | null>(null);
  const [diffData, setDiffData] = useState<VersionDiffPayload | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState('');

  useEffect(() => {
    const nextTopId = versions[0]?.id || null;
    if (nextTopId && nextTopId !== topVersionIdRef.current) {
      setExpandedVersionId(nextTopId);
      setConfirmingVersionId(null);
    }
    topVersionIdRef.current = nextTopId;
  }, [versions]);

  const handleSaveSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingSnapshot) return;
    await onCreateSnapshot(snapshotLabel.trim());
    setSnapshotLabel('');
  };

  const expandedVersion = useMemo(
    () => versions.find((v) => v.id === expandedVersionId) || null,
    [versions, expandedVersionId]
  );

  const expandedDiff = useMemo(() => {
    if (!expandedVersion) return null;
    return computeVersionDiff(currentGraph, expandedVersion.graph_definition);
  }, [currentGraph, expandedVersion]);

  const versionById = useMemo(() => {
    const map = new Map<string, WorkflowVersionRecord>();
    for (const v of versions) map.set(v.id, v);
    return map;
  }, [versions]);

  const diffAText = diffAId ? versionById.get(diffAId) : null;
  const diffBText = diffBId ? versionById.get(diffBId) : null;

  const handleDiffSelect = (versionId: string) => {
    setDiffError('');
    if (diffAId === versionId) {
      setDiffAId(null);
      return;
    }
    if (diffBId === versionId) {
      setDiffBId(null);
      return;
    }
    if (!diffAId) {
      setDiffAId(versionId);
      return;
    }
    if (!diffBId) {
      setDiffBId(versionId);
      return;
    }
    // Both sides already selected — restart the comparison with a new A
    setDiffAId(versionId);
    setDiffBId(null);
  };

  const handleCompareVersions = async () => {
    if (!diffAId || !diffBId) return;
    setDiffLoading(true);
    setDiffError('');
    try {
      const res = await apiFetch<VersionDiffPayload>(
        `/api/workflows/${workflowId}/versions/diff?a=${encodeURIComponent(
          diffAId
        )}&b=${encodeURIComponent(diffBId)}`
      );
      setDiffData(res);
    } catch (err) {
      setDiffError(err instanceof Error ? err.message : 'Failed to load version diff.');
    } finally {
      setDiffLoading(false);
    }
  };

  const closeDiffModal = () => {
    setDiffData(null);
    setDiffError('');
    setDiffAId(null);
    setDiffBId(null);
  };

  const diffIsEmpty =
    diffData !== null &&
    diffData.nodes.added.length === 0 &&
    diffData.nodes.removed.length === 0 &&
    diffData.nodes.changed.length === 0 &&
    diffData.connections.added.length === 0 &&
    diffData.connections.removed.length === 0;

  return (
    <div
      data-testid="version-history-panel"
      className="flex flex-col h-full bg-white dark:bg-surface-1 text-slate-900 dark:text-slate-100"
    >
      {/* Header */}
      <div className="px-4 py-3 border-b fs-border flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <History className="w-4 h-4 text-accent shrink-0" />
          <div className="min-w-0">
            <h2 className="font-display text-sm font-semibold truncate">Version History</h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              {versions.length} {versions.length === 1 ? 'snapshot' : 'snapshots'} saved
            </p>
          </div>
        </div>
        <button
          type="button"
          data-testid="close-version-history-btn"
          onClick={onClose}
          aria-label="Close version history panel"
          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Create Snapshot Form */}
      <form
        onSubmit={handleSaveSnapshot}
        className="p-3 border-b fs-border space-y-2 shrink-0 bg-slate-50/70 dark:bg-surface-2/50"
      >
        <label
          htmlFor="snapshot-label-input"
          className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300"
        >
          Create Workflow Snapshot
        </label>
        <div className="flex items-center gap-1.5">
          <input
            id="snapshot-label-input"
            data-testid="snapshot-label-input"
            type="text"
            value={snapshotLabel}
            onChange={(e) => setSnapshotLabel(e.target.value)}
            placeholder="Label (e.g., Baseline v1)"
            maxLength={100}
            className="flex-1 min-w-0 px-2.5 py-1.5 text-xs rounded-lg fs-raised focus:outline-none focus:border-accent"
          />
          <button
            type="submit"
            data-testid="save-snapshot-btn"
            disabled={savingSnapshot}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg bg-accent hover:bg-accent-deep disabled:opacity-60 text-white whitespace-nowrap shrink-0"
          >
            <Camera className="w-3.5 h-3.5" />
            <span>{savingSnapshot ? 'Saving...' : 'Save Snapshot'}</span>
          </button>
        </div>
      </form>

      {/* F12 — Version Diff compare bar */}
      {(diffAId || diffBId) && (
        <div
          data-testid="version-diff-bar"
          className="p-3 border-b fs-border space-y-2 shrink-0 bg-accent-soft/40 dark:bg-accent-soft/20"
        >
          <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
            <GitCompare className="w-3.5 h-3.5 text-accent" />
            Compare versions
          </p>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
            <span
              className={`px-1.5 py-0.5 rounded-md border font-semibold ${
                diffAText
                  ? 'border-accent bg-white dark:bg-surface-1 text-accent'
                  : 'fs-border text-slate-400'
              }`}
            >
              A: {diffAText ? `v${diffAText.version_number}` : 'select a version'}
            </span>
            <span className="text-slate-400">→</span>
            <span
              className={`px-1.5 py-0.5 rounded-md border font-semibold ${
                diffBText
                  ? 'border-accent bg-white dark:bg-surface-1 text-accent'
                  : 'fs-border text-slate-400'
              }`}
            >
              B: {diffBText ? `v${diffBText.version_number}` : 'select a version'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="version-diff-compare-btn"
              onClick={handleCompareVersions}
              disabled={!diffAId || !diffBId || diffLoading}
              className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-11 px-3 py-1.5 text-xs font-medium rounded-lg bg-accent hover:bg-accent-deep disabled:opacity-50 text-white"
            >
              {diffLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <GitCompare className="w-3.5 h-3.5" />
              )}
              <span>{diffLoading ? 'Comparing...' : 'Compare'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setDiffAId(null);
                setDiffBId(null);
                setDiffError('');
              }}
              className="px-3 py-1.5 min-h-11 text-xs font-medium rounded-lg fs-raised"
            >
              Clear
            </button>
          </div>
          {diffError && <p className="text-[11px] text-rose-600 dark:text-rose-400">{diffError}</p>}
        </div>
      )}

      {/* Version List */}
      <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
        {versions.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
            No version snapshots recorded yet. Save a snapshot above to create a restore point.
          </div>
        ) : (
          versions.map((ver) => {
            const meta = formatVersionMeta(ver, currentDraftVersionId, publishedVersionId);
            const isExpanded = expandedVersionId === ver.id;
            const diff = isExpanded ? expandedDiff : null;
            const isRestoring = restoringVersionId === ver.id;
            const isConfirming = confirmingVersionId === ver.id;
            const nodeCount = ver.graph_definition?.nodes?.length || 0;
            const edgeCount = ver.graph_definition?.edges?.length || 0;
            const diffSlot = diffAId === ver.id ? 'A' : diffBId === ver.id ? 'B' : null;

            return (
              <div
                key={ver.id}
                data-testid={`version-item-${ver.id}`}
                data-version-number={ver.version_number}
                className={`transition-colors ${
                  isExpanded ? 'bg-slate-50/70 dark:bg-surface-2/40' : ''
                }`}
              >
                <div className="flex items-start gap-1">
                  <button
                    type="button"
                    data-testid={`version-toggle-${ver.id}`}
                    onClick={() => {
                      setExpandedVersionId(isExpanded ? null : ver.id);
                      setConfirmingVersionId(null);
                    }}
                    className="flex-1 min-w-0 text-left px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-display text-xs font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                          v{ver.version_number}
                        </span>
                        {meta.label && (
                          <span className="text-xs font-medium text-slate-700 dark:text-slate-200 truncate max-w-[170px]">
                            · {meta.label}
                          </span>
                        )}
                      </div>

                      <p
                        className={`text-[11px] font-medium ${
                          meta.isPublished
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : meta.isCurrentDraft
                              ? 'text-accent'
                              : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {meta.kindText}
                      </p>

                      <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {new Date(ver.created_at).toLocaleString()} · {nodeCount}{' '}
                        {nodeCount === 1 ? 'node' : 'nodes'} · {edgeCount}{' '}
                        {edgeCount === 1 ? 'edge' : 'edges'}
                      </p>
                    </div>

                    <span className="text-slate-400 mt-0.5 shrink-0">
                      {isExpanded ? (
                        <ChevronDown className="w-4 h-4" />
                      ) : (
                        <ChevronRight className="w-4 h-4" />
                      )}
                    </span>
                  </button>

                  {/* F12 — Diff select toggle */}
                  <button
                    type="button"
                    data-testid={`version-diff-select-${ver.id}`}
                    onClick={() => handleDiffSelect(ver.id)}
                    aria-pressed={diffSlot !== null}
                    title={
                      diffSlot
                        ? `Selected as side ${diffSlot} — click to deselect`
                        : 'Select for version diff (A → B)'
                    }
                    className={`mt-2 mr-2 h-9 min-w-11 px-1.5 inline-flex items-center justify-center gap-1 rounded-lg border text-[10px] font-bold transition-colors shrink-0 ${
                      diffSlot
                        ? 'border-accent bg-accent-soft dark:bg-accent-soft text-accent'
                        : 'fs-border text-slate-500 dark:text-slate-400 hover:border-accent hover:text-accent'
                    }`}
                  >
                    {diffSlot ? (
                      <span>{diffSlot}</span>
                    ) : (
                      <>
                        <GitCompare className="w-3.5 h-3.5" />
                        <span className="hidden xl:inline">Diff</span>
                      </>
                    )}
                  </button>
                </div>

                {isExpanded && diff && (
                  <div
                    data-testid={`version-preview-${ver.id}`}
                    className="px-4 pb-3.5 pt-1 space-y-2.5 text-xs"
                  >
                    {/* Comparison vs current canvas */}
                    <div className="rounded-lg fs-raised p-2.5 space-y-1.5">
                      <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                        <GitBranch className="w-3.5 h-3.5 text-slate-400" />
                        <span>Comparison with current canvas</span>
                      </p>

                      {diff.isIdentical ? (
                        <p className="text-[11px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          <span>Matches current canvas graph</span>
                        </p>
                      ) : (
                        <ul className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                          {diff.addedNodes.map((lbl, idx) => (
                            <li key={`add-${idx}`} className="text-emerald-600 dark:text-emerald-400">
                              + Restores node: {lbl}
                            </li>
                          ))}
                          {diff.removedNodes.map((lbl, idx) => (
                            <li key={`rem-${idx}`} className="text-rose-600 dark:text-rose-400">
                              - Removes current node: {lbl}
                            </li>
                          ))}
                          {diff.modifiedNodes.map((lbl, idx) => (
                            <li key={`mod-${idx}`} className="text-amber-600 dark:text-amber-400">
                              ~ Reverts config on: {lbl}
                            </li>
                          ))}
                          {diff.edgeDelta !== 0 && (
                            <li className="text-slate-500 dark:text-slate-400 tabular-nums">
                              {diff.edgeDelta > 0
                                ? `+${diff.edgeDelta} connection(s) vs current`
                                : `${diff.edgeDelta} connection(s) vs current`}
                            </li>
                          )}
                        </ul>
                      )}

                      {nodeCount > 0 && (
                        <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800">
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                            Snapshot nodes:
                          </p>
                          <p className="text-[11px] text-slate-700 dark:text-slate-200 leading-relaxed">
                            {ver.graph_definition.nodes
                              .map((n) => n.data?.label || n.id)
                              .join(' → ')}
                          </p>
                        </div>
                      )}
                    </div>

                    {/* Revert action */}
                    {(!meta.isCurrentDraft || !diff.isIdentical) && (
                      <div>
                        {isConfirming ? (
                          <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-2.5 space-y-2">
                            <p className="text-[11px] font-medium text-amber-900 dark:text-amber-200">
                              Revert current draft canvas to v{ver.version_number}
                              {meta.label ? ` (${meta.label})` : ''}? Earlier snapshots remain preserved.
                            </p>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                data-testid={`confirm-revert-btn-${ver.id}`}
                                disabled={isRestoring}
                                onClick={async () => {
                                  await onRestoreVersion(ver.id);
                                  setConfirmingVersionId(null);
                                }}
                                className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg bg-accent hover:bg-accent-deep disabled:opacity-60 text-white"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>{isRestoring ? 'Reverting...' : 'Confirm Revert'}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmingVersionId(null)}
                                disabled={isRestoring}
                                className="px-2.5 py-1.5 text-xs font-medium rounded-lg fs-raised"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <button
                            type="button"
                            data-testid={`revert-version-btn-${ver.id}`}
                            disabled={isRestoring}
                            onClick={() => setConfirmingVersionId(ver.id)}
                            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg fs-raised hover:border-accent hover:text-accent transition-colors"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Revert to this snapshot</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* F12 — Version Diff Modal */}
      {(diffData || diffLoading) && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Version diff comparison"
          data-testid="version-diff-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
        >
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-xl fs-raised p-5 sm:p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
                  Version Diff
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Side-by-side comparison of the two selected snapshots.
                </p>
              </div>
              <button
                type="button"
                onClick={closeDiffModal}
                aria-label="Close version diff"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {diffLoading && (
              <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin" />
                Comparing versions...
              </div>
            )}

            {diffData && (
              <>
                {/* Side-by-side headers */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div className="rounded-lg border fs-border bg-slate-50/70 dark:bg-surface-2/50 p-2.5">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      A (older side)
                    </p>
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 mt-0.5 tabular-nums">
                      {formatDiffVersionMeta(diffData.a)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-accent/40 bg-accent-soft/50 dark:bg-accent-soft/30 p-2.5">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-accent">
                      B (newer side)
                    </p>
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 mt-0.5 tabular-nums">
                      {formatDiffVersionMeta(diffData.b)}
                    </p>
                  </div>
                </div>

                {/* Summary chips */}
                <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                  <span className="px-2 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/70 tabular-nums">
                    +{diffData.summary.added} added
                  </span>
                  <span className="px-2 py-1 rounded-md bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/70 tabular-nums">
                    −{diffData.summary.removed} removed
                  </span>
                  <span className="px-2 py-1 rounded-md bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70 tabular-nums">
                    ~{diffData.summary.changed} changed
                  </span>
                </div>

                {diffIsEmpty ? (
                  <div className="rounded-lg border fs-border p-4 text-center text-xs text-slate-500 dark:text-slate-400">
                    <CheckCircle2 className="w-5 h-5 text-emerald-500 mx-auto mb-1.5" />
                    These versions are identical — no node or connection changes.
                  </div>
                ) : (
                  <div className="space-y-3 text-xs">
                    {/* Added nodes */}
                    {diffData.nodes.added.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                          Added nodes
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {diffData.nodes.added.map((n) => (
                            <span
                              key={n.id}
                              data-testid={`diff-added-${n.id}`}
                              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/70"
                            >
                              <span className="font-semibold">{n.label || n.id}</span>
                              <span className="text-[10px] text-emerald-600/80 dark:text-emerald-400/80 font-mono">
                                {n.type}
                              </span>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Removed nodes */}
                    {diffData.nodes.removed.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                          Removed nodes
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {diffData.nodes.removed.map((n) => (
                            <span
                              key={n.id}
                              data-testid={`diff-removed-${n.id}`}
                              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/70"
                            >
                              <span className="font-semibold line-through decoration-rose-400/70">
                                {n.label || n.id}
                              </span>
                              <span className="text-[10px] text-rose-600/80 dark:text-rose-400/80 font-mono">
                                {n.type}
                              </span>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Changed nodes */}
                    {diffData.nodes.changed.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                          Changed nodes
                        </p>
                        <div className="space-y-1.5">
                          {diffData.nodes.changed.map((c) => (
                            <div
                              key={c.node_id}
                              data-testid={`diff-changed-${c.node_id}`}
                              className="rounded-md border border-amber-200 dark:border-amber-800/70 bg-amber-50/60 dark:bg-amber-950/30 px-2.5 py-1.5 space-y-1"
                            >
                              <p className="font-semibold text-amber-800 dark:text-amber-200">
                                {c.label || c.node_id}
                              </p>
                              <div className="flex flex-wrap gap-1">
                                {(c.fields || []).map((f, i) => (
                                  <span
                                    key={`${c.node_id}-f-${i}`}
                                    className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200 text-[10px] font-mono"
                                  >
                                    {f}
                                  </span>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Connections */}
                    {(diffData.connections.added.length > 0 ||
                      diffData.connections.removed.length > 0) && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                          Connections
                        </p>
                        {diffData.connections.added.length > 0 && (
                          <div className="space-y-1">
                            <p className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400 uppercase tracking-wide">
                              Added
                            </p>
                            {diffData.connections.added.map((c, i) => (
                              <p
                                key={`conn-add-${i}`}
                                className="font-mono text-[11px] text-emerald-700 dark:text-emerald-300 bg-emerald-50/60 dark:bg-emerald-950/30 rounded px-2 py-1"
                              >
                                {c.from} → {c.to}
                              </p>
                            ))}
                          </div>
                        )}
                        {diffData.connections.removed.length > 0 && (
                          <div className="space-y-1">
                            <p className="text-[10px] font-medium text-rose-600 dark:text-rose-400 uppercase tracking-wide">
                              Removed
                            </p>
                            {diffData.connections.removed.map((c, i) => (
                              <p
                                key={`conn-rem-${i}`}
                                className="font-mono text-[11px] text-rose-700 dark:text-rose-300 bg-rose-50/60 dark:bg-rose-950/30 rounded px-2 py-1"
                              >
                                {c.from} → {c.to}
                              </p>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={closeDiffModal}
                    className="px-4 py-2 min-h-11 text-sm font-medium rounded-lg bg-accent hover:bg-accent-deep text-white"
                  >
                    Close Diff
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
