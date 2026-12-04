import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Database,
  GitBranch,
  Globe,
  Loader2,
  Mail,
  PauseCircle,
  Play,
  Plug,
  Repeat,
  SlidersHorizontal,
  StickyNote,
  Table,
  Webhook,
  X,
} from 'lucide-react';
import { getNodeDefinition } from '../../core/node-registry';
import type { NodeStepStatus } from '../../core/types';
import { useEditorStore } from '../../stores/useEditorStore';

export interface FlowNodeData extends Record<string, unknown> {
  label: string;
  nodeType: string;
  config: Record<string, unknown>;
  execStatus?: NodeStepStatus;
  hasValidationError?: boolean;
}

function getCategoryAccent(category: string) {
  switch (category) {
    case 'triggers':
      return 'border-accent/40 bg-accent-soft text-accent-ink dark:text-accent-ink';
    case 'control':
      return 'border-amber-500/40 bg-amber-50/70 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300';
    case 'http':
      return 'border-cyan-500/40 bg-cyan-50/70 dark:bg-cyan-950/40 text-cyan-700 dark:text-cyan-300';
    case 'integrations':
      return 'border-violet-500/40 bg-violet-50/70 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300';
    default:
      return 'border-slate-300 dark:border-slate-600 bg-slate-100/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300';
  }
}

function renderNodeIcon(nodeType: string, category: string) {
  if (nodeType === 'manual_trigger') return <Play className="w-4 h-4" />;
  if (nodeType === 'schedule_trigger') return <Clock className="w-4 h-4" />;
  if (nodeType === 'webhook_trigger') return <Webhook className="w-4 h-4" />;
  if (nodeType === 'http_request') return <Globe className="w-4 h-4" />;
  if (nodeType === 'if_else' || nodeType === 'switch') return <GitBranch className="w-4 h-4" />;
  if (nodeType === 'call_workflow') return <GitBranch className="w-4 h-4" />;
  if (nodeType === 'approval_gate') return <Clock className="w-4 h-4" />;
  if (nodeType === 'loop') return <Repeat className="w-4 h-4" />;
  if (nodeType === 'wait_delay') return <PauseCircle className="w-4 h-4" />;
  if (nodeType === 'resend_email' || nodeType === 'gmail_action') return <Mail className="w-4 h-4" />;
  if (nodeType === 'data_store_append') return <Database className="w-4 h-4" />;
  if (nodeType === 'data_store_query') return <Table className="w-4 h-4" />;
  if (category === 'integrations') return <Plug className="w-4 h-4" />;
  return <SlidersHorizontal className="w-4 h-4" />;
}

// ==================== F10 — Canvas Sticky Notes ====================

export const STICKY_NOTE_COLORS = ['amber', 'teal', 'rose', 'violet', 'slate'] as const;
export type StickyNoteColor = (typeof STICKY_NOTE_COLORS)[number];

export interface StickyNoteTheme {
  card: string;
  border: string;
  header: string;
  swatch: string;
  text: string;
}

export function getStickyNoteTheme(color: string): StickyNoteTheme {
  switch (color) {
    case 'teal':
      return {
        card: 'bg-teal-100/95 dark:bg-teal-950/50',
        border: 'border-teal-300 dark:border-teal-700',
        header: 'text-teal-800 dark:text-teal-200',
        swatch: 'bg-teal-300 dark:bg-teal-500',
        text: 'text-teal-950 dark:text-teal-50 placeholder:text-teal-700/60 dark:placeholder:text-teal-200/40',
      };
    case 'rose':
      return {
        card: 'bg-rose-100/95 dark:bg-rose-950/50',
        border: 'border-rose-300 dark:border-rose-700',
        header: 'text-rose-800 dark:text-rose-200',
        swatch: 'bg-rose-300 dark:bg-rose-500',
        text: 'text-rose-950 dark:text-rose-50 placeholder:text-rose-700/60 dark:placeholder:text-rose-200/40',
      };
    case 'violet':
      return {
        card: 'bg-violet-100/95 dark:bg-violet-950/50',
        border: 'border-violet-300 dark:border-violet-700',
        header: 'text-violet-800 dark:text-violet-200',
        swatch: 'bg-violet-300 dark:bg-violet-500',
        text: 'text-violet-950 dark:text-violet-50 placeholder:text-violet-700/60 dark:placeholder:text-violet-200/40',
      };
    case 'slate':
      return {
        card: 'bg-slate-100/95 dark:bg-slate-800/70',
        border: 'border-slate-300 dark:border-slate-600',
        header: 'text-slate-700 dark:text-slate-200',
        swatch: 'bg-slate-300 dark:bg-slate-500',
        text: 'text-slate-800 dark:text-slate-100 placeholder:text-slate-500/70 dark:placeholder:text-slate-300/40',
      };
    case 'amber':
    default:
      return {
        card: 'bg-amber-100/95 dark:bg-amber-950/50',
        border: 'border-amber-300 dark:border-amber-700',
        header: 'text-amber-800 dark:text-amber-200',
        swatch: 'bg-amber-300 dark:bg-amber-500',
        text: 'text-amber-950 dark:text-amber-50 placeholder:text-amber-700/60 dark:placeholder:text-amber-200/40',
      };
  }
}

/** Color swatch options shared with the NodeConfigDrawer note color picker. */
export const STICKY_NOTE_COLOR_OPTIONS: Array<{ value: StickyNoteColor; label: string; swatch: string }> =
  STICKY_NOTE_COLORS.map((c) => ({
    value: c,
    label: c.charAt(0).toUpperCase() + c.slice(1),
    swatch: getStickyNoteTheme(c).swatch,
  }));

export function StickyNoteNode({ id, data, selected }: NodeProps) {
  const nodeData = data as FlowNodeData;
  const config = nodeData.config || {};
  const noteText = typeof config.noteText === 'string' ? config.noteText : '';
  const noteColor = typeof config.noteColor === 'string' ? config.noteColor : 'amber';
  const theme = getStickyNoteTheme(
    (STICKY_NOTE_COLORS as readonly string[]).includes(noteColor) ? noteColor : 'amber'
  );
  const updateNodeConfig = useEditorStore((s) => s.updateNodeConfig);
  const deleteNode = useEditorStore((s) => s.deleteNode);

  return (
    <div
      className={`group relative w-64 rounded-xl border shadow-xs backdrop-blur-md transition-all ${theme.card} ${theme.border} ${
        selected ? 'ring-2 ring-accent/30' : ''
      }`}
      aria-label="Sticky note"
    >
      <Handle
        type="target"
        position={Position.Left}
        id="in"
        className="!w-3 !h-3 !bg-slate-400 dark:!bg-slate-500 !border-2 !border-white dark:!border-surface-1"
      />

      <div className="flex items-center justify-between gap-2 pl-3 pr-1.5 pt-2 pb-1">
        <p className={`text-[11px] font-semibold uppercase tracking-wide flex items-center gap-1.5 ${theme.header}`}>
          <StickyNote className="w-3.5 h-3.5 shrink-0" />
          Note
        </p>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            deleteNode(id);
          }}
          onPointerDown={(e) => e.stopPropagation()}
          aria-label="Delete sticky note"
          title="Delete note"
          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity p-1.5 rounded-md hover:bg-black/5 dark:hover:bg-white/10 text-slate-500 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <textarea
        value={noteText}
        onChange={(e) => updateNodeConfig(id, { ...config, noteText: e.target.value }, nodeData.label)}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        placeholder="Write a note…"
        rows={5}
        aria-label="Sticky note text"
        data-testid={`sticky-note-text-${id}`}
        className={`nodrag nowheel w-full resize-none bg-transparent border-0 focus:outline-none px-3 pb-3 pt-0.5 text-xs leading-relaxed ${theme.text}`}
      />

      <Handle
        type="source"
        position={Position.Right}
        id="out"
        className="!w-3 !h-3 !bg-slate-400 dark:!bg-slate-500 !border-2 !border-white dark:!border-surface-1"
      />
    </div>
  );
}

export function WorkflowCanvasNode(props: NodeProps) {
  const { data, selected } = props;
  const nodeData = data as FlowNodeData;
  // Sticky notes always render as note cards regardless of the wrapper node type
  if (nodeData.nodeType === 'sticky_note') {
    return <StickyNoteNode {...props} />;
  }

  const def = getNodeDefinition(nodeData.nodeType);
  const category = def?.category || 'data';
  const inputPorts = def?.inputPorts || [{ id: 'in', label: 'In' }];
  const outputPorts = def?.outputPorts || [{ id: 'out', label: 'Out' }];

  const execStatus = nodeData.execStatus;
  const isApprovalGate = nodeData.nodeType === 'approval_gate';
  const approverEmail =
    typeof nodeData.config?.approverEmail === 'string' ? nodeData.config.approverEmail.trim() : '';

  return (
    <div
      className={`min-w-[220px] max-w-[260px] rounded-xl border bg-white/95 dark:bg-surface-1/95 backdrop-blur-md shadow-xs transition-all ${
        nodeData.hasValidationError
          ? 'border-rose-500 ring-2 ring-rose-500/20'
          : selected
            ? isApprovalGate
              ? 'border-amber-500 ring-2 ring-amber-400/30'
              : 'border-accent ring-2 ring-accent/25'
            : isApprovalGate
              ? 'border-amber-400/80 dark:border-amber-600/80'
              : 'fs-border hover:border-slate-300 dark:hover:border-slate-600'
      }`}
    >
      {/* Input Handle */}
      {inputPorts.map((port) => (
        <Handle
          key={port.id}
          type="target"
          position={Position.Left}
          id={port.id}
          className="!w-3 !h-3 !bg-slate-400 dark:!bg-slate-500 !border-2 !border-white dark:!border-surface-1"
        />
      ))}

      <div className="p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${getCategoryAccent(
                category
              )}`}
            >
              {renderNodeIcon(nodeData.nodeType, category)}
            </span>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                {nodeData.label || def?.name || nodeData.nodeType}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {def?.name || nodeData.nodeType}
              </p>
            </div>
          </div>

          {/* Execution / Validation Indicator */}
          {execStatus === 'succeeded' && (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          )}
          {execStatus === 'failed' && (
            <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
          )}
          {execStatus === 'running' && (
            <Loader2 className="w-4 h-4 text-accent animate-spin shrink-0" />
          )}
          {!execStatus && nodeData.hasValidationError && (
            <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" />
          )}
        </div>

        {/* F03 — Approval Gate state strip */}
        {isApprovalGate && (
          <div className="mt-2 pt-1.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1 font-medium text-amber-700 dark:text-amber-300 shrink-0">
              <Clock className="w-3 h-3" />
              Approval
            </span>
            {execStatus === 'waiting' ? (
              <span className="px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-semibold">
                Pending
              </span>
            ) : (
              <span className="text-slate-500 dark:text-slate-400 truncate">
                {approverEmail || 'No approver set'}
              </span>
            )}
          </div>
        )}

        {execStatus && (
          <div className="mt-2 pt-1.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px]">
            <span className="text-slate-500 dark:text-slate-400">Step status</span>
            <span
              className={`font-medium capitalize ${
                execStatus === 'succeeded'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : execStatus === 'failed'
                    ? 'text-rose-600 dark:text-rose-400'
                    : execStatus === 'skipped'
                      ? 'text-slate-400'
                      : 'text-amber-600 dark:text-amber-400'
              }`}
            >
              {execStatus}
            </span>
          </div>
        )}
      </div>

      {/* Output Handles */}
      {outputPorts.length === 1 && (
        <Handle
          type="source"
          position={Position.Right}
          id={outputPorts[0].id}
          className="!w-3 !h-3 !bg-accent !border-2 !border-white dark:!border-surface-1"
        />
      )}

      {outputPorts.length > 1 && (
        <div className="border-t border-slate-100 dark:border-slate-800 px-3 py-2 flex flex-col gap-1.5">
          {outputPorts.map((port) => {
            return (
              <div key={port.id} className="relative flex items-center justify-end text-[11px] font-medium text-slate-600 dark:text-slate-300 h-5">
                <span className="pr-2">{port.label}</span>
                <Handle
                  type="source"
                  position={Position.Right}
                  id={port.id}
                  style={{ top: '50%', right: '-18px' }}
                  className={`!w-3 !h-3 !border-2 !border-white dark:!border-surface-1 ${
                    port.id === 'true'
                      ? '!bg-emerald-500'
                      : port.id === 'false'
                        ? '!bg-rose-500'
                        : '!bg-[#6757D9]'
                  }`}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export const CUSTOM_NODE_TYPES = {
  trigger: WorkflowCanvasNode,
  action: WorkflowCanvasNode,
  condition: WorkflowCanvasNode,
  sticky_note: StickyNoteNode,
};
