export type NodeCategory =
  | 'triggers'
  | 'http'
  | 'control'
  | 'data'
  | 'integrations';

export type FieldType =
  | 'text'
  | 'number'
  | 'password'
  | 'textarea'
  | 'select'
  | 'multiselect'
  | 'checkbox'
  | 'radio'
  | 'date'
  | 'datetime'
  | 'json'
  | 'code'
  | 'expression'
  | 'credential'
  | 'keyvalue';

export interface ConfigFieldOption {
  label: string;
  value: string;
}

export interface ConfigFieldDefinition {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  placeholder?: string;
  helpText?: string;
  defaultValue?: unknown;
  options?: ConfigFieldOption[];
  providerFilter?: string[];
  supportsExpressions?: boolean;
  showWhen?: {
    field: string;
    equals: string | boolean | string[];
  };
}

export interface PortDefinition {
  id: string;
  label: string;
  type?: 'default' | 'true' | 'false' | 'case' | 'loop_body' | 'loop_done';
}

export interface NodeDefinition {
  type: string;
  version: number;
  name: string;
  description: string;
  category: NodeCategory;
  iconName: string;
  isTrigger?: boolean;
  requiresCredentialProvider?: string;
  implemented: boolean;
  inputPorts: PortDefinition[];
  outputPorts: PortDefinition[];
  configFields: ConfigFieldDefinition[];
  defaultConfig: Record<string, unknown>;
  sampleOutput: Record<string, unknown>;
}

export interface WorkflowNode {
  id: string;
  type: string;
  version: number;
  position: { x: number; y: number };
  data: {
    label: string;
    nodeType: string;
    config: Record<string, unknown>;
    notes?: string;
    disabled?: boolean;
  };
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  label?: string;
}

export interface WorkflowGraph {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  variables?: Record<string, unknown>;
  settings?: {
    notifyOnFailure?: boolean;
    notifyOnSuccess?: boolean;
    maxExecutionSeconds?: number;
  };
}

export interface ValidationIssue {
  nodeId?: string;
  edgeId?: string;
  code: string;
  field?: string;
  severity: 'error' | 'warning';
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export type WorkflowStatus = 'draft' | 'active' | 'inactive' | 'archived';

export interface WorkflowRecord {
  id: string;
  workspace_id: string;
  folder_id: string | null;
  name: string;
  description: string;
  status: WorkflowStatus;
  is_favorite: boolean;
  tags?: string[];
  current_draft_version_id: string | null;
  published_version_id: string | null;
  created_at: string;
  updated_at: string;
  draft_graph?: WorkflowGraph;
  published_version_number?: number;
  draft_version_number?: number;
  last_execution?: {
    id: string;
    status: ExecutionStatus;
    started_at: string | null;
    duration_ms: number | null;
  } | null;
}

export interface WorkflowVersionRecord {
  id: string;
  workflow_id: string;
  version_number: number;
  graph_definition: WorkflowGraph;
  validation_result: ValidationResult;
  snapshot_label?: string;
  created_at: string;
  published_at: string | null;
}

export type ExecutionStatus =
  | 'queued'
  | 'running'
  | 'waiting'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'timed_out';

export type NodeStepStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'cancelled';

export interface ExecutionContext {
  executionId: string;
  workflowId: string;
  workflowVersionId: string;
  workspaceId: string;
  trigger: unknown;
  variables: Record<string, unknown>;
  nodeOutputs: Record<string, unknown>;
  loop?: {
    item: unknown;
    index: number;
    total: number;
  };
  /** Decrypted workspace environment variables ({NAME: value}) — resolved once
   *  per execution by the engine (F05) and exposed as {{env.NAME}}. */
  env?: Record<string, unknown>;
  currentNodeId: string;
  startedAt: string;
  timezone: string;
}

export interface ExecutionStepRecord {
  id: string;
  execution_id: string;
  node_id: string;
  node_type: string;
  node_label: string;
  status: NodeStepStatus;
  input_data: unknown;
  output_data: unknown;
  attempt_number: number;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  error: { message: string; code?: string; details?: unknown } | null;
}

export interface ExecutionEventRecord {
  id: string;
  execution_id: string;
  node_id: string | null;
  severity: 'info' | 'warn' | 'error';
  event_type: string;
  message: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface WorkflowLogEntry extends ExecutionEventRecord {
  workflow_id: string;
  execution_status: ExecutionStatus;
  trigger_type?: string;
}

export interface ExecutionRecord {
  id: string;
  workspace_id: string;
  workflow_id: string;
  workflow_name?: string;
  workflow_version_id: string;
  trigger_type: string;
  trigger_data: unknown;
  status: ExecutionStatus;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  resume_at?: string | null;
  error: { message: string; nodeId?: string; code?: string } | null;
  created_at: string;
  steps?: ExecutionStepRecord[];
  events?: ExecutionEventRecord[];
  graph_snapshot?: WorkflowGraph;
}

export type ConnectionProvider =
  | 'http_bearer'
  | 'http_api_key'
  | 'http_basic'
  | 'resend'
  | 'supabase'
  | 'google'
  | 'microsoft'
  | 'slack'
  | 'discord';

export interface ConnectionRecord {
  id: string;
  workspace_id: string;
  provider: ConnectionProvider;
  connection_name: string;
  encryption_version: number;
  connection_status: 'connected' | 'configuration_required' | 'expired' | 'error';
  masked_hint: string;
  last_tested_at: string | null;
  last_error?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ScheduleRecord {
  id: string;
  workspace_id: string;
  workflow_id: string;
  workflow_name?: string;
  workflow_version_id: string;
  cron_expression: string;
  timezone: string;
  next_run_at: string | null;
  last_run_at: string | null;
  enabled: boolean;
  /** 'graph' schedules are owned by schedule_trigger nodes and rebuilt on
   *  workflow save/publish; 'manual' schedules are user-created here. */
  origin?: 'graph' | 'manual';
  start_date?: string | null;
  end_date?: string | null;
  created_at: string;
}

export interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  avatar_url: string | null;
  workspace: {
    id: string;
    name: string;
    timezone: string;
    default_retention_days?: number;
    guided_tour_completed?: boolean;
  };
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  requiredProviders: string[];
  graph: WorkflowGraph;
}

export interface TemplateDryRunStep {
  node_id: string;
  node_label: string;
  node_type: string;
  status: 'succeeded' | 'skipped' | 'failed';
  simulated: boolean;
  duration_ms: number;
  input_data: unknown;
  output_data: unknown;
  error?: string;
}

export interface TemplateDryRunResult {
  templateId: string;
  templateName: string;
  dryRun: true;
  status: 'succeeded' | 'failed';
  duration_ms: number;
  triggerData: unknown;
  steps: TemplateDryRunStep[];
  finalOutput: unknown;
  error?: string;
}
