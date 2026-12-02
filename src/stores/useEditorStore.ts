import { create } from 'zustand';
import type {
  ExecutionRecord,
  ValidationResult,
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
} from '../core/types';

export type SaveStatus = 'saved' | 'saving' | 'unsaved' | 'failed';

interface HistorySnapshot {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

interface EditorState {
  workflowId: string | null;
  workflowName: string;
  workflowStatus: 'draft' | 'active' | 'inactive' | 'archived';
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  variables: Record<string, unknown>;
  settings: {
    notifyOnFailure?: boolean;
    notifyOnSuccess?: boolean;
    maxExecutionSeconds?: number;
  };
  selectedNodeId: string | null;
  previousSelectedNodeId: string | null;
  nodeTestOutputs: Record<string, unknown>;
  clipboardNode: WorkflowNode | null;
  saveStatus: SaveStatus;
  validation: ValidationResult | null;
  lastExecution: ExecutionRecord | null;
  past: HistorySnapshot[];
  future: HistorySnapshot[];

  initEditor: (params: {
    workflowId: string;
    name: string;
    status: 'draft' | 'active' | 'inactive' | 'archived';
    graph: WorkflowGraph;
  }) => void;
  setWorkflowName: (name: string) => void;
  setWorkflowStatus: (status: 'draft' | 'active' | 'inactive' | 'archived') => void;
  setNodes: (nodes: WorkflowNode[], pushHistory?: boolean) => void;
  setEdges: (edges: WorkflowEdge[], pushHistory?: boolean) => void;
  selectNode: (nodeId: string | null) => void;
  setNodeTestOutput: (nodeId: string, output: unknown) => void;
  updateNodeConfig: (nodeId: string, config: Record<string, unknown>, label?: string) => void;
  deleteNode: (nodeId: string) => void;
  duplicateNode: (nodeId: string) => void;
  copySelectedNode: () => void;
  pasteClipboardNode: () => void;
  setSaveStatus: (status: SaveStatus) => void;
  setValidation: (validation: ValidationResult | null) => void;
  setLastExecution: (execution: ExecutionRecord | null) => void;
  setSettings: (settings: EditorState['settings']) => void;
  undo: () => void;
  redo: () => void;
  getGraph: () => WorkflowGraph;
}

export const useEditorStore = create<EditorState>((set, get) => ({
  workflowId: null,
  workflowName: '',
  workflowStatus: 'draft',
  nodes: [],
  edges: [],
  variables: {},
  settings: { notifyOnFailure: true, notifyOnSuccess: false, maxExecutionSeconds: 120 },
  selectedNodeId: null,
  previousSelectedNodeId: null,
  nodeTestOutputs: {},
  clipboardNode: null,
  saveStatus: 'saved',
  validation: null,
  lastExecution: null,
  past: [],
  future: [],

  initEditor: ({ workflowId, name, status, graph }) => {
    set({
      workflowId,
      workflowName: name,
      workflowStatus: status,
      nodes: graph.nodes || [],
      edges: graph.edges || [],
      variables: graph.variables || {},
      settings: graph.settings || { notifyOnFailure: true, notifyOnSuccess: false },
      selectedNodeId: graph.nodes?.[0]?.id || null,
      previousSelectedNodeId: null,
      nodeTestOutputs: {},
      saveStatus: 'saved',
      validation: null,
      lastExecution: null,
      past: [],
      future: [],
    });
  },

  setWorkflowName: (name) => set({ workflowName: name, saveStatus: 'unsaved' }),
  setWorkflowStatus: (workflowStatus) => set({ workflowStatus }),

  setNodes: (nodes, pushHistory = false) => {
    const state = get();
    if (pushHistory) {
      set({
        past: [...state.past.slice(-29), { nodes: state.nodes, edges: state.edges }],
        future: [],
        nodes,
        saveStatus: 'unsaved',
      });
    } else {
      set({ nodes, saveStatus: 'unsaved' });
    }
  },

  setEdges: (edges, pushHistory = false) => {
    const state = get();
    if (pushHistory) {
      set({
        past: [...state.past.slice(-29), { nodes: state.nodes, edges: state.edges }],
        future: [],
        edges,
        saveStatus: 'unsaved',
      });
    } else {
      set({ edges, saveStatus: 'unsaved' });
    }
  },

  selectNode: (nodeId) =>
    set((state) => {
      if (nodeId && state.selectedNodeId && nodeId !== state.selectedNodeId) {
        return {
          selectedNodeId: nodeId,
          previousSelectedNodeId: state.selectedNodeId,
        };
      }
      return { selectedNodeId: nodeId };
    }),

  setNodeTestOutput: (nodeId, output) =>
    set((state) => ({
      nodeTestOutputs: {
        ...state.nodeTestOutputs,
        [nodeId]: output,
      },
    })),

  updateNodeConfig: (nodeId, config, label) => {
    const state = get();
    const updated = state.nodes.map((n) => {
      if (n.id !== nodeId) return n;
      return {
        ...n,
        data: {
          ...n.data,
          label: label !== undefined ? label : n.data.label,
          config,
        },
      };
    });
    set({
      past: [...state.past.slice(-29), { nodes: state.nodes, edges: state.edges }],
      future: [],
      nodes: updated,
      saveStatus: 'unsaved',
    });
  },

  deleteNode: (nodeId) => {
    const state = get();
    set({
      past: [...state.past.slice(-29), { nodes: state.nodes, edges: state.edges }],
      future: [],
      nodes: state.nodes.filter((n) => n.id !== nodeId),
      edges: state.edges.filter((e) => e.source !== nodeId && e.target !== nodeId),
      selectedNodeId: state.selectedNodeId === nodeId ? null : state.selectedNodeId,
      previousSelectedNodeId:
        state.previousSelectedNodeId === nodeId ? null : state.previousSelectedNodeId,
      saveStatus: 'unsaved',
    });
  },

  duplicateNode: (nodeId) => {
    const state = get();
    const orig = state.nodes.find((n) => n.id === nodeId);
    if (!orig) return;
    const copyId = `${orig.data.nodeType}_${Date.now().toString(36)}`;
    const copy: WorkflowNode = {
      ...orig,
      id: copyId,
      position: { x: orig.position.x + 48, y: orig.position.y + 48 },
      data: {
        ...orig.data,
        label: `${orig.data.label} (Copy)`,
        config: JSON.parse(JSON.stringify(orig.data.config || {})),
      },
    };
    set({
      past: [...state.past.slice(-29), { nodes: state.nodes, edges: state.edges }],
      future: [],
      nodes: [...state.nodes, copy],
      selectedNodeId: copyId,
      saveStatus: 'unsaved',
    });
  },

  copySelectedNode: () => {
    const state = get();
    const node = state.nodes.find((n) => n.id === state.selectedNodeId);
    if (node) {
      set({ clipboardNode: JSON.parse(JSON.stringify(node)) });
    }
  },

  pasteClipboardNode: () => {
    const state = get();
    if (!state.clipboardNode) return;
    const orig = state.clipboardNode;
    const newId = `${orig.data.nodeType}_${Date.now().toString(36)}`;
    const pasted: WorkflowNode = {
      ...orig,
      id: newId,
      position: { x: orig.position.x + 60, y: orig.position.y + 60 },
      data: {
        ...orig.data,
        label: `${orig.data.label} (Pasted)`,
        config: JSON.parse(JSON.stringify(orig.data.config || {})),
      },
    };
    set({
      past: [...state.past.slice(-29), { nodes: state.nodes, edges: state.edges }],
      future: [],
      nodes: [...state.nodes, pasted],
      selectedNodeId: newId,
      saveStatus: 'unsaved',
    });
  },

  setSaveStatus: (saveStatus) => set({ saveStatus }),
  setValidation: (validation) => set({ validation }),
  setLastExecution: (lastExecution) => set({ lastExecution }),
  setSettings: (settings) => set({ settings, saveStatus: 'unsaved' }),

  undo: () => {
    const state = get();
    if (state.past.length === 0) return;
    const prev = state.past[state.past.length - 1];
    set({
      past: state.past.slice(0, -1),
      future: [{ nodes: state.nodes, edges: state.edges }, ...state.future.slice(0, 29)],
      nodes: prev.nodes,
      edges: prev.edges,
      saveStatus: 'unsaved',
    });
  },

  redo: () => {
    const state = get();
    if (state.future.length === 0) return;
    const next = state.future[0];
    set({
      past: [...state.past.slice(-29), { nodes: state.nodes, edges: state.edges }],
      future: state.future.slice(1),
      nodes: next.nodes,
      edges: next.edges,
      saveStatus: 'unsaved',
    });
  },

  getGraph: () => {
    const s = get();
    return {
      nodes: s.nodes,
      edges: s.edges,
      variables: s.variables,
      settings: s.settings,
    };
  },
}));
