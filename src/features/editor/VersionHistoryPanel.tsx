import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  GitBranch,
  History,
  RotateCcw,
  X,
} from 'lucide-react';
import type { WorkflowGraph, WorkflowVersionRecord } from '../../core/types';
import { computeVersionDiff, formatVersionMeta } from '../../core/version-history';

interface VersionHistoryPanelProps {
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

export function VersionHistoryPanel({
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

  return (
    <div
      data-testid="version-history-panel"
      className="flex flex-col h-full bg-white dark:bg-[#1B2434] text-slate-900 dark:text-slate-100"
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <History className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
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
        className="p-3 border-b border-slate-200 dark:border-slate-800 space-y-2 shrink-0 bg-slate-50/70 dark:bg-[#222E40]/50"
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
            className="flex-1 min-w-0 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] focus:outline-none focus:border-[#2563EB]"
          />
          <button
            type="submit"
            data-testid="save-snapshot-btn"
            disabled={savingSnapshot}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg bg-[#2563EB] hover:bg-blue-700 disabled:opacity-60 text-white whitespace-nowrap shrink-0"
          >
            <Camera className="w-3.5 h-3.5" />
            <span>{savingSnapshot ? 'Saving...' : 'Save Snapshot'}</span>
          </button>
        </div>
      </form>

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

            return (
              <div
                key={ver.id}
                data-testid={`version-item-${ver.id}`}
                data-version-number={ver.version_number}
                className={`transition-colors ${
                  isExpanded ? 'bg-slate-50/70 dark:bg-[#222E40]/40' : ''
                }`}
              >
                <button
                  type="button"
                  data-testid={`version-toggle-${ver.id}`}
                  onClick={() => {
                    setExpandedVersionId(isExpanded ? null : ver.id);
                    setConfirmingVersionId(null);
                  }}
                  className="w-full text-left px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 flex items-start justify-between gap-2"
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
                            ? 'text-[#2563EB] dark:text-[#60A5FA]'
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

                {isExpanded && diff && (
                  <div
                    data-testid={`version-preview-${ver.id}`}
                    className="px-4 pb-3.5 pt-1 space-y-2.5 text-xs"
                  >
                    {/* Comparison vs current canvas */}
                    <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] p-2.5 space-y-1.5">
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
                                className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg bg-[#2563EB] hover:bg-blue-700 disabled:opacity-60 text-white"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>{isRestoring ? 'Reverting...' : 'Confirm Revert'}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmingVersionId(null)}
                                disabled={isRestoring}
                                className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434]"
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
                            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] hover:border-[#2563EB] hover:text-[#2563EB] dark:hover:text-[#60A5FA] transition-colors"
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
    </div>
  );
}
