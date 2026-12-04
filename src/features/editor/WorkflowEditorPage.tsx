import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addEdge,
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type OnEdgesChange,
  type OnNodesChange,
} from '@xyflow/react';
import {
  AlertCircle,
  ArrowLeft,
  BarChart3,
  Braces,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Copy,
  Download,
  History,
  Maximize2,
  Moon,
  PanelLeft,
  PanelRight,
  Play,
  Power,
  Redo2,
  Save,
  Search,
  Settings,
  Share2,
  ShieldCheck,
  StickyNote,
  Sun,
  Undo2,
  Unlink,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { GUIDED_TOUR_STEPS } from '../../components/tour/tourSteps';
import { NODE_REGISTRY, getNodeDefinition } from '../../core/node-registry';
import type {
  ConnectionRecord,
  ExecutionRecord,
  NodeCategory,
  ValidationResult,
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
  WorkflowVersionRecord,
} from '../../core/types';
import { apiFetch } from '../../lib/api';
import { downloadJsonFile as downloadJsonBlob } from '../../lib/download';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';
import { useEditorStore } from '../../stores/useEditorStore';
import { CUSTOM_NODE_TYPES } from './CustomNodes';
import { NodeConfigDrawer } from './NodeConfigDrawer';
import { VariableInspectorPanel } from './VariableInspectorPanel';
import { VersionHistoryPanel } from './VersionHistoryPanel';
import { WorkflowAnalyticsPanel } from './WorkflowAnalyticsPanel';
import { WorkflowGatesTab } from './WorkflowGatesTab';
import { WorkflowLogsTab } from './WorkflowLogsTab';

const CATEGORY_LABELS: Array<{ id: NodeCategory; label: string }> = [
  { id: 'triggers', label: 'Triggers' },
  { id: 'http', label: 'HTTP & APIs' },
  { id: 'control', label: 'Control Flow' },
  { id: 'data', label: 'Data Transformation' },
  { id: 'integrations', label: 'Integrations' },
];

function EditorInner({ workflowId }: { workflowId: string }) {
  const { navigate } = useRouter();
  const { addToast, tourOpen, tourStepIndex, startTour, theme, toggleTheme } = useAppStore();
  const { screenToFlowPosition, zoomIn, zoomOut, fitView } = useReactFlow();

  const {
    workflowName,
    workflowStatus,
    nodes,
    edges,
    variables,
    selectedNodeId,
    previousSelectedNodeId,
    nodeTestOutputs,
    saveStatus,
    validation,
    lastExecution,
    settings,
    past,
    future,
    initEditor,
    setWorkflowName,
    setWorkflowStatus,
    setNodes,
    setEdges,
    selectNode,
    updateNodeConfig,
    deleteNode,
    duplicateNode,
    copySelectedNode,
    pasteClipboardNode,
    setSaveStatus,
    setValidation,
    setLastExecution,
    setSettings,
    undo,
    redo,
    getGraph,
  } = useEditorStore();

  const [loading, setLoading] = useState(true);
  const [nodeSearch, setNodeSearch] = useState('');
  const [connections, setConnections] = useState<ConnectionRecord[]>([]);
  const [versions, setVersions] = useState<WorkflowVersionRecord[]>([]);
  const [currentDraftVersionId, setCurrentDraftVersionId] = useState<string | null>(null);
  const [publishedVersionId, setPublishedVersionId] = useState<string | null>(null);
  const [webhookPath, setWebhookPath] = useState<string | null>(null);
  const [webhookEnabled, setWebhookEnabled] = useState(false);

  const [showLeftPanel, setShowLeftPanel] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [showRightPanel, setShowRightPanel] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [showVariableInspector, setShowVariableInspector] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : false
  );
  const [showVersionHistory, setShowVersionHistory] = useState(false);
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const [restoringVersionId, setRestoringVersionId] = useState<string | null>(null);
  const [bottomTab, setBottomTab] = useState<
    'execution' | 'logs' | 'analytics' | 'gates' | 'input' | 'output' | 'errors'
  >('execution');
  const [bottomOpen, setBottomOpen] = useState(false);
  const [analyticsRefreshKey, setAnalyticsRefreshKey] = useState(0);

  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [runningTest, setRunningTest] = useState(false);
  const [measuredMap, setMeasuredMap] = useState<Record<string, { width: number; height: number }>>({});

  // F09 — per-workflow concurrency settings (maxConcurrentRuns null = unlimited)
  const [runSettings, setRunSettings] = useState<{
    maxConcurrentRuns: number | null;
    overflowPolicy: 'queue' | 'reject';
  }>({ maxConcurrentRuns: null, overflowPolicy: 'queue' });
  const [maxRunsInput, setMaxRunsInput] = useState('');
  const [overflowPolicyInput, setOverflowPolicyInput] = useState<'queue' | 'reject'>('queue');
  const [savingRunSettings, setSavingRunSettings] = useState(false);

  // F01 — public share link modal state
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareStatsEnabled, setShareStatsEnabled] = useState(false);
  const [shareCreating, setShareCreating] = useState(false);
  const [shareRevoking, setShareRevoking] = useState(false);

  const autosaveTimerRef = useRef<number | null>(null);
  const initialLoadedRef = useRef(false);

  const loadWorkflow = useCallback(async () => {
    setLoading(true);
    try {
      const [wfData, connData] = await Promise.all([
        apiFetch<{
          workflow: {
            id: string;
            name: string;
            status: 'draft' | 'active' | 'inactive' | 'archived';
            current_draft_version_id?: string | null;
            published_version_id?: string | null;
            draft_graph: WorkflowGraph;
            max_concurrent_runs?: number | null;
            overflow_policy?: 'queue' | 'reject' | null;
            share?: { token: string; url?: string; allow_execution_stats?: boolean } | null;
          };
          versions: WorkflowVersionRecord[];
          webhook: { path: string; enabled?: boolean } | null;
        }>(`/api/workflows/${workflowId}`),
        apiFetch<{ connections: ConnectionRecord[] }>('/api/connections'),
      ]);

      initEditor({
        workflowId: wfData.workflow.id,
        name: wfData.workflow.name,
        status: wfData.workflow.status,
        graph: wfData.workflow.draft_graph,
      });
      setVersions(wfData.versions || []);
      setCurrentDraftVersionId(wfData.workflow.current_draft_version_id || null);
      setPublishedVersionId(wfData.workflow.published_version_id || null);
      setWebhookPath(wfData.webhook?.path || null);
      setWebhookEnabled(Boolean(wfData.webhook?.enabled));
      setConnections(connData.connections || []);
      setRunSettings({
        maxConcurrentRuns:
          typeof wfData.workflow.max_concurrent_runs === 'number'
            ? wfData.workflow.max_concurrent_runs
            : null,
        overflowPolicy: wfData.workflow.overflow_policy === 'reject' ? 'reject' : 'queue',
      });
      if (wfData.workflow.share) {
        setShareUrl(
          wfData.workflow.share.url ||
            `${window.location.origin}/#/share/${wfData.workflow.share.token}`
        );
        setShareStatsEnabled(Boolean(wfData.workflow.share.allow_execution_stats));
      } else {
        setShareUrl(null);
      }
      initialLoadedRef.current = true;
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load workflow',
        message: err instanceof Error ? err.message : '',
      });
      navigate('/workflows');
    } finally {
      setLoading(false);
    }
  }, [workflowId, initEditor, addToast, navigate]);

  useEffect(() => {
    loadWorkflow();
  }, [loadWorkflow]);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth < 1024) {
        setShowLeftPanel(false);
        setShowRightPanel(false);
        setShowVariableInspector(false);
      } else if (window.innerWidth < 1280) {
        setShowVariableInspector(false);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Keep relevant editor panels visible when Guided Tour visits editor steps
  useEffect(() => {
    if (!tourOpen || loading) return;
    const step = GUIDED_TOUR_STEPS[tourStepIndex];
    if (!step) return;
    if (step.id === 'editor-catalog') {
      setShowLeftPanel(true);
    } else if (step.id === 'editor-inspector') {
      setShowRightPanel(true);
      if (!selectedNodeId && nodes.length > 0) {
        selectNode(nodes[0].id);
      }
    }
  }, [tourOpen, tourStepIndex, loading, selectedNodeId, nodes, selectNode]);

  const persistWorkflow = useCallback(
    async (silent = false) => {
      if (!initialLoadedRef.current) return;
      setSaveStatus('saving');
      try {
        const res = await apiFetch<{
          validation: ValidationResult | null;
          current_draft_version_id?: string;
          versions?: WorkflowVersionRecord[];
          webhook?: { path: string; enabled: boolean } | null;
        }>(`/api/workflows/${workflowId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: useEditorStore.getState().workflowName,
            graph: useEditorStore.getState().getGraph(),
          }),
        });
        setSaveStatus('saved');
        if (res.validation) setValidation(res.validation);
        if (res.current_draft_version_id) {
          setCurrentDraftVersionId(res.current_draft_version_id);
        }
        if (res.versions) {
          setVersions(res.versions);
        }
        if (res.webhook !== undefined) {
          setWebhookPath(res.webhook?.path || null);
          setWebhookEnabled(Boolean(res.webhook?.enabled));
        }
        if (!silent) addToast({ type: 'success', title: 'Workflow saved' });
      } catch (err) {
        setSaveStatus('failed');
        if (!silent) {
          addToast({
            type: 'error',
            title: 'Save failed',
            message: err instanceof Error ? err.message : '',
          });
        }
      }
    },
    [workflowId, setSaveStatus, setValidation, addToast]
  );

  // Debounced autosave when unsaved
  useEffect(() => {
    if (saveStatus !== 'unsaved' || !initialLoadedRef.current) return;
    if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = window.setTimeout(() => {
      persistWorkflow(true);
    }, 1500);
    return () => {
      if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    };
  }, [saveStatus, nodes, edges, workflowName, settings, persistWorkflow]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const inInput =
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT';
      if (inInput) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (
        (e.metaKey || e.ctrlKey) &&
        (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))
      ) {
        e.preventDefault();
        redo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
        copySelectedNode();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v') {
        pasteClipboardNode();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        persistWorkflow(false);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedNodeId) {
        deleteNode(selectedNodeId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [undo, redo, copySelectedNode, pasteClipboardNode, persistWorkflow, selectedNodeId, deleteNode]);

  const rfNodes: Node[] = useMemo(() => {
    const errorNodeIds = new Set((validation?.errors || []).map((e) => e.nodeId).filter(Boolean));
    return nodes.map((n) => {
      const step = lastExecution?.steps?.find((s) => s.node_id === n.id);
      const measured = measuredMap[n.id];
      return {
        id: n.id,
        type: n.type || 'action',
        position: n.position,
        ...(measured ? { measured } : {}),
        selected: n.id === selectedNodeId,
        data: {
          ...n.data,
          execStatus: step?.status,
          hasValidationError: errorNodeIds.has(n.id),
        },
      };
    });
  }, [nodes, measuredMap, selectedNodeId, lastExecution, validation]);

  const rfEdges: Edge[] = useMemo(() => {
    return edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle || undefined,
      targetHandle: e.targetHandle || undefined,
      label:
        e.label ||
        (e.sourceHandle === 'true'
          ? 'True'
          : e.sourceHandle === 'false'
            ? 'False'
            : e.sourceHandle === 'loop_body'
              ? 'Each Item'
              : undefined),
      animated: lastExecution?.status === 'running',
      style: { strokeWidth: 2 },
    }));
  }, [edges, lastExecution]);

  const onNodesChange: OnNodesChange<Node> = useCallback(
    (changes) => {
      const dimChanges = changes.getByType('dimensions');
      if (dimChanges.length > 0) {
        setMeasuredMap((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const dc of dimChanges) {
            if (dc.dimensions) {
              const cur = prev[dc.id];
              if (!cur || cur.width !== dc.dimensions.width || cur.height !== dc.dimensions.height) {
                next[dc.id] = { width: dc.dimensions.width, height: dc.dimensions.height };
                changed = true;
              }
            }
          }
          return changed ? next : prev;
        });
      }

      const hasPosition = changes.getByType('position').length > 0;
      const hasRemove = changes.getByType('remove').length > 0;
      const hasAdd = changes.getByType('add').length > 0;
      const hasReplace = changes.getByType('replace').length > 0;

      if (hasPosition || hasRemove || hasAdd || hasReplace) {
        const updatedRf = changes.applyTo(rfNodes);
        const mapped: WorkflowNode[] = updatedRf.map((rn) => {
          const orig = nodes.find((o) => o.id === rn.id);
          return {
            id: rn.id,
            type: orig?.type || rn.type || 'action',
            version: orig?.version || 1,
            position: rn.position,
            data: orig?.data || (rn.data as WorkflowNode['data']),
          };
        });
        setNodes(mapped, hasRemove);
      }
    },
    [rfNodes, nodes, setNodes]
  );

  const onEdgesChange: OnEdgesChange<Edge> = useCallback(
    (changes) => {
      const hasRemove = changes.getByType('remove').length > 0;
      const hasAdd = changes.getByType('add').length > 0;
      const hasReplace = changes.getByType('replace').length > 0;
      if (!hasRemove && !hasAdd && !hasReplace) return;

      const updatedRf = changes.applyTo(rfEdges);
      const mapped: WorkflowEdge[] = updatedRf.map((re) => ({
        id: re.id,
        source: re.source,
        target: re.target,
        sourceHandle: re.sourceHandle || null,
        targetHandle: re.targetHandle || null,
        label: typeof re.label === 'string' ? re.label : undefined,
      }));
      setEdges(mapped, hasRemove);
    },
    [rfEdges, setEdges]
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      if (connection.source === connection.target) return;
      const targetNode = nodes.find((n) => n.id === connection.target);
      const targetDef = targetNode ? getNodeDefinition(targetNode.data.nodeType) : undefined;
      if (targetDef?.isTrigger) {
        addToast({ type: 'error', title: 'Invalid connection', message: 'Triggers cannot accept incoming edges.' });
        return;
      }

      const nextRfEdges = addEdge(
        {
          ...connection,
          id: `e_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        },
        rfEdges
      );
      const mapped: WorkflowEdge[] = nextRfEdges.map((re) => ({
        id: re.id,
        source: re.source,
        target: re.target,
        sourceHandle: re.sourceHandle || null,
        targetHandle: re.targetHandle || null,
        label: typeof re.label === 'string' ? re.label : undefined,
      }));
      setEdges(mapped, true);
    },
    [nodes, rfEdges, setEdges, addToast]
  );

  const insertNodeAt = useCallback(
    (nodeType: string, pos?: { x: number; y: number }) => {
      const def = getNodeDefinition(nodeType);
      if (!def) return;
      const id = `${nodeType}_${Date.now().toString(36)}`;
      const position = pos || {
        x: 160 + (nodes.length % 4) * 90,
        y: 120 + (nodes.length % 4) * 70,
      };
      const flowNodeType = def.isTrigger
        ? 'trigger'
        : nodeType === 'sticky_note'
          ? 'sticky_note'
          : nodeType === 'if_else' || nodeType === 'switch'
            ? 'condition'
            : 'action';
      const newNode: WorkflowNode = {
        id,
        type: flowNodeType,
        version: def.version,
        position,
        data: {
          label: def.name,
          nodeType: def.type,
          config: JSON.parse(JSON.stringify(def.defaultConfig)),
        },
      };
      setNodes([...nodes, newNode], true);
      selectNode(id);
      setShowRightPanel(true);
      setShowVersionHistory(false);
      if (typeof window !== 'undefined') {
        if (window.innerWidth < 1024) setShowLeftPanel(false);
        if (window.innerWidth < 1280) {
          setShowVariableInspector(false);
        }
      }
    },
    [nodes, setNodes, selectNode]
  );

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();
      const nodeType = event.dataTransfer.getData('application/flowstudio-node-type');
      if (!nodeType) return;
      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      insertNodeAt(nodeType, position);
    },
    [screenToFlowPosition, insertNodeAt]
  );

  const handleValidate = async () => {
    await persistWorkflow(true);
    const res = await apiFetch<ValidationResult>(`/api/workflows/${workflowId}/validate`, {
      method: 'POST',
      body: JSON.stringify({ graph: getGraph() }),
    });
    setValidation(res);
    if (res.valid) {
      addToast({ type: 'success', title: 'Workflow graph valid', message: 'Ready to publish and execute.' });
    } else {
      addToast({
        type: 'error',
        title: `Validation found ${res.errors.length} issue(s)`,
        message: res.errors[0]?.message,
      });
      setBottomTab('errors');
      setBottomOpen(true);
    }
  };

  const handleRunTest = async () => {
    setRunningTest(true);
    try {
      await persistWorkflow(true);
      const res = await apiFetch<{ execution: ExecutionRecord }>(`/api/workflows/${workflowId}/run`, {
        method: 'POST',
        body: JSON.stringify({ mode: 'draft' }),
      });
      setLastExecution(res.execution);
      setAnalyticsRefreshKey((k) => k + 1);
      setBottomTab((prev) => (prev === 'logs' || prev === 'analytics' ? prev : 'execution'));
      setBottomOpen(true);
      if (res.execution.status === 'succeeded') {
        addToast({
          type: 'success',
          title: 'Workflow test succeeded',
          message: `Completed in ${res.execution.duration_ms ?? 0}ms`,
        });
      } else if (res.execution.status === 'waiting') {
        addToast({
          type: 'info',
          title: 'Execution paused at Wait / Delay',
          message: `Scheduled to resume at ${res.execution.resume_at}`,
        });
      } else {
        addToast({
          type: 'error',
          title: 'Execution failed',
          message: res.execution.error?.message || 'Inspect error tab below.',
        });
      }
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Run failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setRunningTest(false);
    }
  };

  const handleToggleActivate = async () => {
    await persistWorkflow(true);
    try {
      if (workflowStatus === 'active') {
        await apiFetch(`/api/workflows/${workflowId}/deactivate`, { method: 'POST' });
        setWorkflowStatus('inactive');
        setWebhookEnabled(false);
        addToast({ type: 'info', title: 'Workflow deactivated' });
      } else {
        const res = await apiFetch<{
          published_version_id?: string;
          webhook?: { path: string; enabled: boolean } | null;
        }>(`/api/workflows/${workflowId}/activate`, { method: 'POST' });
        setWorkflowStatus('active');
        if (res.published_version_id) {
          setPublishedVersionId(res.published_version_id);
        }
        if (res.webhook !== undefined) {
          setWebhookPath(res.webhook?.path || null);
          setWebhookEnabled(Boolean(res.webhook?.enabled));
        }
        addToast({ type: 'success', title: 'Workflow published and activated' });
        apiFetch<{ versions: WorkflowVersionRecord[] }>(`/api/workflows/${workflowId}`)
          .then((wfData) => setVersions(wfData.versions || []))
          .catch(() => {});
      }
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Activation failed',
        message: err instanceof Error ? err.message : 'Fix validation errors first.',
      });
    }
  };

  const handleExport = async () => {
    const payload = await apiFetch<Record<string, unknown>>(`/api/workflows/${workflowId}/export`);
    downloadJsonBlob(
      payload,
      `${workflowName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.flowstudio.json`
    );
  };

  const handleCreateSnapshot = async (label: string) => {
    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    setSavingSnapshot(true);
    try {
      const res = await apiFetch<{
        version: WorkflowVersionRecord;
        current_draft_version_id: string;
        versions: WorkflowVersionRecord[];
      }>(`/api/workflows/${workflowId}/versions`, {
        method: 'POST',
        body: JSON.stringify({
          label,
          graph: useEditorStore.getState().getGraph(),
        }),
      });
      setVersions(res.versions || []);
      setCurrentDraftVersionId(res.current_draft_version_id || res.version?.id || null);
      setSaveStatus('saved');
      addToast({
        type: 'success',
        title: `Snapshot v${res.version.version_number} saved`,
        message: res.version.snapshot_label || undefined,
      });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Snapshot failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setSavingSnapshot(false);
    }
  };

  const handleRestoreVersion = async (versionId: string) => {
    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    setRestoringVersionId(versionId);
    try {
      const res = await apiFetch<{
        ok: boolean;
        restoredVersionId: string;
        restoredVersionNumber: number;
        restoredGraph: WorkflowGraph;
        validation: ValidationResult | null;
        versions: WorkflowVersionRecord[];
        webhook?: { path: string; enabled: boolean } | null;
      }>(`/api/workflows/${workflowId}/restore-version`, {
        method: 'POST',
        body: JSON.stringify({ versionId }),
      });

      const currentState = useEditorStore.getState();
      initEditor({
        workflowId,
        name: currentState.workflowName,
        status: currentState.workflowStatus,
        graph: res.restoredGraph,
      });
      if (res.validation) setValidation(res.validation);
      setVersions(res.versions || []);
      setCurrentDraftVersionId(res.restoredVersionId);
      if (res.webhook !== undefined) {
        setWebhookPath(res.webhook?.path || null);
        setWebhookEnabled(Boolean(res.webhook?.enabled));
      }
      addToast({
        type: 'success',
        title: `Reverted to snapshot (now v${res.restoredVersionNumber} draft)`,
      });
      window.requestAnimationFrame(() => {
        fitView({ padding: 0.2 }).catch(() => {});
      });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Revert failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setRestoringVersionId(null);
    }
  };

  // F10 — insert a sticky note at the canvas viewport center
  const handleAddNote = useCallback(() => {
    const center = screenToFlowPosition({
      x: window.innerWidth / 2,
      y: window.innerHeight / 2,
    });
    insertNodeAt('sticky_note', { x: Math.round(center.x - 128), y: Math.round(center.y - 80) });
  }, [screenToFlowPosition, insertNodeAt]);

  // F09 — save concurrency run settings via the workflow PATCH endpoint
  const handleSaveRunSettings = useCallback(async () => {
    const trimmed = maxRunsInput.trim();
    const parsedMax = trimmed === '' ? null : Number(trimmed);
    if (parsedMax !== null && (!Number.isFinite(parsedMax) || parsedMax < 1)) {
      addToast({
        type: 'error',
        title: 'Invalid concurrency limit',
        message: 'Enter a number of 1 or more, or leave empty for unlimited.',
      });
      return;
    }
    const maxConcurrentRuns = parsedMax === null ? null : Math.floor(parsedMax);
    setSavingRunSettings(true);
    try {
      await apiFetch(`/api/workflows/${workflowId}`, {
        method: 'PATCH',
        body: JSON.stringify({ maxConcurrentRuns, overflowPolicy: overflowPolicyInput }),
      });
      setRunSettings({ maxConcurrentRuns, overflowPolicy: overflowPolicyInput });
      addToast({ type: 'success', title: 'Run settings saved' });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to save run settings',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setSavingRunSettings(false);
    }
  }, [workflowId, maxRunsInput, overflowPolicyInput, addToast]);

  // Sync run-settings inputs whenever the settings modal opens
  useEffect(() => {
    if (settingsModalOpen) {
      setMaxRunsInput(
        runSettings.maxConcurrentRuns === null ? '' : String(runSettings.maxConcurrentRuns)
      );
      setOverflowPolicyInput(runSettings.overflowPolicy);
    }
  }, [settingsModalOpen, runSettings]);

  // F01 — clipboard copy with a fallback for non-secure contexts
  const copyShareUrl = useCallback(async () => {
    if (!shareUrl) return;
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        const ta = document.createElement('textarea');
        ta.value = shareUrl;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        copied = false;
      }
    }
    addToast(
      copied
        ? { type: 'success', title: 'Share link copied' }
        : { type: 'error', title: 'Copy failed', message: 'Select the link text and copy manually.' }
    );
  }, [shareUrl, addToast]);

  const handleCreateShare = useCallback(async () => {
    setShareCreating(true);
    try {
      const res = await apiFetch<{ share: { token: string; url?: string } }>(
        `/api/workflows/${workflowId}/share`,
        {
          method: 'POST',
          body: JSON.stringify({ allowExecutionStats: shareStatsEnabled }),
        }
      );
      setShareUrl(
        res.share?.url || `${window.location.origin}/#/share/${res.share?.token || ''}`
      );
      addToast({ type: 'success', title: 'Share link created' });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to create share link',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setShareCreating(false);
    }
  }, [workflowId, shareStatsEnabled, addToast]);

  const handleRevokeShare = useCallback(async () => {
    setShareRevoking(true);
    try {
      await apiFetch(`/api/workflows/${workflowId}/share`, { method: 'DELETE' });
      setShareUrl(null);
      addToast({ type: 'info', title: 'Share link revoked' });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to revoke share link',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setShareRevoking(false);
    }
  }, [workflowId, addToast]);

  const filteredCatalog = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    if (!q) return NODE_REGISTRY;
    return NODE_REGISTRY.filter(
      (n) =>
        n.name.toLowerCase().includes(q) ||
        n.description.toLowerCase().includes(q) ||
        n.category.toLowerCase().includes(q)
    );
  }, [nodeSearch]);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) || null,
    [nodes, selectedNodeId]
  );

  const selectedStep = useMemo(
    () => lastExecution?.steps?.find((s) => s.node_id === selectedNodeId) || null,
    [lastExecution, selectedNodeId]
  );

  if (loading) {
    return (
      <div className="h-screen flex items-center justify-center fs-canvas text-sm text-slate-500">
        Loading visual workflow editor...
      </div>
    );
  }

  return (
    <div className="h-screen flex flex-col fs-canvas text-ink overflow-hidden">
      {/* Top Editor Header */}
      <header className="h-14 shrink-0 border-b fs-border bg-white/95 dark:bg-surface-1/95 px-3 sm:px-4 flex items-center justify-between gap-3 overflow-x-auto">
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => navigate('/workflows')}
            aria-label="Back to workflows"
            className="p-2 rounded-lg border fs-border hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <input
            type="text"
            aria-label="Workflow name"
            value={workflowName}
            onChange={(e) => setWorkflowName(e.target.value)}
            className="font-display text-sm sm:text-base font-semibold bg-transparent border-b border-transparent focus:border-accent focus:outline-none px-1 py-0.5 w-32 sm:w-48 md:w-60 truncate"
          />

          <span className="hidden md:inline-block text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
            {saveStatus === 'saving' && 'Saving...'}
            {saveStatus === 'saved' && 'Saved'}
            {saveStatus === 'unsaved' && 'Unsaved changes'}
            {saveStatus === 'failed' && 'Save failed'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            data-tour="editor-catalog-toggle"
            onClick={() =>
              setShowLeftPanel((v) => {
                const next = !v;
                if (next && typeof window !== 'undefined' && window.innerWidth < 1024) {
                  setShowRightPanel(false);
                  setShowVariableInspector(false);
                  setShowVersionHistory(false);
                }
                return next;
              })
            }
            aria-label="Toggle node catalog panel"
            title="Node Catalog"
            className="p-2 rounded-lg border fs-border hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <PanelLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            data-tour="editor-add-note-btn"
            onClick={handleAddNote}
            aria-label="Add sticky note to canvas"
            title="Add sticky note"
            className="p-2 rounded-lg border fs-border hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <StickyNote className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={undo}
            disabled={past.length === 0}
            aria-label="Undo"
            title="Undo (Ctrl+Z)"
            className="p-2 rounded-lg border fs-border disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={future.length === 0}
            aria-label="Redo"
            title="Redo (Ctrl+Y)"
            className="p-2 rounded-lg border fs-border disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Redo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => zoomIn()}
            aria-label="Zoom in"
            className="hidden sm:inline-flex p-2 rounded-lg border fs-border hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => zoomOut()}
            aria-label="Zoom out"
            className="hidden sm:inline-flex p-2 rounded-lg border fs-border hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => fitView()}
            aria-label="Fit canvas to screen"
            className="hidden sm:inline-flex p-2 rounded-lg border fs-border hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Maximize2 className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => persistWorkflow(false)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border fs-border hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Save</span>
          </button>

          <button
            type="button"
            onClick={handleValidate}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border fs-border hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Validate</span>
          </button>

          <button
            type="button"
            data-testid="share-workflow-btn"
            onClick={() => setShareModalOpen(true)}
            aria-label="Share workflow with a public link"
            aria-pressed={shareModalOpen}
            title="Share public link"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border fs-border hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <Share2 className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">Share</span>
          </button>

          <button
            type="button"
            data-tour="editor-test-btn"
            onClick={handleRunTest}
            disabled={runningTest}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg bg-accent hover:bg-accent-deep disabled:opacity-60 text-white whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{runningTest ? 'Running...' : 'Test Workflow'}</span>
          </button>

          <button
            type="button"
            onClick={handleToggleActivate}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap ${
              workflowStatus === 'active'
                ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                : 'border fs-border hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Power className="w-3.5 h-3.5" />
            <span>{workflowStatus === 'active' ? 'Active' : 'Activate'}</span>
          </button>

          <button
            type="button"
            data-testid="toggle-analytics-btn"
            onClick={() => {
              if (bottomOpen && bottomTab === 'analytics') {
                setBottomOpen(false);
              } else {
                setBottomTab('analytics');
                setBottomOpen(true);
              }
            }}
            aria-label="Toggle 30-day workflow analytics"
            aria-pressed={bottomOpen && bottomTab === 'analytics'}
            title="30-Day Analytics"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap shrink-0 ${
              bottomOpen && bottomTab === 'analytics'
                ? 'border-accent bg-accent-soft dark:bg-accent-soft text-accent'
                : 'fs-border hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span className="hidden 2xl:inline">Analytics</span>
          </button>

          <button
            type="button"
            data-testid="toggle-version-history-btn"
            onClick={() => {
              setShowVersionHistory((v) => {
                const next = !v;
                if (next) {
                  setShowVariableInspector(false);
                  if (typeof window !== 'undefined') {
                    if (window.innerWidth < 1536) setShowRightPanel(false);
                    if (window.innerWidth < 1024) setShowLeftPanel(false);
                  }
                }
                return next;
              });
            }}
            aria-label="Toggle version history panel"
            aria-pressed={showVersionHistory}
            title="Version History"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap shrink-0 ${
              showVersionHistory
                ? 'border-accent bg-accent-soft dark:bg-accent-soft text-accent'
                : 'fs-border hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span className="hidden 2xl:inline">History</span>
          </button>
          <button
            type="button"
            onClick={handleExport}
            aria-label="Export workflow JSON"
            title="Export JSON"
            className="hidden md:inline-flex p-2 rounded-lg border fs-border hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <Download className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setSettingsModalOpen(true)}
            aria-label="Workflow settings"
            title="Workflow settings"
            className="hidden md:inline-flex p-2 rounded-lg border fs-border hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <Settings className="w-4 h-4" />
          </button>
          <button
            type="button"
            data-testid="editor-theme-toggle"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            aria-pressed={theme === 'dark'}
            title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="p-2 rounded-lg border fs-border hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => startTour(4)}
            aria-label="Start workflow editor guided tour"
            title="Getting Started Tour"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border fs-border hover:border-accent hover:text-accent whitespace-nowrap shrink-0"
          >
            <Compass className="w-3.5 h-3.5" />
            <span className="hidden 2xl:inline">Tour</span>
          </button>
          <button
            type="button"
            data-testid="toggle-variable-inspector-btn"
            onClick={() => {
              setShowVariableInspector((v) => {
                const next = !v;
                if (next) {
                  setShowVersionHistory(false);
                  if (typeof window !== 'undefined') {
                    if (window.innerWidth < 1280) setShowRightPanel(false);
                    if (window.innerWidth < 1024) setShowLeftPanel(false);
                  }
                }
                return next;
              });
            }}
            aria-label="Toggle variable inspector panel"
            aria-pressed={showVariableInspector}
            title="Variable Inspector"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap shrink-0 ${
              showVariableInspector
                ? 'border-accent bg-accent-soft dark:bg-accent-soft text-accent'
                : 'fs-border hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Braces className="w-3.5 h-3.5" />
            <span className="hidden 2xl:inline">Variables</span>
          </button>
          <button
            type="button"
            data-tour="editor-inspector-toggle"
            onClick={() => {
              setShowRightPanel((v) => {
                const next = !v;
                if (next && typeof window !== 'undefined') {
                  if (window.innerWidth < 1536) setShowVersionHistory(false);
                  if (window.innerWidth < 1280) setShowVariableInspector(false);
                  if (window.innerWidth < 1024) setShowLeftPanel(false);
                }
                return next;
              });
            }}
            aria-label="Toggle configuration panel"
            title="Configuration Panel"
            className="p-2 rounded-lg border fs-border hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <PanelRight className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Workspace */}
      <div className="flex-1 flex min-h-0 relative">
        {/* Left Node Catalog Panel */}
        {showLeftPanel && (
          <aside
            data-tour="editor-catalog"
            className="w-64 max-w-[85vw] shrink-0 border-r fs-border bg-white dark:bg-surface-1 shadow-xl lg:shadow-none flex flex-col z-30 lg:z-20 absolute lg:relative inset-y-0 left-0"
          >
            <div className="p-3 border-b fs-border flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                <input
                  type="search"
                  value={nodeSearch}
                  onChange={(e) => setNodeSearch(e.target.value)}
                  placeholder="Search 43 nodes..."
                  aria-label="Search node catalog"
                  className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg fs-inset"
                />
              </div>
              <button
                type="button"
                onClick={() => setShowLeftPanel(false)}
                aria-label="Close node catalog"
                className="lg:hidden p-1 text-slate-400"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-4">
              {CATEGORY_LABELS.map((cat) => {
                const items = filteredCatalog.filter((n) => n.category === cat.id);
                if (items.length === 0) return null;
                return (
                  <div key={cat.id}>
                    <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 px-1 mb-1.5">
                      {cat.label}
                    </p>
                    <div className="space-y-1.5">
                      {items.map((def) => (
                        <button
                          key={def.type}
                          type="button"
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData('application/flowstudio-node-type', def.type);
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          onClick={() => insertNodeAt(def.type)}
                          className="w-full text-left p-2.5 rounded-lg border border-slate-200/80 dark:border-slate-700/80 bg-white dark:bg-surface-2/60 hover:border-accent transition-colors cursor-grab active:cursor-grabbing"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                              {def.name}
                            </span>
                            {!def.implemented && (
                              <span className="text-[10px] text-amber-600 dark:text-amber-400">
                                Setup
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">
                            {def.description}
                          </p>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </aside>
        )}

        {/* Center Canvas + Bottom Panel */}
        <div className="flex-1 flex flex-col min-w-0">
          <div
            data-testid="workflow-canvas"
            data-tour="editor-canvas"
            className="flex-1 relative"
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
            }}
            onDrop={onDrop}
          >
            <ReactFlow
              nodes={rfNodes}
              edges={rfEdges}
              nodeTypes={CUSTOM_NODE_TYPES}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              onNodeClick={(_evt, node) => {
                selectNode(node.id);
                setShowRightPanel(true);
                if (typeof window !== 'undefined') {
                  if (window.innerWidth < 1024) setShowLeftPanel(false);
                  if (window.innerWidth < 1280) {
                    setShowVariableInspector(false);
                    setShowVersionHistory(false);
                  }
                }
              }}
              onPaneClick={() => selectNode(null)}
              selectionOnDrag
              fitView
              deleteKeyCode={null}
            >
              <Background gap={20} size={1} />
              <Controls />
              <MiniMap zoomable pannable />
            </ReactFlow>
          </div>

          {/* Bottom Execution, Logs & Analytics Drawer */}
          <div className="border-t fs-border bg-white dark:bg-surface-1 shrink-0">
            <div className="h-9 px-3 flex items-center justify-between border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-1 overflow-x-auto">
                {(['execution', 'logs', 'analytics', 'gates', 'input', 'output', 'errors'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    data-testid={`bottom-tab-${tab}`}
                    onClick={() => {
                      setBottomTab(tab);
                      setBottomOpen(true);
                    }}
                    className={`px-2.5 py-1 text-xs font-medium rounded capitalize whitespace-nowrap ${
                      bottomOpen && bottomTab === tab
                        ? 'bg-accent-soft text-accent'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {tab === 'input'
                      ? 'Input Data'
                      : tab === 'output'
                        ? 'Output Data'
                        : tab}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setBottomOpen((v) => !v)}
                aria-label={bottomOpen ? 'Collapse execution panel' : 'Expand execution panel'}
                className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                {bottomOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
              </button>
            </div>

            {bottomOpen && (
              <div
                className={`${
                  bottomTab === 'logs'
                    ? 'h-72 sm:h-80 overflow-hidden'
                    : bottomTab === 'analytics'
                      ? 'h-80 sm:h-80 overflow-y-auto sm:overflow-hidden'
                      : bottomTab === 'gates'
                        ? 'h-72 sm:h-80 overflow-y-auto'
                        : 'h-52 overflow-y-auto'
                } p-4 text-xs`}
              >
                {bottomTab === 'execution' && (
                  <div>
                    {!lastExecution ? (
                      <p className="text-slate-500">
                        Click &ldquo;Test Workflow&rdquo; in the toolbar to run this workflow and inspect execution steps.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 font-medium">
                            {lastExecution.status === 'succeeded' ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                            ) : (
                              <AlertCircle className="w-4 h-4 text-rose-600" />
                            )}
                            <span className="capitalize">Status: {lastExecution.status}</span>
                            <span className="text-slate-400">·</span>
                            <span className="tabular-nums">{lastExecution.duration_ms ?? 0}ms</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => navigate(`/executions/${lastExecution.id}`)}
                            className="text-accent hover:underline font-medium"
                          >
                            Open Full Execution Inspector →
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                          {(lastExecution.steps || []).map((st) => (
                            <button
                              key={st.id}
                              type="button"
                              onClick={() => {
                                selectNode(st.node_id);
                                setShowRightPanel(true);
                              }}
                              className="text-left p-2.5 rounded-lg border fs-border hover:border-accent"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold truncate">{st.node_label}</span>
                                <span
                                  className={`capitalize ${
                                    st.status === 'succeeded'
                                      ? 'text-emerald-600'
                                      : st.status === 'failed'
                                        ? 'text-rose-600'
                                        : 'text-slate-400'
                                  }`}
                                >
                                  {st.status}
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                                {st.node_type} · {st.duration_ms ?? 0}ms
                              </p>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {bottomTab === 'logs' && (
                  <WorkflowLogsTab
                    workflowId={workflowId}
                    onSelectNode={(nodeId) => {
                      selectNode(nodeId);
                      setShowRightPanel(true);
                    }}
                    onOpenExecution={(execId) => navigate(`/executions/${execId}`)}
                    onExecutionStatusChange={({ status }) => {
                      if (
                        status === 'succeeded' ||
                        status === 'failed' ||
                        status === 'cancelled' ||
                        status === 'timed_out'
                      ) {
                        setAnalyticsRefreshKey((k) => k + 1);
                      }
                    }}
                  />
                )}

                {bottomTab === 'analytics' && (
                  <WorkflowAnalyticsPanel
                    workflowId={workflowId}
                    refreshTrigger={analyticsRefreshKey}
                  />
                )}

                {bottomTab === 'gates' && (
                  <WorkflowGatesTab
                    workflowId={workflowId}
                    onSelectNode={(nodeId) => {
                      selectNode(nodeId);
                      setShowRightPanel(true);
                    }}
                    onOpenExecution={(execId) => navigate(`/executions/${execId}`)}
                  />
                )}

                {bottomTab === 'input' && (
                  <pre className="font-mono text-[11px] whitespace-pre-wrap">
                    {selectedStep
                      ? JSON.stringify(selectedStep.input_data, null, 2)
                      : JSON.stringify(lastExecution?.trigger_data ?? {}, null, 2)}
                  </pre>
                )}

                {bottomTab === 'output' && (
                  <pre className="font-mono text-[11px] whitespace-pre-wrap">
                    {selectedStep
                      ? JSON.stringify(selectedStep.output_data, null, 2)
                      : 'Select a node after running a test to inspect its JSON output.'}
                  </pre>
                )}

                {bottomTab === 'errors' && (
                  <div className="space-y-2">
                    {validation && !validation.valid && (
                      <div className="space-y-1.5">
                        {validation.errors.map((err, i) => (
                          <button
                            key={i}
                            type="button"
                            onClick={() => {
                              if (err.nodeId) {
                                selectNode(err.nodeId);
                                setShowRightPanel(true);
                              }
                            }}
                            className="w-full text-left p-2 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50/50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 flex items-center gap-2"
                          >
                            <AlertCircle className="w-4 h-4 shrink-0" />
                            <span>{err.message}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {lastExecution?.error && (
                      <div className="p-2.5 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300">
                        Execution Error: {lastExecution.error.message}
                      </div>
                    )}
                    {(!validation || validation.valid) && !lastExecution?.error && (
                      <p className="text-slate-500">No errors detected.</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Variable Inspector Side-Panel */}
        {showVariableInspector && (
          <aside
            aria-label="Variable Inspector"
            className="w-80 xl:w-72 2xl:w-80 max-w-[92vw] shrink-0 border-l fs-border bg-white dark:bg-surface-1 shadow-xl xl:shadow-none flex flex-col z-30 xl:z-20 absolute xl:relative inset-y-0 right-0"
          >
            <VariableInspectorPanel
              nodes={nodes}
              edges={edges}
              selectedNodeId={selectedNodeId}
              previousSelectedNodeId={previousSelectedNodeId}
              lastExecution={lastExecution}
              nodeTestOutputs={nodeTestOutputs}
              variables={variables}
              onSelectNode={(nodeId) => {
                selectNode(nodeId);
                if (typeof window === 'undefined' || window.innerWidth >= 1280) {
                  setShowRightPanel(true);
                }
              }}
              onClose={() => setShowVariableInspector(false)}
            />
          </aside>
        )}

        {/* Right Node Configuration Panel */}
        {showRightPanel && (
          <aside
            data-tour="editor-inspector"
            className="w-80 max-w-[92vw] shrink-0 border-l fs-border bg-white dark:bg-surface-1 shadow-xl lg:shadow-none flex flex-col z-30 lg:z-20 absolute lg:relative inset-y-0 right-0"
          >
            {selectedNode ? (
              <NodeConfigDrawer
                workflowId={workflowId}
                workflowStatus={workflowStatus}
                node={selectedNode}
                allNodes={nodes}
                edges={edges}
                connections={connections}
                webhookPath={webhookPath}
                webhookEnabled={webhookEnabled}
                validationIssues={[...(validation?.errors || []), ...(validation?.warnings || [])]}
                lastExecution={lastExecution}
                onUpdate={updateNodeConfig}
                onDelete={deleteNode}
                onDuplicate={duplicateNode}
                onActivateWorkflow={handleToggleActivate}
                onWebhookExecution={(exec) => {
                  setLastExecution(exec);
                  setAnalyticsRefreshKey((k) => k + 1);
                  setBottomTab((prev) => (prev === 'logs' || prev === 'analytics' ? prev : 'execution'));
                  setBottomOpen(true);
                }}
              />
            ) : (
              <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400 my-auto">
                Select any node on the canvas to configure its parameters, map upstream expressions, or test its execution.
              </div>
            )}
          </aside>
        )}

        {/* Version History Side-Panel */}
        {showVersionHistory && (
          <aside
            aria-label="Version History"
            className="w-80 xl:w-84 max-w-[92vw] shrink-0 border-l fs-border bg-white dark:bg-surface-1 shadow-xl xl:shadow-none flex flex-col z-30 xl:z-20 absolute xl:relative inset-y-0 right-0"
          >
            <VersionHistoryPanel
              workflowId={workflowId}
              versions={versions}
              currentDraftVersionId={currentDraftVersionId}
              publishedVersionId={publishedVersionId}
              currentGraph={{ nodes, edges, variables, settings }}
              savingSnapshot={savingSnapshot}
              restoringVersionId={restoringVersionId}
              onCreateSnapshot={handleCreateSnapshot}
              onRestoreVersion={handleRestoreVersion}
              onClose={() => setShowVersionHistory(false)}
            />
          </aside>
        )}
      </div>

      {/* Workflow Settings Modal */}
      {settingsModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-xl fs-raised p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Workflow Settings</h2>
              <button type="button" onClick={() => setSettingsModalOpen(false)} aria-label="Close">
                <X className="w-4 h-4" />
              </button>
            </div>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={settings.notifyOnFailure !== false}
                onChange={(e) => setSettings({ ...settings, notifyOnFailure: e.target.checked })}
              />
              <span>Email notification on execution failure (via Resend)</span>
            </label>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(settings.notifyOnSuccess)}
                onChange={(e) => setSettings({ ...settings, notifyOnSuccess: e.target.checked })}
              />
              <span>Email notification on every successful execution</span>
            </label>

            {/* F09 — Concurrency & queueing run settings */}
            <div className="pt-3 border-t fs-border space-y-3">
              <p className="text-sm font-semibold">Run Settings</p>
              <div className="space-y-1.5">
                <label
                  htmlFor="workflow-max-concurrent-runs"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-200"
                >
                  Max concurrent runs
                </label>
                <input
                  id="workflow-max-concurrent-runs"
                  data-testid="max-concurrent-runs-input"
                  type="number"
                  min={1}
                  value={maxRunsInput}
                  onChange={(e) => setMaxRunsInput(e.target.value)}
                  placeholder="Unlimited"
                  className="w-full px-3 py-2 text-xs rounded-lg fs-inset"
                />
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Leave empty for unlimited runs. New runs beyond the limit are queued or rejected below.
                </p>
              </div>
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-slate-700 dark:text-slate-200">
                  When the limit is reached
                </span>
                <div
                  role="group"
                  aria-label="Overflow policy"
                  className="inline-flex items-center rounded-lg border fs-border bg-slate-50 dark:bg-surface-0 p-0.5"
                >
                  {(
                    [
                      { value: 'queue', label: 'Queue' },
                      { value: 'reject', label: 'Reject' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      data-testid={`overflow-policy-${opt.value}`}
                      onClick={() => setOverflowPolicyInput(opt.value)}
                      aria-pressed={overflowPolicyInput === opt.value}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                        overflowPolicyInput === opt.value
                          ? 'bg-white dark:bg-surface-2 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {overflowPolicyInput === 'queue'
                    ? 'Queue — extra runs wait and start automatically when a slot frees up.'
                    : 'Reject — extra runs fail immediately with a concurrency limit error.'}
                </p>
              </div>
              <button
                type="button"
                onClick={handleSaveRunSettings}
                disabled={savingRunSettings}
                data-testid="save-run-settings-btn"
                className="inline-flex items-center gap-1.5 px-3 py-2 min-h-11 text-xs font-medium rounded-lg bg-accent hover:bg-accent-deep disabled:opacity-60 text-white"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingRunSettings ? 'Saving...' : 'Save Run Settings'}</span>
              </button>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setSettingsModalOpen(false);
                  persistWorkflow(false);
                }}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-accent text-white"
              >
                Save Settings
              </button>
            </div>
          </div>
        </div>
      )}

      {/* F01 — Public Share Link Modal */}
      {shareModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Share workflow"
          data-testid="share-workflow-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
        >
          <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-xl fs-raised p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Share Workflow</h2>
              <button type="button" onClick={() => setShareModalOpen(false)} aria-label="Close">
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-500 dark:text-slate-400">
              Create a public, read-only link to this workflow. Anyone with the link can view it —
              no account needed. Creating a new link replaces the previous one.
            </p>

            <label className="flex items-start gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={shareStatsEnabled}
                onChange={(e) => setShareStatsEnabled(e.target.checked)}
                className="mt-1"
              />
              <span>
                Show execution stats on the shared page
                <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                  Total, succeeded and failed run counts of the published version.
                </span>
              </span>
            </label>

            {shareUrl && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Active share link
                </p>
                <div className="flex items-center gap-1.5">
                  <code
                    data-testid="share-url"
                    className="flex-1 min-w-0 text-[11px] font-mono bg-white dark:bg-surface-0 px-2 py-2 rounded-lg border fs-border truncate select-all"
                  >
                    {shareUrl}
                  </code>
                  <button
                    type="button"
                    onClick={copyShareUrl}
                    aria-label="Copy share link"
                    className="shrink-0 inline-flex items-center gap-1 min-h-11 px-3 py-2 text-xs font-medium rounded-lg bg-accent hover:bg-accent-deep text-white"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy</span>
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2">
              {shareUrl && (
                <button
                  type="button"
                  onClick={handleRevokeShare}
                  disabled={shareRevoking}
                  data-testid="revoke-share-btn"
                  className="inline-flex items-center gap-1.5 min-h-11 px-3 py-2 text-xs font-medium rounded-lg border border-rose-300 dark:border-rose-700 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-60"
                >
                  <Unlink className="w-3.5 h-3.5" />
                  <span>{shareRevoking ? 'Revoking...' : 'Revoke link'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleCreateShare}
                disabled={shareCreating}
                data-testid="create-share-btn"
                className="inline-flex items-center gap-1.5 min-h-11 px-3.5 py-2 text-xs font-semibold rounded-lg bg-accent hover:bg-accent-deep disabled:opacity-60 text-white"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>
                  {shareCreating ? 'Creating...' : shareUrl ? 'Create new link' : 'Create share link'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function WorkflowEditorPage({ workflowId }: { workflowId: string }) {
  return (
    <ReactFlowProvider>
      <EditorInner workflowId={workflowId} />
    </ReactFlowProvider>
  );
}
