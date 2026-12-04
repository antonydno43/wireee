import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Database,
  Play,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  extractFieldsForPicker,
  resolveTemplateString,
} from '../../core/expression-engine';
import { getNodeDefinition } from '../../core/node-registry';
import type {
  ConnectionRecord,
  ExecutionRecord,
  ValidationIssue,
  WorkflowEdge,
  WorkflowNode,
} from '../../core/types';
import { apiFetch } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';
import { useEditorStore } from '../../stores/useEditorStore';
import { STICKY_NOTE_COLOR_OPTIONS } from './CustomNodes';

/** Node types that render a bespoke config form above instead of the generic schema fields. */
const CUSTOM_FORM_NODE_TYPES = new Set([
  'sticky_note',
  'approval_gate',
  'call_workflow',
  'data_store_append',
  'data_store_query',
]);

interface WebhookDeliveryItem {
  id: string;
  execution_id: string | null;
  method: string;
  status_code: number | null;
  received_at: string;
}

// ==================== Custom config sections (F03 / F04 / F06 / F10) ====================

interface CustomSectionProps {
  idPrefix: string;
  config: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
}

const FIELD_LABEL_CLASS = 'text-xs font-medium text-slate-700 dark:text-slate-200';
const FIELD_HELP_CLASS = 'text-[11px] text-slate-500 dark:text-slate-400';

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function jsonStringForTextarea(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object' && !Array.isArray(value)) {
    return JSON.stringify(value, null, 2);
  }
  return '';
}

/** F10 — sticky note: color swatches + note text */
function StickyNoteConfigSection({ idPrefix, config, onChange }: CustomSectionProps) {
  const noteText = typeof config.noteText === 'string' ? config.noteText : '';
  const noteColor = typeof config.noteColor === 'string' ? config.noteColor : 'amber';

  return (
    <>
      <div className="space-y-1.5">
        <label htmlFor={`${idPrefix}-noteText`} className={FIELD_LABEL_CLASS}>
          Note Text
        </label>
        <textarea
          id={`${idPrefix}-noteText`}
          data-testid="sticky-note-config-text"
          rows={6}
          value={noteText}
          onChange={(e) => onChange('noteText', e.target.value)}
          placeholder="Document this section of the flow…"
          className="w-full px-3 py-2 text-xs rounded-lg fs-inset"
        />
        <p className={FIELD_HELP_CLASS}>
          Notes never execute — the engine passes data through unchanged.
        </p>
      </div>

      <div className="space-y-1.5">
        <span id={`${idPrefix}-noteColor-label`} className={FIELD_LABEL_CLASS}>
          Note Color
        </span>
        <div
          role="group"
          aria-labelledby={`${idPrefix}-noteColor-label`}
          aria-label="Note color"
          className="flex flex-wrap items-center gap-1.5"
        >
          {STICKY_NOTE_COLOR_OPTIONS.map((c) => (
            <button
              key={c.value}
              type="button"
              onClick={() => onChange('noteColor', c.value)}
              aria-pressed={noteColor === c.value}
              title={c.label}
              className={`h-9 w-9 rounded-lg border-2 transition-transform ${c.swatch} ${
                noteColor === c.value
                  ? 'border-slate-900 dark:border-white ring-2 ring-accent/40 scale-105'
                  : 'border-transparent hover:scale-105'
              }`}
            >
              <span className="sr-only">{c.label}</span>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

/** F03 — approval gate: approver email + note */
function ApprovalGateConfigSection({ idPrefix, config, onChange }: CustomSectionProps) {
  const approverEmail = typeof config.approverEmail === 'string' ? config.approverEmail : '';
  const note = typeof config.note === 'string' ? config.note : '';
  const emailInvalid = approverEmail.trim().length > 0 && !isValidEmail(approverEmail.trim());

  return (
    <>
      <div className="space-y-1.5">
        <label htmlFor={`${idPrefix}-approverEmail`} className={FIELD_LABEL_CLASS}>
          Approver Email <span className="text-rose-500">*</span>
        </label>
        <input
          id={`${idPrefix}-approverEmail`}
          type="email"
          data-testid="approval-gate-email-input"
          value={approverEmail}
          onChange={(e) => onChange('approverEmail', e.target.value)}
          placeholder="approver@example.com"
          className={`w-full px-3 py-2 text-xs rounded-lg fs-inset ${emailInvalid ? 'border-rose-400 dark:border-rose-600' : ''}`}
        />
        {emailInvalid && (
          <p className="text-[11px] text-rose-600 dark:text-rose-400 flex items-center gap-1">
            <AlertCircle className="w-3 h-3 shrink-0" />
            Enter a valid email address.
          </p>
        )}
        <p className={FIELD_HELP_CLASS}>
          Receives the approval email with approve/reject links. Supports <code>{'{{trigger.*}}'}</code> expressions.
        </p>
      </div>

      <div className="space-y-1.5">
        <label htmlFor={`${idPrefix}-note`} className={FIELD_LABEL_CLASS}>
          Note for Approver
        </label>
        <textarea
          id={`${idPrefix}-note`}
          rows={4}
          value={note}
          onChange={(e) => onChange('note', e.target.value)}
          placeholder="Please review the order before continuing."
          className="w-full px-3 py-2 text-xs rounded-lg fs-inset"
        />
        <p className={FIELD_HELP_CLASS}>Included in the approval request email.</p>
      </div>
    </>
  );
}

interface TargetWorkflowItem {
  id: string;
  name: string;
  status: string;
  published_version_id?: string | null;
}

/** F04 — call_workflow: target picker + wait toggle + input mapping */
function CallWorkflowConfigSection({
  idPrefix,
  config,
  onChange,
  currentWorkflowId,
}: CustomSectionProps & { currentWorkflowId: string }) {
  const [workflows, setWorkflows] = useState<TargetWorkflowItem[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [mappingText, setMappingText] = useState(() => jsonStringForTextarea(config.inputMapping));
  const [mappingError, setMappingError] = useState('');

  useEffect(() => {
    let cancelled = false;
    apiFetch<{ workflows: TargetWorkflowItem[] }>('/api/workflows?pageSize=200')
      .then((data) => {
        if (!cancelled) setWorkflows(data.workflows || []);
      })
      .catch(() => {
        if (!cancelled) setLoadError('Failed to load workflows.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const targetWorkflowId =
    typeof config.targetWorkflowId === 'string' ? config.targetWorkflowId : '';
  const options = (workflows || []).filter((w) => w.id !== currentWorkflowId);
  const selectedUnavailable =
    Boolean(targetWorkflowId) &&
    !options.some((w) => w.id === targetWorkflowId && w.published_version_id);

  const applyMapping = (txt: string) => {
    setMappingText(txt);
    if (txt.trim() === '') {
      setMappingError('');
      onChange('inputMapping', {});
      return;
    }
    try {
      const parsed = JSON.parse(txt) as unknown;
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setMappingError('Input mapping must be a JSON object.');
        return;
      }
      setMappingError('');
      onChange('inputMapping', parsed);
    } catch {
      setMappingError('Invalid JSON — the last valid mapping is kept.');
    }
  };

  return (
    <>
      <div className="space-y-1.5">
        <label htmlFor={`${idPrefix}-targetWorkflowId`} className={FIELD_LABEL_CLASS}>
          Target Workflow <span className="text-rose-500">*</span>
        </label>
        <select
          id={`${idPrefix}-targetWorkflowId`}
          data-testid="call-workflow-target-select"
          value={targetWorkflowId}
          onChange={(e) => onChange('targetWorkflowId', e.target.value)}
          className="w-full px-3 py-2 text-xs rounded-lg fs-inset"
        >
          <option value="">— Select a published workflow —</option>
          {options.map((w) => (
            <option key={w.id} value={w.id} disabled={!w.published_version_id}>
              {w.name}
              {w.published_version_id ? '' : ' (not published)'}
            </option>
          ))}
        </select>
        {selectedUnavailable && (
          <p className="text-[11px] text-amber-600 dark:text-amber-400">
            The selected target is not available (unpublished or this workflow) — pick another one.
          </p>
        )}
        {loadError && <p className="text-[11px] text-rose-600 dark:text-rose-400">{loadError}</p>}
        {!loadError && workflows === null && (
          <p className={FIELD_HELP_CLASS}>Loading workflows…</p>
        )}
        <p className={FIELD_HELP_CLASS}>
          The target&apos;s published version runs inline as a child execution (cycle-safe, max depth 5).
        </p>
      </div>

      <div className="space-y-1.5">
        <span className={FIELD_LABEL_CLASS}>Wait for Completion</span>
        <label className="flex items-center gap-2 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={config.waitForCompletion !== false}
            onChange={(e) => onChange('waitForCompletion', e.target.checked)}
          />
          <span>Wait for the sub-workflow to finish before continuing</span>
        </label>
        <p className={FIELD_HELP_CLASS}>
          When off, the child execution is started and this flow continues immediately.
        </p>
      </div>

      <div className="space-y-1.5">
        <label htmlFor={`${idPrefix}-inputMapping`} className={FIELD_LABEL_CLASS}>
          Input Mapping (JSON Object)
        </label>
        <textarea
          id={`${idPrefix}-inputMapping`}
          rows={5}
          value={mappingText}
          onChange={(e) => applyMapping(e.target.value)}
          placeholder={'{\n  "orderId": "{{trigger.orderId}}"\n}'}
          className="w-full px-3 py-2 text-xs font-mono rounded-lg fs-inset"
        />
        {mappingError && (
          <p className="text-[11px] text-rose-600 dark:text-rose-400 flex items-center gap-1">
            <AlertCircle className="w-3 h-3 shrink-0" />
            {mappingError}
          </p>
        )}
        <p className={FIELD_HELP_CLASS}>
          {'Mapped into the sub-workflow trigger payload ({{trigger.*}} inside the child).'}
        </p>
      </div>
    </>
  );
}

interface DataStoreTableItem {
  id: string;
  name: string;
}

function useDataStoreTables(enabled: boolean): DataStoreTableItem[] | null {
  const [tables, setTables] = useState<DataStoreTableItem[] | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    apiFetch<{ tables: DataStoreTableItem[] }>('/api/data-store/tables')
      .then((data) => {
        if (!cancelled) setTables(data.tables || []);
      })
      .catch(() => {
        if (!cancelled) setTables([]);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return tables;
}

function TableNameInput({
  idPrefix,
  tables,
  value,
  onChange,
}: {
  idPrefix: string;
  tables: DataStoreTableItem[] | null;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <>
      <input
        id={`${idPrefix}-tableName`}
        type="text"
        list={`${idPrefix}-tableName-options`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="orders"
        className="w-full px-3 py-2 text-xs rounded-lg fs-inset"
      />
      <datalist id={`${idPrefix}-tableName-options`}>{
        (tables || []).map((t) => (
          <option key={t.id} value={t.name} />
        ))
      }</datalist>
    </>
  );
}

/** F06 — data_store_append: table + row fields */
function DataStoreAppendConfigSection({ idPrefix, config, onChange }: CustomSectionProps) {
  const tables = useDataStoreTables(true);
  const tableName = typeof config.tableName === 'string' ? config.tableName : '';
  const passthrough = typeof config.fields !== 'object' || config.fields === null || Array.isArray(config.fields);
  const [fieldsText, setFieldsText] = useState(() =>
    passthrough ? '' : jsonStringForTextarea(config.fields)
  );
  const [fieldsError, setFieldsError] = useState('');

  const applyFields = (txt: string) => {
    setFieldsText(txt);
    if (txt.trim() === '') {
      setFieldsError('');
      onChange('fields', 'passthrough');
      return;
    }
    try {
      const parsed = JSON.parse(txt) as unknown;
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setFieldsError('Row fields must be a JSON object.');
        return;
      }
      setFieldsError('');
      onChange('fields', parsed);
    } catch {
      setFieldsError('Invalid JSON — leave empty for passthrough or enter a JSON object.');
    }
  };

  return (
    <>
      <div className="space-y-1.5">
        <label htmlFor={`${idPrefix}-tableName`} className={FIELD_LABEL_CLASS}>
          Table Name <span className="text-rose-500">*</span>
        </label>
        <TableNameInput idPrefix={idPrefix} tables={tables} value={tableName} onChange={(v) => onChange('tableName', v)} />
        <p className={FIELD_HELP_CLASS}>
          Created automatically on first use; unique per workspace. Existing tables appear as suggestions.
        </p>
      </div>

      <div className="space-y-1.5">
        <label htmlFor={`${idPrefix}-fields`} className={FIELD_LABEL_CLASS}>
          Row Fields (JSON Object)
        </label>
        <textarea
          id={`${idPrefix}-fields`}
          rows={5}
          value={fieldsText}
          onChange={(e) => applyFields(e.target.value)}
          placeholder={'{\n  "orderId": "{{trigger.orderId}}",\n  "amount": "{{trigger.amount}}"\n}'}
          className="w-full px-3 py-2 text-xs font-mono rounded-lg fs-inset"
        />
        {fieldsError && (
          <p className="text-[11px] text-rose-600 dark:text-rose-400 flex items-center gap-1">
            <AlertCircle className="w-3 h-3 shrink-0" />
            {fieldsError}
          </p>
        )}
        <p className={FIELD_HELP_CLASS}>
          Leave empty for passthrough — the full node input is stored as the row. Cap: 10,000 rows per table.
        </p>
      </div>
    </>
  );
}

/** F06 — data_store_query: table + filter + limit + sort */
function DataStoreQueryConfigSection({ idPrefix, config, onChange }: CustomSectionProps) {
  const tables = useDataStoreTables(true);
  const tableName = typeof config.tableName === 'string' ? config.tableName : '';
  const [filterText, setFilterText] = useState(() => jsonStringForTextarea(config.filter));
  const [filterError, setFilterError] = useState('');
  const limitRaw = config.limit;
  const limitValue = limitRaw === undefined || limitRaw === null || limitRaw === '' ? 50 : String(limitRaw);

  const applyFilter = (txt: string) => {
    setFilterText(txt);
    if (txt.trim() === '') {
      setFilterError('');
      onChange('filter', {});
      return;
    }
    try {
      const parsed = JSON.parse(txt) as unknown;
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setFilterError('Filter must be a JSON object.');
        return;
      }
      setFilterError('');
      onChange('filter', parsed);
    } catch {
      setFilterError('Invalid JSON — leave empty to match all rows.');
    }
  };

  return (
    <>
      <div className="space-y-1.5">
        <label htmlFor={`${idPrefix}-tableName`} className={FIELD_LABEL_CLASS}>
          Table Name <span className="text-rose-500">*</span>
        </label>
        <TableNameInput idPrefix={idPrefix} tables={tables} value={tableName} onChange={(v) => onChange('tableName', v)} />
      </div>

      <div className="space-y-1.5">
        <label htmlFor={`${idPrefix}-filter`} className={FIELD_LABEL_CLASS}>
          Filter (JSON, top-level equality)
        </label>
        <textarea
          id={`${idPrefix}-filter`}
          rows={4}
          value={filterText}
          onChange={(e) => applyFilter(e.target.value)}
          placeholder={'{\n  "status": "paid"\n}'}
          className="w-full px-3 py-2 text-xs font-mono rounded-lg fs-inset"
        />
        {filterError && (
          <p className="text-[11px] text-rose-600 dark:text-rose-400 flex items-center gap-1">
            <AlertCircle className="w-3 h-3 shrink-0" />
            {filterError}
          </p>
        )}
        <p className={FIELD_HELP_CLASS}>
          Matches rows whose data fields equal these values. Leave empty to match all rows.
        </p>
      </div>

      <div className="space-y-1.5">
        <label htmlFor={`${idPrefix}-limit`} className={FIELD_LABEL_CLASS}>
          Limit (max 200)
        </label>
        <input
          id={`${idPrefix}-limit`}
          type="number"
          min={1}
          max={200}
          value={limitValue}
          onChange={(e) => {
            const n = Number(e.target.value);
            onChange('limit', e.target.value === '' || !Number.isFinite(n) ? 50 : Math.max(1, Math.min(200, Math.floor(n))));
          }}
          className="w-full px-3 py-2 text-xs rounded-lg fs-inset"
        />
      </div>

      <div className="space-y-1.5">
        <span className={FIELD_LABEL_CLASS}>Sort Order</span>
        <label className="flex items-center gap-2 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={config.sortDesc !== false}
            onChange={(e) => onChange('sortDesc', e.target.checked)}
          />
          <span>Newest first</span>
        </label>
      </div>
    </>
  );
}

interface NodeConfigDrawerProps {
  workflowId: string;
  workflowStatus: 'draft' | 'active' | 'inactive' | 'archived';
  node: WorkflowNode;
  allNodes: WorkflowNode[];
  edges: WorkflowEdge[];
  connections: ConnectionRecord[];
  webhookPath: string | null;
  webhookEnabled: boolean;
  validationIssues: ValidationIssue[];
  lastExecution: ExecutionRecord | null;
  onUpdate: (nodeId: string, config: Record<string, unknown>, label?: string) => void;
  onDelete: (nodeId: string) => void;
  onDuplicate: (nodeId: string) => void;
  onActivateWorkflow: () => void;
  onWebhookExecution: (execution: ExecutionRecord) => void;
}

export function NodeConfigDrawer({
  workflowId,
  workflowStatus,
  node,
  allNodes,
  edges,
  connections,
  webhookPath,
  webhookEnabled,
  validationIssues,
  lastExecution,
  onUpdate,
  onDelete,
  onDuplicate,
  onActivateWorkflow,
  onWebhookExecution,
}: NodeConfigDrawerProps) {
  const { addToast } = useAppStore();
  const setNodeTestOutput = useEditorStore((s) => s.setNodeTestOutput);
  const nodeTestOutputs = useEditorStore((s) => s.nodeTestOutputs);
  const def = getNodeDefinition(node.data.nodeType);
  const [label, setLabel] = useState(node.data.label);
  const [config, setConfig] = useState<Record<string, unknown>>(node.data.config || {});
  const [activeMapperField, setActiveMapperField] = useState<string | null>(null);
  const [testingNode, setTestingNode] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; output?: unknown; error?: string } | null>(null);
  const [sendingWebhookTest, setSendingWebhookTest] = useState(false);
  const [recentDeliveries, setRecentDeliveries] = useState<WebhookDeliveryItem[]>([]);

  useEffect(() => {
    setLabel(node.data.label);
    setConfig(node.data.config || {});
    setTestResult(null);
    setActiveMapperField(null);
  }, [node.id]);

  useEffect(() => {
    if (node.data.nodeType !== 'webhook_trigger') return;
    let cancelled = false;
    apiFetch<{ recentDeliveries: WebhookDeliveryItem[] }>(`/api/workflows/${workflowId}/webhook`)
      .then((data) => {
        if (!cancelled) setRecentDeliveries(data.recentDeliveries || []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [workflowId, node.id, node.data.nodeType, webhookPath]);

  // Build live or sample upstream scope for expression preview & field picker
  const { availableFields, previewScope } = useMemo(() => {
    const triggerNode = allNodes.find(
      (n) => n.type === 'trigger' || n.data.nodeType.endsWith('_trigger')
    );
    let triggerSample: unknown =
      lastExecution?.trigger_data ??
      triggerNode?.data?.config?.testPayload ??
      getNodeDefinition(triggerNode?.data?.nodeType || '')?.sampleOutput ??
      {};

    if (typeof triggerSample === 'string') {
      try {
        triggerSample = JSON.parse(triggerSample);
      } catch {
        // keep string
      }
    }

    const incomingEdge = edges.find((e) => e.target === node.id);
    const prevNode = incomingEdge ? allNodes.find((n) => n.id === incomingEdge.source) : undefined;

    const nodeOutputsMap: Record<string, unknown> = {};
    for (const n of allNodes) {
      const step = lastExecution?.steps?.find((s) => s.node_id === n.id);
      if (step?.output_data !== undefined && step?.output_data !== null) {
        nodeOutputsMap[n.id] = step.output_data;
      } else if (n.id in nodeTestOutputs && nodeTestOutputs[n.id] !== undefined) {
        nodeOutputsMap[n.id] = nodeTestOutputs[n.id];
      } else {
        nodeOutputsMap[n.id] = getNodeDefinition(n.data.nodeType)?.sampleOutput || {};
      }
    }

    const prevSample = prevNode ? nodeOutputsMap[prevNode.id] : triggerSample;
    const fields = [
      ...extractFieldsForPicker(triggerSample, 'trigger'),
      ...(prevNode ? extractFieldsForPicker(prevSample, 'input') : []),
    ];

    return {
      availableFields: fields,
      previewScope: {
        trigger: triggerSample,
        input: prevSample,
        prev: prevSample,
        nodes: nodeOutputsMap,
        vars: {},
      },
    };
  }, [allNodes, edges, node.id, lastExecution, nodeTestOutputs]);

  if (!def) {
    return (
      <div className="p-4 text-sm text-slate-500">
        Unknown node type: {node.data.nodeType}
      </div>
    );
  }

  const updateField = (key: string, val: unknown) => {
    const next = { ...config, [key]: val };
    setConfig(next);
    onUpdate(node.id, next, label);
  };

  const handleLabelChange = (nextLabel: string) => {
    setLabel(nextLabel);
    onUpdate(node.id, config, nextLabel);
  };

  const handleInsertExpression = (fieldKey: string, exprPath: string) => {
    const token = `{{${exprPath}}}`;
    const curr = config[fieldKey];
    const nextVal = typeof curr === 'string' && curr.length > 0 ? `${curr}${token}` : token;
    updateField(fieldKey, nextVal);
  };

  const handleTestNode = async () => {
    setTestingNode(true);
    setTestResult(null);
    try {
      const res = await apiFetch<{ ok: boolean; result: { output: unknown } }>(
        `/api/workflows/${workflowId}/test-node`,
        {
          method: 'POST',
          body: JSON.stringify({
            node: { ...node, data: { ...node.data, label, config } },
            trigger: previewScope.trigger,
            input: previewScope.input,
            nodeOutputs: previewScope.nodes,
          }),
        }
      );
      setTestResult({ ok: true, output: res.result.output });
      setNodeTestOutput(node.id, res.result.output);
    } catch (err) {
      setTestResult({
        ok: false,
        error: err instanceof Error ? err.message : 'Node test failed',
      });
    } finally {
      setTestingNode(false);
    }
  };

  const handleSendTestWebhookPost = async () => {
    setSendingWebhookTest(true);
    try {
      let parsedPayload: unknown = config.testPayload;
      if (typeof parsedPayload === 'string') {
        try {
          parsedPayload = JSON.parse(parsedPayload);
        } catch {
          parsedPayload = { body: { raw: parsedPayload } };
        }
      }
      const res = await apiFetch<{ execution: ExecutionRecord }>(
        `/api/workflows/${workflowId}/webhook/test-post`,
        {
          method: 'POST',
          body: JSON.stringify({ body: parsedPayload }),
        }
      );
      onWebhookExecution(res.execution);
      setNodeTestOutput(node.id, res.execution.trigger_data);
      addToast({
        type: res.execution.status === 'succeeded' ? 'success' : 'error',
        title:
          res.execution.status === 'succeeded'
            ? 'Test HTTP POST executed'
            : 'Webhook execution failed',
        message:
          res.execution.status === 'succeeded'
            ? `Completed in ${res.execution.duration_ms ?? 0}ms`
            : res.execution.error?.message || '',
      });
      const hookInfo = await apiFetch<{ recentDeliveries: WebhookDeliveryItem[] }>(
        `/api/workflows/${workflowId}/webhook`
      ).catch(() => null);
      if (hookInfo) setRecentDeliveries(hookInfo.recentDeliveries || []);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Test HTTP POST failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setSendingWebhookTest(false);
    }
  };

  const nodeIssues = validationIssues.filter((i) => i.nodeId === node.id);

  return (
    <div className="flex flex-col h-full">
      {/* Node Header */}
      <div className="p-4 border-b fs-border flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{def.name}</p>
          <input
            type="text"
            aria-label="Node display label"
            value={label}
            onChange={(e) => handleLabelChange(e.target.value)}
            className="mt-0.5 w-full text-sm font-semibold bg-transparent border-b border-transparent focus:border-accent focus:outline-none text-slate-900 dark:text-slate-100"
          />
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onDuplicate(node.id)}
            aria-label="Duplicate selected node"
            title="Duplicate node"
            className="p-1.5 rounded-lg border fs-border hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onDelete(node.id)}
            aria-label="Delete selected node"
            title="Delete node"
            className="p-1.5 rounded-lg border fs-border hover:text-rose-600"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Form Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
          {def.description}
        </p>

        {nodeIssues.length > 0 && (
          <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-3 space-y-1">
            {nodeIssues.map((iss, idx) => (
              <p key={idx} className="text-xs text-rose-700 dark:text-rose-300 flex items-start gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{iss.message}</span>
              </p>
            ))}
          </div>
        )}

        {/* Webhook HTTP POST Endpoint Display */}
        {node.data.nodeType === 'webhook_trigger' && (
          <div
            data-testid="webhook-endpoint-card"
            className="rounded-lg border border-accent-soft-border dark:border-accent-soft-border bg-accent-soft dark:bg-accent-soft p-3 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-accent-ink dark:text-accent-ink">
                HTTP POST Webhook URL
              </p>
              <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                {workflowStatus === 'active' && webhookEnabled ? 'Active' : 'Draft'}
              </span>
            </div>

            {webhookPath ? (
              <>
                <div className="flex items-center gap-1.5">
                  <code
                    data-testid="webhook-public-url"
                    className="flex-1 text-[11px] font-mono bg-white dark:bg-surface-0 px-2 py-1.5 rounded border border-accent-soft-border dark:border-accent-soft-border truncate"
                  >
                    {`${window.location.origin}${webhookPath}`}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(`${window.location.origin}${webhookPath}`);
                      addToast({ type: 'success', title: 'Webhook URL copied' });
                    }}
                    className="px-2.5 py-1.5 text-xs font-medium rounded bg-accent text-white shrink-0"
                  >
                    Copy
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSendTestWebhookPost}
                    disabled={sendingWebhookTest}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold rounded-md bg-white dark:bg-surface-0 border border-accent-soft-border dark:border-accent-soft-border text-accent hover:border-accent"
                  >
                    <Play className="w-3 h-3" />
                    <span>{sendingWebhookTest ? 'Sending...' : 'Send Test HTTP POST'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      let bodySample = { event: 'order.paid', orderId: 'ord_9412', amount: 2400 };
                      try {
                        const raw =
                          typeof config.testPayload === 'string'
                            ? JSON.parse(config.testPayload)
                            : config.testPayload;
                        if (raw && typeof raw === 'object' && 'body' in raw) {
                          bodySample = (raw as { body: typeof bodySample }).body;
                        }
                      } catch {
                        // fallback
                      }
                      const curlCmd = `curl -X POST "${window.location.origin}${webhookPath}" -H "Content-Type: application/json" -d '${JSON.stringify(bodySample)}'`;
                      navigator.clipboard?.writeText(curlCmd);
                      addToast({ type: 'success', title: 'cURL command copied' });
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-md border fs-border bg-white dark:bg-surface-0 text-slate-700 dark:text-slate-200 hover:border-accent"
                  >
                    <Copy className="w-3 h-3" />
                    <span>Copy cURL</span>
                  </button>
                </div>

                {(workflowStatus !== 'active' || !webhookEnabled) && (
                  <div className="flex items-center justify-between gap-2 pt-1 text-[11px] text-amber-700 dark:text-amber-300">
                    <span>Activate workflow to accept external HTTP POST calls.</span>
                    <button
                      type="button"
                      onClick={onActivateWorkflow}
                      className="font-semibold underline shrink-0"
                    >
                      Activate
                    </button>
                  </div>
                )}

                {recentDeliveries.length > 0 && (
                  <div className="pt-2 border-t border-accent-soft-border dark:border-accent-soft-border space-y-1">
                    <p className="text-[11px] font-medium text-accent-ink dark:text-accent-ink">
                      Recent Deliveries
                    </p>
                    {recentDeliveries.slice(0, 3).map((d) => (
                      <div
                        key={d.id}
                        className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300 font-mono tabular-nums"
                      >
                        <span>
                          {d.method} · {d.status_code ?? 202}
                        </span>
                        <span className="text-slate-400">
                          {new Date(d.received_at).toLocaleTimeString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <p className="text-[11px] text-slate-600 dark:text-slate-300">
                Save workflow to provision your dedicated HTTP POST URL.
              </p>
            )}
          </div>
        )}

        {/* F10 — Sticky note config (color swatches + note text) */}
        {node.data.nodeType === 'sticky_note' && (
          <StickyNoteConfigSection
            key={node.id}
            idPrefix={`cfg-${node.id}`}
            config={config}
            onChange={updateField}
          />
        )}

        {/* F03 — Approval gate config (approver email + note) */}
        {node.data.nodeType === 'approval_gate' && (
          <ApprovalGateConfigSection
            key={node.id}
            idPrefix={`cfg-${node.id}`}
            config={config}
            onChange={updateField}
          />
        )}

        {/* F04 — Call workflow config (target picker + input mapping) */}
        {node.data.nodeType === 'call_workflow' && (
          <CallWorkflowConfigSection
            key={node.id}
            idPrefix={`cfg-${node.id}`}
            config={config}
            onChange={updateField}
            currentWorkflowId={workflowId}
          />
        )}

        {/* F06 — Data store append config (table + row fields) */}
        {node.data.nodeType === 'data_store_append' && (
          <DataStoreAppendConfigSection
            key={node.id}
            idPrefix={`cfg-${node.id}`}
            config={config}
            onChange={updateField}
          />
        )}

        {/* F06 — Data store query config (table + filter + limit + sort) */}
        {node.data.nodeType === 'data_store_query' && (
          <DataStoreQueryConfigSection
            key={node.id}
            idPrefix={`cfg-${node.id}`}
            config={config}
            onChange={updateField}
          />
        )}

        {/* Dynamic Schema Fields */}
        {!CUSTOM_FORM_NODE_TYPES.has(node.data.nodeType) &&
          def.configFields.map((field) => {
          const val = config[field.key] ?? field.defaultValue ?? '';
          const strVal =
            typeof val === 'object' && val !== null
              ? JSON.stringify(val, null, 2)
              : String(val);
          const hasExprPreview =
            field.supportsExpressions && typeof val === 'string' && val.includes('{{');
          const resolvedPreview = hasExprPreview
            ? resolveTemplateString(val, previewScope)
            : null;

          return (
            <div key={field.key} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={`cfg-${node.id}-${field.key}`}
                  className="text-xs font-medium text-slate-700 dark:text-slate-200"
                >
                  {field.label}
                  {field.required && <span className="text-rose-500 ml-0.5">*</span>}
                </label>

                {field.supportsExpressions && (
                  <button
                    type="button"
                    onClick={() =>
                      setActiveMapperField(activeMapperField === field.key ? null : field.key)
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline"
                  >
                    <Database className="w-3 h-3" />
                    <span>Map field</span>
                  </button>
                )}
              </div>

              {field.type === 'select' && (
                <select
                  id={`cfg-${node.id}-${field.key}`}
                  value={String(val)}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    if (node.data.nodeType === 'schedule_trigger' && field.key === 'preset') {
                      const presetCron: Record<string, string> = {
                        minutely: '* * * * *',
                        every_15m: '*/15 * * * *',
                        hourly: '0 * * * *',
                        daily: '0 9 * * *',
                        weekly: '0 9 * * 1',
                        monthly: '0 9 1 * *',
                      };
                      const nextCron = presetCron[nextVal] || String(config.cronExpression || '0 * * * *');
                      const updated = { ...config, preset: nextVal, cronExpression: nextCron };
                      setConfig(updated);
                      onUpdate(node.id, updated, label);
                    } else {
                      updateField(field.key, nextVal);
                    }
                  }}
                  className="w-full px-3 py-2 text-xs rounded-lg fs-inset"
                >
                  {field.options?.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              )}

              {field.type === 'radio' && (
                <div className="space-y-1.5">
                  {field.options?.map((opt) => (
                    <label key={opt.value} className="flex items-center gap-2 text-xs cursor-pointer">
                      <input
                        type="radio"
                        name={`cfg-${node.id}-${field.key}`}
                        value={opt.value}
                        checked={String(val) === opt.value}
                        onChange={(e) => updateField(field.key, e.target.value)}
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              )}

              {field.type === 'checkbox' && (
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    id={`cfg-${node.id}-${field.key}`}
                    type="checkbox"
                    checked={Boolean(val)}
                    onChange={(e) => updateField(field.key, e.target.checked)}
                  />
                  <span>Enabled</span>
                </label>
              )}

              {field.type === 'credential' && (
                <select
                  id={`cfg-${node.id}-${field.key}`}
                  value={String(val)}
                  onChange={(e) => updateField(field.key, e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg fs-inset"
                >
                  <option value="">— Select connection —</option>
                  {connections
                    .filter(
                      (c) => !field.providerFilter || field.providerFilter.includes(c.provider)
                    )
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.connection_name} ({c.provider} · {c.connection_status})
                      </option>
                    ))}
                </select>
              )}

              {(field.type === 'textarea' || field.type === 'json' || field.type === 'code') && (
                <textarea
                  id={`cfg-${node.id}-${field.key}`}
                  rows={field.type === 'json' ? 5 : 4}
                  value={strVal}
                  onChange={(e) => {
                    const txt = e.target.value;
                    if (field.type === 'json') {
                      try {
                        updateField(field.key, JSON.parse(txt));
                      } catch {
                        updateField(field.key, txt);
                      }
                    } else {
                      updateField(field.key, txt);
                    }
                  }}
                  placeholder={field.placeholder}
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg fs-inset"
                />
              )}

              {['text', 'expression', 'number', 'password', 'date', 'datetime'].includes(
                field.type
              ) && (
                <input
                  id={`cfg-${node.id}-${field.key}`}
                  type={
                    field.type === 'number'
                      ? 'number'
                      : field.type === 'password'
                        ? 'password'
                        : field.type === 'date'
                          ? 'date'
                          : field.type === 'datetime'
                            ? 'datetime-local'
                            : 'text'
                  }
                  value={strVal}
                  onChange={(e) =>
                    updateField(
                      field.key,
                      field.type === 'number' ? Number(e.target.value) : e.target.value
                    )
                  }
                  placeholder={field.placeholder}
                  className={`w-full px-3 py-2 text-xs rounded-lg fs-inset ${
                    field.type === 'expression' ? 'font-mono' : ''
                  }`}
                />
              )}

              {field.helpText && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">{field.helpText}</p>
              )}

              {/* Live Expression Preview */}
              {resolvedPreview && (
                <div className="rounded-md bg-slate-50 dark:bg-surface-0 border fs-border px-2.5 py-1.5 text-[11px]">
                  <span className="text-slate-500">Preview: </span>
                  {resolvedPreview.errors.length > 0 ? (
                    <span className="text-rose-600">{resolvedPreview.errors[0]}</span>
                  ) : (
                    <span className="font-mono text-emerald-700 dark:text-emerald-400">
                      {typeof resolvedPreview.value === 'object'
                        ? JSON.stringify(resolvedPreview.value)
                        : String(resolvedPreview.value ?? 'undefined')}
                    </span>
                  )}
                </div>
              )}

              {/* Interactive Upstream Field Picker */}
              {activeMapperField === field.key && (
                <div className="rounded-lg border border-accent-soft-border dark:border-accent-soft-border bg-accent-soft dark:bg-accent-soft p-2.5 space-y-1.5">
                  <p className="text-[11px] font-semibold text-accent-ink dark:text-accent-ink flex items-center gap-1">
                    <Sparkles className="w-3 h-3" />
                    Click a field to insert reference
                  </p>
                  {availableFields.length === 0 ? (
                    <p className="text-[11px] text-slate-500">
                      Run a test or configure trigger test payload to inspect fields.
                    </p>
                  ) : (
                    <div className="max-h-36 overflow-y-auto space-y-1">
                      {availableFields.map((f) => (
                        <button
                          key={f.path}
                          type="button"
                          onClick={() => handleInsertExpression(field.key, f.path)}
                          className="w-full flex items-center justify-between gap-2 text-left px-2 py-1 rounded hover:bg-white dark:hover:bg-surface-1 text-[11px]"
                        >
                          <code className="font-mono text-accent truncate">
                            {f.path}
                          </code>
                          <span className="text-slate-400 shrink-0 truncate max-w-[90px]">
                            {f.type}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
          })}

        {/* Test Node Button */}
        <div className="pt-2 border-t fs-border space-y-3">
          <button
            type="button"
            onClick={handleTestNode}
            disabled={testingNode}
            className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg border fs-border hover:border-accent hover:text-accent text-xs font-semibold transition-colors"
          >
            <Play className="w-3.5 h-3.5" />
            <span>
              {testingNode
                ? 'Testing...'
                : node.data.nodeType === 'http_request'
                  ? 'Test Request'
                  : 'Test Node'}
            </span>
          </button>

          {testResult && (
            <div
              className={`rounded-lg border p-3 text-xs ${
                testResult.ok
                  ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/30'
                  : 'border-rose-200 dark:border-rose-800 bg-rose-50/50 dark:bg-rose-950/30'
              }`}
            >
              <div className="flex items-center gap-1.5 font-semibold mb-1.5">
                {testResult.ok ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="text-emerald-700 dark:text-emerald-300">Node Output</span>
                  </>
                ) : (
                  <>
                    <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                    <span className="text-rose-700 dark:text-rose-300">Test Failed</span>
                  </>
                )}
              </div>
              <pre className="font-mono text-[11px] overflow-x-auto max-h-48 whitespace-pre-wrap break-all text-slate-800 dark:text-slate-200">
                {testResult.ok
                  ? JSON.stringify(testResult.output, null, 2)
                  : testResult.error}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
