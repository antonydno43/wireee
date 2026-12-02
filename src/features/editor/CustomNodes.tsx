import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  GitBranch,
  Globe,
  Loader2,
  Mail,
  PauseCircle,
  Play,
  Plug,
  Repeat,
  SlidersHorizontal,
  Webhook,
} from 'lucide-react';
import { getNodeDefinition } from '../../core/node-registry';
import type { NodeStepStatus } from '../../core/types';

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
      return 'border-blue-500/40 bg-blue-50/70 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300';
    case 'control':
      return 'border-violet-500/40 bg-violet-50/70 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300';
    case 'http':
      return 'border-teal-500/40 bg-teal-50/70 dark:bg-teal-950/40 text-teal-700 dark:text-teal-300';
    case 'integrations':
      return 'border-indigo-500/40 bg-indigo-50/70 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300';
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
  if (nodeType === 'loop') return <Repeat className="w-4 h-4" />;
  if (nodeType === 'wait_delay') return <PauseCircle className="w-4 h-4" />;
  if (nodeType === 'resend_email' || nodeType === 'gmail_action') return <Mail className="w-4 h-4" />;
  if (category === 'integrations') return <Plug className="w-4 h-4" />;
  return <SlidersHorizontal className="w-4 h-4" />;
}

export function WorkflowCanvasNode({ data, selected }: NodeProps) {
  const nodeData = data as FlowNodeData;
  const def = getNodeDefinition(nodeData.nodeType);
  const category = def?.category || 'data';
  const inputPorts = def?.inputPorts || [{ id: 'in', label: 'In' }];
  const outputPorts = def?.outputPorts || [{ id: 'out', label: 'Out' }];

  const execStatus = nodeData.execStatus;

  return (
    <div
      className={`min-w-[220px] max-w-[260px] rounded-xl border bg-white/95 dark:bg-[#1B2434]/95 backdrop-blur-md shadow-xs transition-all ${
        nodeData.hasValidationError
          ? 'border-rose-500 ring-2 ring-rose-500/20'
          : selected
            ? 'border-[#2563EB] ring-2 ring-[#2563EB]/25'
            : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
      }`}
    >
      {/* Input Handle */}
      {inputPorts.map((port) => (
        <Handle
          key={port.id}
          type="target"
          position={Position.Left}
          id={port.id}
          className="!w-3 !h-3 !bg-slate-400 dark:!bg-slate-500 !border-2 !border-white dark:!border-[#1B2434]"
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
            <Loader2 className="w-4 h-4 text-[#2563EB] animate-spin shrink-0" />
          )}
          {!execStatus && nodeData.hasValidationError && (
            <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" />
          )}
        </div>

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
          className="!w-3 !h-3 !bg-[#2563EB] !border-2 !border-white dark:!border-[#1B2434]"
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
                  className={`!w-3 !h-3 !border-2 !border-white dark:!border-[#1B2434] ${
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
};
