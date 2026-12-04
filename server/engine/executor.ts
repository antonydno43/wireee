import type { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import {
  resolveTemplateString,
  resolveValueDeep,
  type ExpressionScope,
} from '../../src/core/expression-engine';
import { validateWorkflowGraph } from '../../src/core/graph-validator';
import type {
  ExecutionContext,
  ExecutionRecord,
  ExecutionStatus,
  NodeStepStatus,
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
} from '../../src/core/types';
import type { DbClient, DbRow, DbRunResult } from '../db/types';
import { dbNum, parseJsonCol } from '../db/types';
import { incrementWorkspaceUsage, newId, nowIso } from '../db/store';
import { executionEventBus } from './event-bus';
import { decryptCredentialPayload, hashApiKey, redactSecrets } from '../security/crypto';
import { assertSafeOutboundUrl } from '../security/ssrf';
import {
  ConfigurationRequiredError,
  executeDiscordNode,
  executeGoogleNode,
  executeMicrosoftNode,
  executeResendNode,
  executeSlackNode,
  executeSupabaseNode,
  loadConnectionCredentials,
} from '../connectors/adapters';
import {
  createInAppNotification,
  sendGateDecisionEmail,
  sendWorkspaceNotification,
} from '../notifications/resend-notifier';

const MAX_HTTP_RESPONSE_BYTES = 2 * 1024 * 1024; // 2MB

/** F04 — maximum sub-workflow call stack depth (call_workflow nodes). */
const MAX_SUBWORKFLOW_DEPTH = 5;

/** F06 — hard row cap per data store table (oldest rows pruned on overflow). */
const DATA_STORE_ROW_CAP = 10000;

/** F06 — bounded scan window for dialect-safe data store queries. */
const DATA_STORE_SCAN_WINDOW = 500;

class PermanentNodeError extends Error {
  public code: string;
  constructor(message: string, code = 'PERMANENT_ERROR') {
    super(message);
    this.code = code;
  }
}

class ExecutionCancelledError extends Error {
  constructor() {
    super('Execution was cancelled.');
  }
}

class SuspendExecutionSignal extends Error {
  public resumeAt: string;
  public nodeOutput: unknown;
  constructor(resumeAt: string, nodeOutput: unknown) {
    super(`Suspended until ${resumeAt}`);
    this.resumeAt = resumeAt;
    this.nodeOutput = nodeOutput;
  }
}

/**
 * F03 — thrown by an `approval_gate` node when it parks the execution for a
 * manual decision. The raw gate token NEVER reaches the database (only its
 * SHA-256 hash is stored); it exists solely to build the email links.
 */
class GateSuspendSignal extends Error {
  public gateId: string;
  public gateNodeId: string;
  public approverEmail: string;
  public note: string;
  public rawToken: string;
  public nodeOutput: unknown;
  constructor(params: {
    gateId: string;
    gateNodeId: string;
    approverEmail: string;
    note: string;
    rawToken: string;
  }) {
    super('Suspended for approval gate decision');
    this.gateId = params.gateId;
    this.gateNodeId = params.gateNodeId;
    this.approverEmail = params.approverEmail;
    this.note = params.note;
    this.rawToken = params.rawToken;
    this.nodeOutput = { gate: 'pending', gateId: params.gateId, status: 'pending' };
  }
}

/** F09 — thrown when a workflow's concurrency limit is reached with overflow_policy = 'reject'. */
export class WorkflowConcurrencyError extends Error {
  public status = 429;
  constructor() {
    super('Workflow concurrency limit reached');
    this.name = 'WorkflowConcurrencyError';
  }
}

// ---------------------------------------------------------------------------
// Legacy handle compatibility
// ---------------------------------------------------------------------------

function isLegacySyncDb(db: unknown): db is DatabaseSync {
  return typeof (db as DatabaseSync | null | undefined)?.prepare === 'function';
}

/**
 * node:sqlite `DatabaseSync` wrapped in the async `DbClient` contract, while
 * still exposing `prepare()` so the not-yet-ported sync adapter modules
 * (server/connectors/adapters.ts) keep working when handed this object.
 */
class SqliteCompatClient implements DbClient {
  constructor(private readonly db: DatabaseSync) {}

  /** Sync escape hatch for legacy adapter modules (removed with server/routes/api.ts). */
  prepare(sql: string) {
    return this.db.prepare(sql);
  }

  async get<T extends DbRow = DbRow>(sql: string, ...params: unknown[]): Promise<T | undefined> {
    return this.db.prepare(sql).get(...(params as never[])) as T | undefined;
  }

  async all<T extends DbRow = DbRow>(sql: string, ...params: unknown[]): Promise<T[]> {
    return this.db.prepare(sql).all(...(params as never[])) as T[];
  }

  async run(sql: string, ...params: unknown[]): Promise<DbRunResult> {
    return { changes: Number(this.db.prepare(sql).run(...(params as never[])).changes) };
  }
}

/** Accept the async `DbClient` OR a legacy sync `DatabaseSync` handle. */
export function toDbClient(db: DbClient | DatabaseSync | null | undefined): DbClient {
  if (isLegacySyncDb(db)) return new SqliteCompatClient(db);
  if (!db) throw new Error('A database client is required for this operation.');
  return db;
}

// ---------------------------------------------------------------------------
// Execution event log
// ---------------------------------------------------------------------------

async function logExecutionEvent(
  db: DbClient,
  executionId: string,
  workspaceId: string,
  workflowId: string,
  executionStatus: ExecutionStatus,
  triggerType: string | undefined,
  nodeId: string | null,
  severity: 'info' | 'warn' | 'error',
  eventType: string,
  message: string,
  metadata: Record<string, unknown> = {}
) {
  const id = newId();
  const createdAt = nowIso();
  const safeMetadata = redactSecrets(metadata) as Record<string, unknown>;
  await db.run(
    'INSERT INTO execution_events (id, execution_id, workspace_id, node_id, severity, event_type, message, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    executionId,
    workspaceId,
    nodeId,
    severity,
    eventType,
    message,
    JSON.stringify(safeMetadata),
    createdAt
  );

  executionEventBus.emitLog({
    workspaceId,
    workflowId,
    entry: {
      id,
      execution_id: executionId,
      workflow_id: workflowId,
      node_id: nodeId,
      severity,
      event_type: eventType,
      message,
      metadata: safeMetadata,
      created_at: createdAt,
      execution_status: executionStatus,
      trigger_type: triggerType,
    },
  });
}

/** Parse a user-supplied config value that may be a JSON string, raw string, or object. */
function parseJsonMaybe(val: unknown): unknown {
  if (typeof val !== 'string') return val;
  const trimmed = val.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch {
    return val;
  }
}

function getNestedField(obj: unknown, fieldPath: string): unknown {
  if (!fieldPath) return obj;
  const parts = fieldPath.split('.');
  let curr: unknown = obj;
  for (const part of parts) {
    if (curr === null || curr === undefined || typeof curr !== 'object') return undefined;
    curr = (curr as Record<string, unknown>)[part];
  }
  return curr;
}

function evaluateSingleCondition(
  leftVal: unknown,
  operator: string,
  rightVal: unknown
): boolean {
  switch (operator) {
    case 'equals':
      return leftVal == rightVal;
    case 'not_equals':
      return leftVal != rightVal;
    case 'gt':
      return Number(leftVal) > Number(rightVal);
    case 'lt':
      return Number(leftVal) < Number(rightVal);
    case 'gte':
      return Number(leftVal) >= Number(rightVal);
    case 'lte':
      return Number(leftVal) <= Number(rightVal);
    case 'contains':
      return Array.isArray(leftVal)
        ? leftVal.includes(rightVal)
        : String(leftVal ?? '').includes(String(rightVal ?? ''));
    case 'not_contains':
      return Array.isArray(leftVal)
        ? !leftVal.includes(rightVal)
        : !String(leftVal ?? '').includes(String(rightVal ?? ''));
    case 'starts_with':
      return String(leftVal ?? '').startsWith(String(rightVal ?? ''));
    case 'ends_with':
      return String(leftVal ?? '').endsWith(String(rightVal ?? ''));
    case 'is_empty':
      return (
        leftVal === undefined ||
        leftVal === null ||
        leftVal === '' ||
        (Array.isArray(leftVal) && leftVal.length === 0)
      );
    case 'is_not_empty':
      return !(
        leftVal === undefined ||
        leftVal === null ||
        leftVal === '' ||
        (Array.isArray(leftVal) && leftVal.length === 0)
      );
    case 'exists':
      return leftVal !== undefined && leftVal !== null;
    case 'not_exists':
      return leftVal === undefined || leftVal === null;
    case 'regex': {
      try {
        const re = new RegExp(String(rightVal ?? ''));
        return re.test(String(leftVal ?? ''));
      } catch {
        throw new PermanentNodeError(`Invalid regular expression: ${String(rightVal)}`);
      }
    }
    default:
      throw new PermanentNodeError(`Unsupported condition operator "${operator}".`);
  }
}

async function executeHttpRequestNode(
  client: DbClient | null,
  workspaceId: string,
  config: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const method = String(config.method || 'GET').toUpperCase();
  const rawUrl = String(config.url || '').trim();
  if (!rawUrl) {
    throw new PermanentNodeError('HTTP Request URL is required.', 'MISSING_URL');
  }

  const parsedUrl = await assertSafeOutboundUrl(rawUrl);

  const queryObj = parseJsonMaybe(config.queryParams);
  if (queryObj && typeof queryObj === 'object' && !Array.isArray(queryObj)) {
    for (const [k, v] of Object.entries(queryObj as Record<string, unknown>)) {
      if (v !== undefined && v !== null && v !== '') {
        parsedUrl.searchParams.set(k, String(v));
      }
    }
  }

  const headers: Record<string, string> = {};
  const rawHeaders = parseJsonMaybe(config.headers);
  if (rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)) {
    for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
      headers[k] = String(v ?? '');
    }
  }

  // Apply credential securely on server
  if (config.credentialId) {
    const loaded = loadConnectionCredentials(
      client as never,
      workspaceId,
      String(config.credentialId)
    );
    if (loaded) {
      if (loaded.provider === 'http_bearer' && loaded.creds.token) {
        headers['Authorization'] = `Bearer ${String(loaded.creds.token)}`;
      } else if (loaded.provider === 'http_api_key' && loaded.creds.apiKey) {
        const headerName = String(loaded.creds.headerName || 'x-api-key');
        headers[headerName] = String(loaded.creds.apiKey);
      } else if (loaded.provider === 'http_basic' && loaded.creds.username) {
        const token = Buffer.from(
          `${String(loaded.creds.username)}:${String(loaded.creds.password || '')}`
        ).toString('base64');
        headers['Authorization'] = `Basic ${token}`;
      }
    }
  }

  let bodyPayload: string | undefined;
  if (!['GET', 'HEAD'].includes(method)) {
    const bodyType = String(config.bodyType || 'json');
    const rawBody = parseJsonMaybe(config.body);
    if (bodyType === 'json') {
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      bodyPayload = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody ?? {});
    } else if (bodyType === 'form' && rawBody && typeof rawBody === 'object') {
      headers['Content-Type'] =
        headers['Content-Type'] || 'application/x-www-form-urlencoded';
      const usp = new URLSearchParams();
      for (const [k, v] of Object.entries(rawBody as Record<string, unknown>)) {
        usp.set(k, String(v ?? ''));
      }
      bodyPayload = usp.toString();
    } else {
      bodyPayload = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody ?? '');
    }
  }

  const timeoutMs = Math.min(Math.max(Number(config.timeoutMs || 10000), 500), 30000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(parsedUrl.toString(), {
      method,
      headers,
      body: bodyPayload,
      redirect: 'manual', // Check redirects against SSRF policy
      signal: controller.signal,
    });

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (location) {
        const redirectTarget = new URL(location, parsedUrl).toString();
        await assertSafeOutboundUrl(redirectTarget);
        const followResp = await fetch(redirectTarget, {
          method,
          headers,
          body: bodyPayload,
          signal: controller.signal,
        });
        return await parseHttpResponse(followResp);
      }
    }

    return await parseHttpResponse(resp);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`HTTP Request timed out after ${timeoutMs}ms.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function parseHttpResponse(resp: Response): Promise<Record<string, unknown>> {
  const buf = await resp.arrayBuffer();
  if (buf.byteLength > MAX_HTTP_RESPONSE_BYTES) {
    throw new PermanentNodeError(
      `HTTP response exceeded maximum size limit (${MAX_HTTP_RESPONSE_BYTES} bytes).`,
      'RESPONSE_TOO_LARGE'
    );
  }
  const text = Buffer.from(buf).toString('utf8');
  let parsedBody: unknown = text;
  const ct = resp.headers.get('content-type') || '';
  if (ct.includes('application/json') || text.trim().startsWith('{') || text.trim().startsWith('[')) {
    try {
      parsedBody = JSON.parse(text);
    } catch {
      parsedBody = text;
    }
  }

  const respHeaders: Record<string, string> = {};
  resp.headers.forEach((v, k) => {
    respHeaders[k] = v;
  });

  if (resp.status === 429 || resp.status >= 500) {
    const retryAfter = resp.headers.get('retry-after');
    const err = new Error(`HTTP ${resp.status} transient response from server.`);
    (err as Error & { retryAfterSec?: number }).retryAfterSec = retryAfter
      ? Number(retryAfter)
      : undefined;
    throw err;
  }

  if (resp.status >= 400) {
    throw new PermanentNodeError(
      `HTTP Request failed with status ${resp.status}: ${typeof parsedBody === 'string' ? parsedBody.slice(0, 200) : JSON.stringify(parsedBody).slice(0, 200)}`,
      `HTTP_${resp.status}`
    );
  }

  return {
    status: resp.status,
    ok: resp.ok,
    headers: respHeaders,
    body: parsedBody,
  };
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export interface NodeRunResult {
  output: unknown;
  selectedPorts?: string[];
  terminateSuccess?: boolean;
}

/** Live-execution context handed to nodes that persist execution state (F03/F04). */
export interface NodeExecutionContext {
  executionId: string;
  workflowId: string;
  workflowVersionId?: string;
  triggerType?: string;
  timezone?: string;
}

export async function executeSingleNode(
  db: DbClient | DatabaseSync | null,
  node: WorkflowNode,
  input: unknown,
  branchInputs: Record<string, unknown>,
  scope: ExpressionScope,
  workspaceId: string,
  options?: {
    inlineShortWait?: boolean;
    execution?: NodeExecutionContext;
  }
): Promise<NodeRunResult> {
  const nodeType = node.data?.nodeType || node.type;
  const rawConfig = node.data?.config || {};

  // Normalize legacy sync handles once; `client` is null only in dry-run simulation.
  const client = db ? toDbClient(db) : null;

  // Resolve expressions in config before running node (except fields that evaluate raw expressions themselves)
  const resolvedRes = resolveValueDeep(rawConfig, scope);
  if (resolvedRes.errors.length > 0) {
    throw new PermanentNodeError(resolvedRes.errors.join('; '), 'EXPRESSION_ERROR');
  }
  const config = (resolvedRes.value || {}) as Record<string, unknown>;

  switch (nodeType) {
    // Triggers pass trigger payload forward
    case 'manual_trigger':
    case 'schedule_trigger':
    case 'webhook_trigger':
      return { output: scope.trigger ?? input ?? {} };

    case 'app_event_trigger':
      throw new ConfigurationRequiredError(
        'Application Event Trigger requires an active external event webhook subscription.'
      );

    // F10 — canvas sticky note: documentation only, never executes.
    case 'sticky_note':
      return { output: input ?? {} };

    // HTTP
    case 'http_request': {
      const out = await executeHttpRequestNode(client, workspaceId, config);
      return { output: out };
    }
    case 'webhook_response': {
      return {
        output: {
          statusCode: Number(config.statusCode || 200),
          headers: parseJsonMaybe(config.headers) || { 'content-type': 'application/json' },
          body: parseJsonMaybe(config.body) ?? {},
        },
      };
    }

    // F03 — approval gate: park the execution for a manual decision.
    case 'approval_gate': {
      const execCtx = options?.execution;
      if (!client || !execCtx) {
        throw new ConfigurationRequiredError(
          'Approval Gate can only run inside a live workflow execution.'
        );
      }
      const approverEmail = String(config.approverEmail || '').trim();
      if (!approverEmail) {
        throw new PermanentNodeError(
          'Approval Gate requires an approver email.',
          'MISSING_APPROVER_EMAIL'
        );
      }
      const note = String(config.note || '');

      const rawToken = `gt_${crypto.randomBytes(16).toString('hex')}`;
      const gateId = newId();
      await client.run(
        `INSERT INTO execution_gates (id, workspace_id, execution_id, node_id, status, approver_email, note, token_hash, created_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
        gateId,
        workspaceId,
        execCtx.executionId,
        node.id,
        approverEmail,
        note,
        hashApiKey(rawToken), // only the hash is stored; the raw token lives in the email links
        nowIso()
      );

      throw new GateSuspendSignal({
        gateId,
        gateNodeId: node.id,
        approverEmail,
        note,
        rawToken,
      });
    }

    // F04 — sub-workflow call: run the target's published graph as a child execution.
    case 'call_workflow': {
      if (!client) {
        throw new PermanentNodeError('Call Workflow requires a database client.');
      }
      const execCtx = options?.execution;
      const targetWorkflowId = String(config.targetWorkflowId || '').trim();
      if (!targetWorkflowId) {
        throw new PermanentNodeError(
          'Call Workflow requires a target workflow id.',
          'MISSING_TARGET_WORKFLOW'
        );
      }

      const target = await client.get<Record<string, unknown>>(
        'SELECT * FROM workflows WHERE id = ? AND workspace_id = ?',
        targetWorkflowId,
        workspaceId
      );
      if (!target) {
        throw new PermanentNodeError(
          `Target workflow "${targetWorkflowId}" was not found in this workspace.`,
          'TARGET_WORKFLOW_NOT_FOUND'
        );
      }
      if (target.deleted_at !== null && target.deleted_at !== undefined) {
        throw new PermanentNodeError('Target workflow is in trash.', 'TARGET_IN_TRASH');
      }
      const targetVersionId = String(target.published_version_id || '');
      if (!targetVersionId) {
        throw new PermanentNodeError(
          'Target workflow has no published version.',
          'TARGET_NOT_PUBLISHED'
        );
      }
      const verRow = await client.get<{ graph_definition: unknown }>(
        'SELECT graph_definition FROM workflow_versions WHERE id = ? AND workspace_id = ?',
        targetVersionId,
        workspaceId
      );
      if (!verRow) {
        throw new PermanentNodeError(
          'Target workflow published version is missing.',
          'TARGET_VERSION_MISSING'
        );
      }
      const targetGraph = parseJsonCol<WorkflowGraph>(verRow.graph_definition, {
        nodes: [],
        edges: [],
      });

      // Cycle + depth guard: the trigger payload carries the inherited _callStack.
      const triggerObj = (
        scope.trigger && typeof scope.trigger === 'object' && !Array.isArray(scope.trigger)
          ? scope.trigger
          : {}
      ) as Record<string, unknown>;
      const inheritedStack = Array.isArray(triggerObj._callStack)
        ? (triggerObj._callStack as unknown[]).map(String)
        : [];
      if (inheritedStack.includes(targetWorkflowId)) {
        throw new PermanentNodeError(
          `Call Workflow cycle detected: "${String(target.name || targetWorkflowId)}" is already in the sub-workflow call stack.`,
          'SUBWORKFLOW_CYCLE'
        );
      }
      if (inheritedStack.length >= MAX_SUBWORKFLOW_DEPTH) {
        throw new PermanentNodeError(
          `Call Workflow maximum call depth (${MAX_SUBWORKFLOW_DEPTH}) exceeded.`,
          'SUBWORKFLOW_DEPTH'
        );
      }

      const rawMapping = parseJsonMaybe(config.inputMapping);
      const mappedInputs =
        rawMapping && typeof rawMapping === 'object' && !Array.isArray(rawMapping)
          ? (rawMapping as Record<string, unknown>)
          : {};
      const childStack = [...inheritedStack, String(execCtx?.workflowId || '')].filter(Boolean);
      const childTriggerData: Record<string, unknown> = { ...mappedInputs, _callStack: childStack };
      if (execCtx?.executionId) {
        childTriggerData.parentExecutionId = execCtx.executionId;
      }
      const waitForCompletion = config.waitForCompletion !== false;

      if (!waitForCompletion) {
        // Fire-and-forget: start the child execution but continue immediately.
        const childId = newId();
        void runWorkflowExecution(client, {
          executionId: childId,
          workspaceId,
          workflowId: targetWorkflowId,
          workflowVersionId: targetVersionId,
          graph: targetGraph,
          triggerType: 'subworkflow',
          triggerData: childTriggerData,
          parentExecutionId: execCtx?.executionId,
          timezone: execCtx?.timezone,
        }).catch(() => {
          // Child failures are recorded on the child execution itself.
        });
        return { output: { executionId: childId, status: 'started' } };
      }

      const child = await runWorkflowExecution(client, {
        workspaceId,
        workflowId: targetWorkflowId,
        workflowVersionId: targetVersionId,
        graph: targetGraph,
        triggerType: 'subworkflow',
        triggerData: childTriggerData,
        parentExecutionId: execCtx?.executionId,
        timezone: execCtx?.timezone,
      });

      if (child.status === 'failed' || child.status === 'cancelled' || child.status === 'timed_out') {
        throw new PermanentNodeError(
          `Sub-workflow execution ${child.id} ${child.status}${child.error?.message ? `: ${child.error.message}` : ''}.`,
          'SUBWORKFLOW_FAILED'
        );
      }
      const finalStep = [...(child.steps || [])].reverse().find((s) => s.status === 'succeeded');
      return {
        output: {
          executionId: child.id,
          status: child.status,
          outputs: finalStep?.output_data ?? {},
        },
      };
    }

    // F06 — data store nodes.
    case 'data_store_append': {
      if (!client) {
        throw new PermanentNodeError('Data Store Append requires a database client.');
      }
      const tableName = String(config.tableName || '').trim();
      if (!tableName) {
        throw new PermanentNodeError(
          'Data Store Append requires a table name.',
          'MISSING_TABLE_NAME'
        );
      }
      let table = await client.get<{ id: string }>(
        'SELECT id FROM data_store_tables WHERE workspace_id = ? AND name = ?',
        workspaceId,
        tableName
      );
      if (!table) {
        try {
          await client.run(
            'INSERT INTO data_store_tables (id, workspace_id, name, description, created_at) VALUES (?, ?, ?, ?, ?)',
            newId(),
            workspaceId,
            tableName,
            '',
            nowIso()
          );
        } catch {
          // Parallel node in the same wave may have created it first — re-select.
        }
        table = await client.get<{ id: string }>(
          'SELECT id FROM data_store_tables WHERE workspace_id = ? AND name = ?',
          workspaceId,
          tableName
        );
        if (!table) {
          throw new PermanentNodeError(
            `Data store table "${tableName}" could not be created.`,
            'DATA_STORE_TABLE_ERROR'
          );
        }
      }

      const rawFields = config.fields;
      let rowData: unknown;
      if (
        rawFields === undefined ||
        rawFields === null ||
        rawFields === '' ||
        rawFields === 'passthrough'
      ) {
        rowData = input ?? {};
      } else {
        const mapped = parseJsonMaybe(rawFields);
        rowData =
          mapped && typeof mapped === 'object' && !Array.isArray(mapped) ? mapped : input ?? {};
      }

      await client.run(
        'INSERT INTO data_store_rows (id, table_id, workspace_id, data, created_at) VALUES (?, ?, ?, ?, ?)',
        newId(),
        table.id,
        workspaceId,
        JSON.stringify(rowData ?? {}),
        nowIso()
      );
      // Enforce the per-table cap (oldest rows pruned beyond the cap).
      await client.run(
        `DELETE FROM data_store_rows WHERE table_id = ? AND id NOT IN (
           SELECT id FROM data_store_rows WHERE table_id = ? ORDER BY created_at DESC, id DESC LIMIT ${DATA_STORE_ROW_CAP}
         )`,
        table.id,
        table.id
      );
      const cntRow = await client.get<{ cnt: number | string | bigint }>(
        'SELECT COUNT(*) AS cnt FROM data_store_rows WHERE table_id = ?',
        table.id
      );

      return {
        output: {
          ...(input && typeof input === 'object' && !Array.isArray(input)
            ? (input as Record<string, unknown>)
            : {}),
          tableId: table.id,
          rowCount: dbNum(cntRow?.cnt),
        },
      };
    }
    case 'data_store_query': {
      if (!client) {
        throw new PermanentNodeError('Data Store Query requires a database client.');
      }
      const tableName = String(config.tableName || '').trim();
      if (!tableName) {
        throw new PermanentNodeError(
          'Data Store Query requires a table name.',
          'MISSING_TABLE_NAME'
        );
      }
      const table = await client.get<{ id: string }>(
        'SELECT id FROM data_store_tables WHERE workspace_id = ? AND name = ?',
        workspaceId,
        tableName
      );
      if (!table) {
        throw new PermanentNodeError(
          `Data store table "${tableName}" was not found in this workspace.`,
          'DATA_STORE_TABLE_NOT_FOUND'
        );
      }

      // Dialect-safe filtering: SQLite (json_extract) and Postgres (->>) JSON
      // operators differ, so we fetch a bounded recent window (tables are
      // capped at DATA_STORE_ROW_CAP rows) and filter in JS instead.
      const rows = await client.all<{ id: string; data: unknown; created_at: string }>(
        'SELECT id, data, created_at FROM data_store_rows WHERE table_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
        table.id,
        DATA_STORE_SCAN_WINDOW
      );
      const rawFilter = parseJsonMaybe(config.filter);
      const filter =
        rawFilter && typeof rawFilter === 'object' && !Array.isArray(rawFilter)
          ? (rawFilter as Record<string, unknown>)
          : {};
      const parsedRows = rows.map((r) => ({
        id: String(r.id),
        data: parseJsonCol<Record<string, unknown>>(r.data, {}),
        created_at: r.created_at,
      }));
      const matching = parsedRows.filter((r) =>
        Object.entries(filter).every(([k, v]) => {
          const val = r.data[k];
          return Array.isArray(v) ? v.some((item) => item == val) : v == val;
        })
      );

      const limit = Math.min(Math.max(Number(config.limit || 50) || 50, 1), 200);
      const limited = matching.slice(0, limit);
      const finalRows =
        config.sortDesc === false ? [...limited].reverse() : limited;

      return {
        output: {
          rows: finalRows,
          count: matching.length,
        },
      };
    }

    // Control flow
    case 'if_else': {
      const rawConds = parseJsonMaybe(rawConfig.conditions);
      const conds = Array.isArray(rawConds) ? rawConds : [];
      if (conds.length === 0) {
        throw new PermanentNodeError('IF / ELSE requires at least one condition.');
      }
      const combinator = String(config.combinator || 'AND').toUpperCase();
      const evaluated = conds.map((c: Record<string, unknown>) => {
        const leftResolved = resolveValueDeep(c.left, scope).value;
        const rightResolved = resolveValueDeep(c.right, scope).value;
        const operator = String(c.operator || 'equals');
        const result = evaluateSingleCondition(leftResolved, operator, rightResolved);
        return { left: leftResolved, operator, right: rightResolved, result };
      });
      const matched =
        combinator === 'OR'
          ? evaluated.some((e) => e.result)
          : evaluated.every((e) => e.result);
      return {
        output: {
          ...(input && typeof input === 'object' && !Array.isArray(input) ? input : {}),
          matched,
          branch: matched ? 'true' : 'false',
          evaluatedConditions: evaluated,
        },
        selectedPorts: [matched ? 'true' : 'false'],
      };
    }

    case 'switch': {
      const val = resolveValueDeep(rawConfig.valueExpression, scope).value;
      let branch = 'default';
      if (val == config.case1Value && config.case1Value !== undefined && config.case1Value !== '') {
        branch = 'case_1';
      } else if (
        val == config.case2Value &&
        config.case2Value !== undefined &&
        config.case2Value !== ''
      ) {
        branch = 'case_2';
      } else if (
        val == config.case3Value &&
        config.case3Value !== undefined &&
        config.case3Value !== ''
      ) {
        branch = 'case_3';
      }
      return {
        output: {
          ...(input && typeof input === 'object' && !Array.isArray(input) ? input : {}),
          matchedBranch: branch,
          value: val,
        },
        selectedPorts: [branch],
      };
    }

    case 'filter': {
      const items = config.itemsExpression;
      if (!Array.isArray(items)) {
        throw new PermanentNodeError('Filter node expected an array from itemsExpression.');
      }
      const field = String(config.field || '');
      const op = String(config.operator || 'equals');
      const cmp = config.compareValue;
      const filtered = items.filter((item) =>
        evaluateSingleCondition(getNestedField(item, field), op, cmp)
      );
      return {
        output: {
          items: filtered,
          count: filtered.length,
          removedCount: items.length - filtered.length,
        },
      };
    }

    case 'split_batches': {
      const items = config.itemsExpression;
      if (!Array.isArray(items)) {
        throw new PermanentNodeError('Split in Batches expected an array.');
      }
      const batchSize = Math.max(1, Number(config.batchSize || 10));
      const maxBatches = Math.max(1, Number(config.maxBatches || 50));
      const batches: unknown[][] = [];
      for (let i = 0; i < items.length && batches.length < maxBatches; i += batchSize) {
        batches.push(items.slice(i, i + batchSize));
      }
      return {
        output: {
          batches,
          batchCount: batches.length,
          totalItems: items.length,
        },
      };
    }

    case 'merge': {
      const mode = String(config.mode || 'append');
      const values = Object.values(branchInputs);
      if (mode === 'pass_through') {
        return { output: values[0] ?? input ?? {} };
      }
      if (mode === 'combine_position') {
        const mergedObj: Record<string, unknown> = {};
        for (const v of values) {
          if (v && typeof v === 'object' && !Array.isArray(v)) {
            Object.assign(mergedObj, v);
          }
        }
        return { output: { merged: mergedObj, branches: values, branchCount: values.length } };
      }
      if (mode === 'combine_key') {
        const keyField = String(config.matchKey || 'id');
        const map = new Map<unknown, Record<string, unknown>>();
        for (const v of values) {
          const arr = Array.isArray(v)
            ? v
            : v && typeof v === 'object' && Array.isArray((v as Record<string, unknown>).items)
              ? ((v as Record<string, unknown>).items as unknown[])
              : [v];
          for (const item of arr) {
            if (item && typeof item === 'object') {
              const k = (item as Record<string, unknown>)[keyField];
              map.set(k, { ...(map.get(k) || {}), ...(item as Record<string, unknown>) });
            }
          }
        }
        return { output: { merged: [...map.values()], branchCount: values.length } };
      }
      // append
      return { output: { merged: values, branchCount: values.length } };
    }

    case 'wait_delay': {
      const mode = String(config.mode || 'duration');
      let targetMs = Date.now();
      if (mode === 'until_datetime' && config.resumeAt) {
        const parsed = Date.parse(String(config.resumeAt));
        if (Number.isNaN(parsed)) {
          throw new PermanentNodeError('Invalid Resume At datetime.');
        }
        targetMs = parsed;
      } else {
        const amount = Math.max(0, Number(config.amount || 0));
        const unit = String(config.unit || 'seconds');
        const mult = unit === 'hours' ? 3600_000 : unit === 'minutes' ? 60_000 : 1000;
        targetMs = Date.now() + amount * mult;
      }
      const deltaMs = targetMs - Date.now();
      if (deltaMs > 1500 && !options?.inlineShortWait) {
        throw new SuspendExecutionSignal(new Date(targetMs).toISOString(), {
          waitedUntil: new Date(targetMs).toISOString(),
          suspended: true,
        });
      }
      if (deltaMs > 0) {
        await new Promise((r) => setTimeout(r, Math.min(deltaMs, 1500)));
      }
      return {
        output: {
          ...(input && typeof input === 'object' && !Array.isArray(input) ? input : {}),
          waitedMs: Math.max(0, deltaMs),
          resumedAt: nowIso(),
        },
      };
    }

    case 'stop_error': {
      const outcome = String(config.outcome || 'success');
      const message = String(config.message || 'Workflow stopped.');
      const metadata = parseJsonMaybe(config.metadata);
      if (outcome === 'error') {
        throw new PermanentNodeError(message, 'STOP_ERROR_NODE');
      }
      return {
        output: { stopped: true, outcome: 'success', message, metadata },
        terminateSuccess: true,
      };
    }

    // ==================== 20 DATA TRANSFORMATION NODES ====================
    case 'set_fields': {
      const keep = config.keepInputFields !== false;
      const fields = parseJsonMaybe(config.fields);
      const base =
        keep && input && typeof input === 'object' && !Array.isArray(input)
          ? { ...(input as Record<string, unknown>) }
          : {};
      return {
        output: {
          ...base,
          ...(fields && typeof fields === 'object' && !Array.isArray(fields)
            ? (fields as Record<string, unknown>)
            : {}),
        },
      };
    }
    case 'edit_fields': {
      const updates = parseJsonMaybe(config.updates);
      const base =
        input && typeof input === 'object' && !Array.isArray(input)
          ? { ...(input as Record<string, unknown>) }
          : {};
      return {
        output: {
          ...base,
          ...(updates && typeof updates === 'object' && !Array.isArray(updates)
            ? (updates as Record<string, unknown>)
            : {}),
        },
      };
    }
    case 'rename_fields': {
      const mapping = (parseJsonMaybe(config.mapping) || {}) as Record<string, string>;
      const base =
        input && typeof input === 'object' && !Array.isArray(input)
          ? { ...(input as Record<string, unknown>) }
          : {};
      for (const [oldKey, newKey] of Object.entries(mapping)) {
        if (oldKey in base) {
          base[newKey] = base[oldKey];
          delete base[oldKey];
        }
      }
      return { output: base };
    }
    case 'remove_fields': {
      const list = String(config.fields || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const base =
        input && typeof input === 'object' && !Array.isArray(input)
          ? { ...(input as Record<string, unknown>) }
          : {};
      for (const f of list) {
        delete base[f];
      }
      return { output: base };
    }
    case 'json_parse': {
      const raw = config.source;
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      return { output: parsed };
    }
    case 'json_create': {
      const json = JSON.stringify(config.source ?? input, null, config.pretty ? 2 : undefined);
      return { output: { json } };
    }
    case 'csv_parse': {
      const text = String(config.csvText || '');
      const delim = String(config.delimiter || ',');
      const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
      if (lines.length === 0) return { output: { rows: [], rowCount: 0 } };
      const hasHeader = config.hasHeader !== false;
      const headers = hasHeader
        ? parseCsvLine(lines[0], delim)
        : parseCsvLine(lines[0], delim).map((_, i) => `col_${i + 1}`);
      const dataLines = hasHeader ? lines.slice(1) : lines;
      const rows = dataLines.map((line) => {
        const vals = parseCsvLine(line, delim);
        const obj: Record<string, string> = {};
        headers.forEach((h, idx) => {
          obj[h] = vals[idx] ?? '';
        });
        return obj;
      });
      return { output: { rows, rowCount: rows.length } };
    }
    case 'csv_generate': {
      const rows = Array.isArray(config.rowsExpression) ? config.rowsExpression : [];
      const delim = String(config.delimiter || ',');
      if (rows.length === 0) return { output: { csv: '', rowCount: 0 } };
      const keys = Object.keys(rows[0] as Record<string, unknown>);
      const lines = [
        keys.join(delim),
        ...rows.map((r) =>
          keys
            .map((k) => {
              const s = String((r as Record<string, unknown>)[k] ?? '');
              return s.includes(delim) || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
            })
            .join(delim)
        ),
      ];
      return { output: { csv: lines.join('\n'), rowCount: rows.length } };
    }
    case 'text_formatter': {
      const txt = String(config.text ?? '');
      const op = String(config.operation || 'trim');
      let result = txt;
      if (op === 'trim') result = txt.trim();
      else if (op === 'upper') result = txt.toUpperCase();
      else if (op === 'lower') result = txt.toLowerCase();
      else if (op === 'title') {
        result = txt.replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
      } else if (op === 'slug') {
        result = txt
          .toLowerCase()
          .trim()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '');
      }
      return { output: { result } };
    }
    case 'replace_text': {
      const txt = String(config.text ?? '');
      const find = String(config.find ?? '');
      const rep = String(config.replaceWith ?? '');
      return { output: { result: find ? txt.split(find).join(rep) : txt } };
    }
    case 'split_text': {
      const items = String(config.text ?? '').split(String(config.delimiter ?? ','));
      return { output: { items, count: items.length } };
    }
    case 'join_text': {
      const items = Array.isArray(config.items) ? config.items : [config.items];
      return { output: { result: items.join(String(config.separator ?? ', ')) } };
    }
    case 'array_aggregator': {
      const items = Array.isArray(config.items) ? config.items : [];
      const op = String(config.operation || 'count');
      const field = String(config.field || '');
      if (op === 'count') return { output: { result: items.length, count: items.length } };
      if (op === 'pluck') {
        const plucked = items.map((it) => getNestedField(it, field));
        return { output: { result: plucked, count: plucked.length } };
      }
      const nums = items
        .map((it) => Number(field ? getNestedField(it, field) : it))
        .filter((n) => !Number.isNaN(n));
      if (op === 'sum') {
        return { output: { result: nums.reduce((a, b) => a + b, 0), count: nums.length } };
      }
      if (op === 'avg') {
        return {
          output: {
            result: nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0,
            count: nums.length,
          },
        };
      }
      if (op === 'min') {
        return { output: { result: nums.length ? Math.min(...nums) : null, count: nums.length } };
      }
      return { output: { result: nums.length ? Math.max(...nums) : null, count: nums.length } };
    }
    case 'object_aggregator': {
      const items = Array.isArray(config.items) ? config.items : [];
      const keyField = String(config.groupByField || 'category');
      const groups: Record<string, unknown[]> = {};
      for (const item of items) {
        const key = String(getNestedField(item, keyField) ?? 'other');
        if (!groups[key]) groups[key] = [];
        groups[key].push(item);
      }
      return { output: { groups, groupCount: Object.keys(groups).length } };
    }
    case 'date_formatter': {
      const d = new Date(String(config.dateValue || nowIso()));
      if (Number.isNaN(d.getTime())) throw new PermanentNodeError('Invalid date input.');
      const fmt = String(config.format || 'YYYY-MM-DD');
      const tz = String(config.timezone || 'UTC');
      let formatted = d.toISOString();
      if (fmt === 'epoch_ms') return { output: { formatted: d.getTime() } };
      if (fmt === 'YYYY-MM-DD') {
        formatted = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
      } else if (fmt === 'DD/MM/YYYY') {
        formatted = new Intl.DateTimeFormat('en-GB', { timeZone: tz }).format(d);
      } else if (fmt === 'readable') {
        formatted = new Intl.DateTimeFormat('en-US', {
          timeZone: tz,
          dateStyle: 'medium',
        }).format(d);
      }
      return { output: { formatted } };
    }
    case 'date_difference': {
      const start = Date.parse(String(config.startDate || ''));
      const end = Date.parse(String(config.endDate || nowIso()));
      if (Number.isNaN(start) || Number.isNaN(end)) {
        throw new PermanentNodeError('Invalid startDate or endDate.');
      }
      const diffMs = end - start;
      const unit = String(config.unit || 'days');
      const div =
        unit === 'seconds' ? 1000 : unit === 'minutes' ? 60_000 : unit === 'hours' ? 3600_000 : 86400_000;
      return { output: { difference: Number((diffMs / div).toFixed(4)), unit } };
    }
    case 'math_operations': {
      const a = Number(config.a);
      const b = Number(config.b);
      if (Number.isNaN(a) || Number.isNaN(b)) {
        throw new PermanentNodeError('Math Operations requires numeric operands.');
      }
      const op = String(config.operation || 'add');
      let result = a + b;
      if (op === 'subtract') result = a - b;
      else if (op === 'multiply') result = a * b;
      else if (op === 'divide') {
        if (b === 0) throw new PermanentNodeError('Division by zero is not allowed.');
        result = a / b;
      } else if (op === 'percent') result = (a * b) / 100;
      return { output: { result } };
    }
    case 'type_conversion': {
      const v = config.value;
      const t = String(config.targetType || 'string');
      let result: unknown = v;
      if (t === 'number') {
        result = Number(v);
        if (Number.isNaN(result)) throw new PermanentNodeError(`Cannot convert "${v}" to number.`);
      } else if (t === 'string') {
        result = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
      } else if (t === 'boolean') {
        result = v === 'false' || v === '0' ? false : Boolean(v);
      } else if (t === 'json') {
        result = typeof v === 'string' ? JSON.parse(v) : v;
      }
      return { output: { result, type: t } };
    }
    case 'sort_array': {
      const items = Array.isArray(config.items) ? [...config.items] : [];
      const field = String(config.field || '').trim();
      const dir = String(config.direction || 'asc') === 'desc' ? -1 : 1;
      items.sort((x, y) => {
        const vx = field ? getNestedField(x, field) : x;
        const vy = field ? getNestedField(y, field) : y;
        if (typeof vx === 'number' && typeof vy === 'number') return (vx - vy) * dir;
        return String(vx ?? '').localeCompare(String(vy ?? '')) * dir;
      });
      return { output: { items, count: items.length } };
    }
    case 'remove_duplicates': {
      const items = Array.isArray(config.items) ? config.items : [];
      const keyField = String(config.uniqueKey || '').trim();
      const seen = new Set<string>();
      const unique: unknown[] = [];
      for (const item of items) {
        const key = keyField
          ? JSON.stringify(getNestedField(item, keyField))
          : JSON.stringify(item);
        if (!seen.has(key)) {
          seen.add(key);
          unique.push(item);
        }
      }
      return {
        output: {
          items: unique,
          count: unique.length,
          duplicatesRemoved: items.length - unique.length,
        },
      };
    }

    // ==================== INTEGRATIONS ====================
    case 'resend_email':
      return { output: await executeResendNode(client as never, workspaceId, config) };
    case 'supabase_query':
      return { output: await executeSupabaseNode(client as never, workspaceId, config) };
    case 'slack_message':
      return { output: await executeSlackNode(client as never, workspaceId, config) };
    case 'discord_message':
      return { output: await executeDiscordNode(client as never, workspaceId, config) };
    case 'google_sheets':
    case 'gmail_action':
      return { output: await executeGoogleNode(client as never, workspaceId, nodeType, config) };
    case 'microsoft_outlook':
    case 'microsoft_excel':
    case 'microsoft_sharepoint':
      return { output: await executeMicrosoftNode(client as never, workspaceId, nodeType, config) };

    default:
      throw new PermanentNodeError(`Unsupported node type "${nodeType}".`);
  }
}

// ---------------------------------------------------------------------------
// Workflow execution engine
// ---------------------------------------------------------------------------

interface WaveResult {
  node: WorkflowNode;
  res: NodeRunResult | null;
  suspended: SuspendExecutionSignal | null;
  gate: GateSuspendSignal | null;
}

export async function runWorkflowExecution(
  db: DbClient | DatabaseSync,
  params: {
    executionId?: string;
    workspaceId: string;
    workflowId: string;
    workflowVersionId: string;
    graph: WorkflowGraph;
    triggerType: string;
    triggerData: unknown;
    timezone?: string;
    existingNodeOutputs?: Record<string, unknown>;
    existingSkippedNodes?: string[];
    startFromNodeId?: string;
    retryDelayBaseMs?: number;
    /** F04 — set on sub-workflow child executions. */
    parentExecutionId?: string;
  }
): Promise<ExecutionRecord> {
  const client = toDbClient(db);
  const executionId = params.executionId || newId();
  const startedAt = nowIso();
  const startedMs = Date.now();
  const retryBaseMs = params.retryDelayBaseMs ?? 300;

  // F08 — workflows in the trash never run.
  const wfRow = await client.get<Record<string, unknown>>(
    'SELECT * FROM workflows WHERE id = ? AND workspace_id = ?',
    params.workflowId,
    params.workspaceId
  );
  if (!wfRow) {
    throw new Error('Workflow not found.');
  }
  if (wfRow.deleted_at !== null && wfRow.deleted_at !== undefined) {
    throw new Error('Workflow is in trash');
  }
  const workflowName = String(wfRow.name || params.workflowId);

  const existingRow = await client.get<{ id: string }>(
    'SELECT id FROM executions WHERE id = ?',
    executionId
  );

  // F09 — per-workflow concurrency limit + overflow policy. The columns are
  // read via `SELECT *`, so pre-0002 local schemas simply run unlimited.
  const rawMaxConcurrent = wfRow.max_concurrent_runs;
  const maxConcurrent =
    rawMaxConcurrent === null || rawMaxConcurrent === undefined || rawMaxConcurrent === ''
      ? null
      : Math.max(1, Number(rawMaxConcurrent) || 1);
  const overflowPolicy = String(wfRow.overflow_policy || 'queue') === 'reject' ? 'reject' : 'queue';

  if (maxConcurrent !== null) {
    const activeRows = await client.all<{ id: string; status: string; checkpoint_state: unknown }>(
      `SELECT id, status, checkpoint_state FROM executions
       WHERE workflow_id = ? AND workspace_id = ? AND status IN ('queued', 'running', 'waiting')`,
      params.workflowId,
      params.workspaceId
    );
    // Running + waiting executions always count; 'queued' rows count only when
    // they are NOT parked in the concurrency queue themselves.
    const activeCount = activeRows.filter((r) => {
      if (existingRow && r.id === executionId) return false;
      if (r.status !== 'queued') return true;
      const cp = parseJsonCol<{ type?: string }>(r.checkpoint_state, {});
      return cp?.type !== 'concurrency_queue';
    }).length;

    if (activeCount >= maxConcurrent) {
      if (existingRow || overflowPolicy === 'reject') {
        // Resumed/retried/queue-started executions cannot be re-queued; the
        // route surfaces this as HTTP 429.
        throw new WorkflowConcurrencyError();
      }
      // overflow_policy = 'queue': park the execution; the dispatcher pass
      // starts it as soon as the workflow has capacity again.
      await client.run(
        `INSERT INTO executions (id, workspace_id, workflow_id, workflow_version_id, trigger_type, trigger_data, status, checkpoint_state, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
        executionId,
        params.workspaceId,
        params.workflowId,
        params.workflowVersionId,
        params.triggerType,
        JSON.stringify(redactSecrets(params.triggerData ?? {})),
        JSON.stringify({ type: 'concurrency_queue' }),
        startedAt
      );
      await logExecutionEvent(
        client,
        executionId,
        params.workspaceId,
        params.workflowId,
        'queued',
        params.triggerType,
        null,
        'info',
        'execution_queued',
        `Workflow concurrency limit (${maxConcurrent}) reached; execution queued.`
      );
      executionEventBus.emitStatus({
        workspaceId: params.workspaceId,
        workflowId: params.workflowId,
        executionId,
        status: 'queued',
        triggerType: params.triggerType,
      });
      const queuedDetail = await getExecutionDetail(client, params.workspaceId, executionId);
      return queuedDetail!;
    }
  }

  // Validate graph before executing
  const connRows = await client.all<{ id: string }>(
    'SELECT id FROM connections WHERE workspace_id = ?',
    params.workspaceId
  );
  const validation = validateWorkflowGraph(params.graph, {
    availableConnectionIds: new Set(connRows.map((c) => c.id)),
  });

  if (!validation.valid) {
    const errMsg = validation.errors.map((e) => e.message).join(' ');
    const errorPayload = JSON.stringify({
      message: `Graph validation failed: ${errMsg}`,
      code: 'VALIDATION_FAILED',
    });
    if (!existingRow) {
      await client.run(
        `INSERT INTO executions (id, workspace_id, workflow_id, workflow_version_id, trigger_type, trigger_data, status, started_at, finished_at, duration_ms, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'failed', ?, ?, 0, ?, ?)`,
        executionId,
        params.workspaceId,
        params.workflowId,
        params.workflowVersionId,
        params.triggerType,
        JSON.stringify(redactSecrets(params.triggerData ?? {})),
        startedAt,
        startedAt,
        errorPayload,
        startedAt
      );
    } else {
      await client.run(
        `UPDATE executions SET status = 'failed', started_at = COALESCE(started_at, ?), finished_at = ?, duration_ms = 0, error = ?, resume_at = NULL, checkpoint_state = NULL WHERE id = ?`,
        startedAt,
        startedAt,
        errorPayload,
        executionId
      );
    }
    await logExecutionEvent(
      client,
      executionId,
      params.workspaceId,
      params.workflowId,
      'failed',
      params.triggerType,
      null,
      'error',
      'validation_failed',
      errMsg
    );
    executionEventBus.emitStatus({
      workspaceId: params.workspaceId,
      workflowId: params.workflowId,
      executionId,
      status: 'failed',
      triggerType: params.triggerType,
      durationMs: 0,
      finishedAt: startedAt,
    });
    const failedDetail = await getExecutionDetail(client, params.workspaceId, executionId);
    return failedDetail!;
  }

  if (!existingRow) {
    if (params.parentExecutionId) {
      await client.run(
        `INSERT INTO executions (id, workspace_id, workflow_id, workflow_version_id, parent_execution_id, trigger_type, trigger_data, status, started_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
        executionId,
        params.workspaceId,
        params.workflowId,
        params.workflowVersionId,
        params.parentExecutionId,
        params.triggerType,
        JSON.stringify(redactSecrets(params.triggerData ?? {})),
        startedAt,
        startedAt
      );
    } else {
      await client.run(
        `INSERT INTO executions (id, workspace_id, workflow_id, workflow_version_id, trigger_type, trigger_data, status, started_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
        executionId,
        params.workspaceId,
        params.workflowId,
        params.workflowVersionId,
        params.triggerType,
        JSON.stringify(redactSecrets(params.triggerData ?? {})),
        startedAt,
        startedAt
      );
    }
  } else {
    await client.run(
      `UPDATE executions SET status = 'running', started_at = COALESCE(started_at, ?), resume_at = NULL, error = NULL, checkpoint_state = NULL WHERE id = ?`,
      startedAt,
      executionId
    );
  }

  executionEventBus.emitStatus({
    workspaceId: params.workspaceId,
    workflowId: params.workflowId,
    executionId,
    status: 'running',
    triggerType: params.triggerType,
  });

  await logExecutionEvent(
    client,
    executionId,
    params.workspaceId,
    params.workflowId,
    'running',
    params.triggerType,
    null,
    'info',
    'execution_started',
    `Execution started via ${params.triggerType}.`
  );

  // F05 — decrypt workspace environment variables once per execution; they are
  // exposed to expressions as {{env.NAME}}. Missing table (pre-0002 local
  // schema) simply yields an empty env map.
  const envMap: Record<string, unknown> = {};
  try {
    const varRows = await client.all<{ name: string; encrypted_value: string }>(
      'SELECT name, encrypted_value FROM workspace_variables WHERE workspace_id = ?',
      params.workspaceId
    );
    for (const v of varRows) {
      try {
        const decrypted = decryptCredentialPayload(String(v.encrypted_value));
        envMap[v.name] = decrypted.value !== undefined ? decrypted.value : decrypted;
      } catch {
        // Skip variables that cannot be decrypted with the current key.
      }
    }
  } catch {
    // workspace_variables table not present on legacy schemas — env stays empty.
  }

  const nodeMap = new Map<string, WorkflowNode>(params.graph.nodes.map((n) => [n.id, n]));
  const incomingMap = new Map<string, WorkflowEdge[]>();
  const outgoingMap = new Map<string, WorkflowEdge[]>();
  for (const n of params.graph.nodes) {
    incomingMap.set(n.id, []);
    outgoingMap.set(n.id, []);
  }
  for (const e of params.graph.edges) {
    incomingMap.get(e.target)?.push(e);
    outgoingMap.get(e.source)?.push(e);
  }

  const ctx: ExecutionContext = {
    executionId,
    workflowId: params.workflowId,
    workflowVersionId: params.workflowVersionId,
    workspaceId: params.workspaceId,
    trigger: params.triggerData ?? {},
    variables: { ...(params.graph.variables || {}) },
    nodeOutputs: { ...(params.existingNodeOutputs || {}) },
    env: envMap,
    currentNodeId: '',
    startedAt,
    timezone: params.timezone || 'UTC',
  };

  const completed = new Set<string>(Object.keys(ctx.nodeOutputs));
  const skipped = new Set<string>(params.existingSkippedNodes || []);
  const activeEdges = new Set<string>();
  const disabledEdges = new Set<string>();

  // Reconstruct active/disabled edges for resumed or retried executions
  for (const edge of params.graph.edges) {
    if (completed.has(edge.source)) {
      const srcOut = ctx.nodeOutputs[edge.source] as Record<string, unknown> | undefined;
      const srcNode = nodeMap.get(edge.source);
      const srcType = srcNode?.data?.nodeType || srcNode?.type;
      if (srcType === 'if_else' && srcOut?.branch) {
        if (edge.sourceHandle === srcOut.branch) activeEdges.add(edge.id);
        else disabledEdges.add(edge.id);
      } else if (srcType === 'switch' && srcOut?.matchedBranch) {
        if (edge.sourceHandle === srcOut.matchedBranch) activeEdges.add(edge.id);
        else disabledEdges.add(edge.id);
      } else if (srcType === 'loop' && edge.sourceHandle === 'loop_body') {
        disabledEdges.add(edge.id);
      } else {
        activeEdges.add(edge.id);
      }
    }
  }

  let nodeOpsCount = 0;

  async function runLoopSubgraph(loopNode: WorkflowNode, items: unknown[]) {
    const bodyEdges = (outgoingMap.get(loopNode.id) || []).filter(
      (e) => e.sourceHandle === 'loop_body'
    );
    // Mark loop_body edges disabled for the main DAG pass so they don't re-run outside loop
    for (const be of bodyEdges) disabledEdges.add(be.id);

    const maxIter = Math.max(1, Number(loopNode.data?.config?.maxIterations || 100));
    const continueOnError = Boolean(loopNode.data?.config?.continueOnError);
    const bounded = items.slice(0, maxIter);
    const results: unknown[] = [];

    for (let idx = 0; idx < bounded.length; idx++) {
      // Check cancellation
      const statusRow = await client.get<{ status: string }>(
        'SELECT status FROM executions WHERE id = ?',
        executionId
      );
      if (statusRow?.status === 'cancelled') throw new ExecutionCancelledError();

      const item = bounded[idx];
      ctx.loop = { item, index: idx, total: bounded.length };
      const currentPayload: unknown = item;

      for (const edge of bodyEdges) {
        const targetNode = nodeMap.get(edge.target);
        if (!targetNode) continue;
        try {
          const stepRes = await executeNodeWithRetry(targetNode, currentPayload, {});
          results.push(stepRes.output);
          completed.add(targetNode.id);
          ctx.nodeOutputs[targetNode.id] = stepRes.output;
          // Disable downstream edges inside loop body from global DAG pass
          for (const outE of outgoingMap.get(targetNode.id) || []) {
            disabledEdges.add(outE.id);
          }
        } catch (err) {
          if (!continueOnError) throw err;
          results.push({ error: err instanceof Error ? err.message : 'Item failed', index: idx });
        }
      }
    }
    ctx.loop = undefined;
    return { totalIterations: bounded.length, results };
  }

  async function executeNodeWithRetry(
    node: WorkflowNode,
    input: unknown,
    branchInputs: Record<string, unknown>
  ): Promise<NodeRunResult> {
    const nodeType = node.data?.nodeType || node.type;
    const nodeLabel = node.data?.label || nodeType;
    const maxRetries =
      nodeType === 'http_request'
        ? Math.min(Math.max(Number(node.data?.config?.maxRetries ?? 1), 0), 5)
        : 0;

    let attempt = 0;
    while (true) {
      attempt++;
      const statusRow = await client.get<{ status: string }>(
        'SELECT status FROM executions WHERE id = ?',
        executionId
      );
      if (statusRow?.status === 'cancelled') {
        throw new ExecutionCancelledError();
      }

      const stepId = newId();
      const stepStart = nowIso();
      const stepStartMs = Date.now();
      await client.run(
        `INSERT INTO execution_steps (id, execution_id, workspace_id, node_id, node_type, node_label, status, input_data, attempt_number, started_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)`,
        stepId,
        executionId,
        params.workspaceId,
        node.id,
        nodeType,
        nodeLabel,
        JSON.stringify(redactSecrets(input ?? {})),
        attempt,
        stepStart,
        stepStart
      );

      const scope: ExpressionScope = {
        trigger: ctx.trigger,
        input,
        prev: input,
        nodes: ctx.nodeOutputs,
        loop: ctx.loop,
        vars: ctx.variables,
        env: ctx.env,
      };

      try {
        ctx.currentNodeId = node.id;
        let res: NodeRunResult;

        if (nodeType === 'loop') {
          const itemsExpr = node.data?.config?.itemsExpression ?? '{{input.items}}';
          const resolvedItems = resolveTemplateString(String(itemsExpr), scope).value;
          const arr = Array.isArray(resolvedItems) ? resolvedItems : [];
          const loopOut = await runLoopSubgraph(node, arr);
          res = { output: loopOut, selectedPorts: ['out'] };
        } else {
          res = await executeSingleNode(
            db,
            node,
            input,
            branchInputs,
            scope,
            params.workspaceId,
            {
              inlineShortWait: false,
              execution: {
                executionId,
                workflowId: params.workflowId,
                workflowVersionId: params.workflowVersionId,
                triggerType: params.triggerType,
                timezone: ctx.timezone,
              },
            }
          );
        }

        const stepEnd = nowIso();
        const dur = Date.now() - stepStartMs;
        nodeOpsCount++;
        await client.run(
          `UPDATE execution_steps SET status = 'succeeded', output_data = ?, finished_at = ?, duration_ms = ? WHERE id = ?`,
          JSON.stringify(redactSecrets(res.output ?? {})),
          stepEnd,
          dur,
          stepId
        );

        await logExecutionEvent(
          client,
          executionId,
          params.workspaceId,
          params.workflowId,
          'running',
          params.triggerType,
          node.id,
          'info',
          'node_succeeded',
          `Node "${nodeLabel}" succeeded in ${dur}ms.`
        );
        return res;
      } catch (err) {
        if (err instanceof SuspendExecutionSignal || err instanceof GateSuspendSignal) {
          const dur = Date.now() - stepStartMs;
          const suspendOutput = (err as SuspendExecutionSignal | GateSuspendSignal).nodeOutput;
          await client.run(
            `UPDATE execution_steps SET status = 'waiting', output_data = ?, finished_at = ?, duration_ms = ? WHERE id = ?`,
            JSON.stringify(suspendOutput),
            nowIso(),
            dur,
            stepId
          );
          throw err;
        }

        const dur = Date.now() - stepStartMs;
        const msg = err instanceof Error ? err.message : 'Node execution failed.';
        const code =
          err instanceof ConfigurationRequiredError
            ? err.code
            : err instanceof PermanentNodeError
              ? err.code
              : 'NODE_EXECUTION_ERROR';

        await client.run(
          `UPDATE execution_steps SET status = 'failed', finished_at = ?, duration_ms = ?, error = ? WHERE id = ?`,
          nowIso(),
          dur,
          JSON.stringify({ message: msg, code }),
          stepId
        );

        const isPermanent =
          err instanceof PermanentNodeError ||
          err instanceof ConfigurationRequiredError ||
          err instanceof ExecutionCancelledError;

        if (!isPermanent && attempt <= maxRetries) {
          const retryAfter = (err as Error & { retryAfterSec?: number }).retryAfterSec;
          const backoffMs = retryAfter
            ? retryAfter * 1000
            : retryBaseMs * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 100);
          await logExecutionEvent(
            client,
            executionId,
            params.workspaceId,
            params.workflowId,
            'running',
            params.triggerType,
            node.id,
            'warn',
            'node_retry',
            `Node "${nodeLabel}" failed (${msg}). Retrying attempt ${attempt + 1} in ${backoffMs}ms.`
          );
          await new Promise((r) => setTimeout(r, Math.min(backoffMs, 5000)));
          continue;
        }

        await logExecutionEvent(
          client,
          executionId,
          params.workspaceId,
          params.workflowId,
          'running',
          params.triggerType,
          node.id,
          'error',
          'node_failed',
          `Node "${nodeLabel}" failed: ${msg}`
        );
        throw err;
      }
    }
  }

  try {
    // Process wave by wave until all reachable nodes complete, skip, suspend, or terminate
    let terminateEarly = false;
    while (!terminateEarly) {
      const statusRow = await client.get<{ status: string }>(
        'SELECT status FROM executions WHERE id = ?',
        executionId
      );
      if (statusRow?.status === 'cancelled') {
        throw new ExecutionCancelledError();
      }

      const readyNodes: WorkflowNode[] = [];
      let progressedSkip = false;

      for (const node of params.graph.nodes) {
        if (completed.has(node.id) || skipped.has(node.id)) continue;

        const inEdges = incomingMap.get(node.id) || [];
        if (inEdges.length === 0) {
          // Trigger node: only execute the invoking trigger if multiple exist, or all triggers if none skipped
          const isTrigger = node.type === 'trigger' || (node.data?.nodeType || '').endsWith('_trigger');
          if (isTrigger || params.startFromNodeId === node.id) {
            readyNodes.push(node);
          } else {
            skipped.add(node.id);
            progressedSkip = true;
          }
          continue;
        }

        // Check if all incoming edges are resolved (source completed or skipped, and edge active or disabled)
        const allIncomingResolved = inEdges.every(
          (e) =>
            (completed.has(e.source) && (activeEdges.has(e.id) || disabledEdges.has(e.id))) ||
            skipped.has(e.source)
        );
        if (!allIncomingResolved) continue;

        const activeIncoming = inEdges.filter((e) => activeEdges.has(e.id) && completed.has(e.source));
        if (activeIncoming.length === 0) {
          // All incoming branches were skipped/disabled
          skipped.add(node.id);
          for (const outE of outgoingMap.get(node.id) || []) {
            disabledEdges.add(outE.id);
          }
          await client.run(
            `INSERT INTO execution_steps (id, execution_id, workspace_id, node_id, node_type, node_label, status, attempt_number, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'skipped', 1, ?)`,
            newId(),
            executionId,
            params.workspaceId,
            node.id,
            node.data?.nodeType || node.type,
            node.data?.label || node.id,
            nowIso()
          );
          progressedSkip = true;
          continue;
        }

        readyNodes.push(node);
      }

      if (readyNodes.length === 0) {
        if (progressedSkip) continue;
        break;
      }

      // Controlled parallel execution of ready nodes in this wave
      const waveResults = await Promise.all(
        readyNodes.map(async (node): Promise<WaveResult> => {
          const inEdges = incomingMap.get(node.id) || [];
          const activeIncoming = inEdges.filter(
            (e) => activeEdges.has(e.id) && completed.has(e.source)
          );
          const branchInputs: Record<string, unknown> = {};
          for (const e of activeIncoming) {
            branchInputs[e.source] = ctx.nodeOutputs[e.source];
          }
          const primaryInput =
            activeIncoming.length > 0
              ? ctx.nodeOutputs[activeIncoming[0].source]
              : ctx.trigger;

          try {
            const res = await executeNodeWithRetry(node, primaryInput, branchInputs);
            return { node, res, suspended: null, gate: null };
          } catch (err) {
            if (err instanceof SuspendExecutionSignal) {
              return { node, res: null, suspended: err, gate: null };
            }
            if (err instanceof GateSuspendSignal) {
              return { node, res: null, suspended: null, gate: err };
            }
            throw err;
          }
        })
      );

      for (const { node, res, suspended, gate } of waveResults) {
        // F03 — approval gate: park the execution for a manual decision.
        if (gate) {
          completed.add(node.id);
          ctx.nodeOutputs[node.id] = gate.nodeOutput;
          for (const outE of outgoingMap.get(node.id) || []) {
            activeEdges.add(outE.id);
          }
          const checkpoint = {
            type: 'approval_gate',
            gateId: gate.gateId,
            gateNodeId: gate.gateNodeId,
            nodeOutputs: ctx.nodeOutputs,
            skippedNodes: [...skipped],
          };
          await client.run(
            `UPDATE executions SET status = 'waiting', resume_at = NULL, checkpoint_state = ? WHERE id = ?`,
            JSON.stringify(checkpoint),
            executionId
          );
          const nodeLabel = node.data?.label || gate.gateNodeId;
          await logExecutionEvent(
            client,
            executionId,
            params.workspaceId,
            params.workflowId,
            'waiting',
            params.triggerType,
            node.id,
            'info',
            'gate_pending',
            `Execution parked at approval gate "${nodeLabel}"; awaiting decision from ${gate.approverEmail}.`,
            { gateId: gate.gateId, approverEmail: gate.approverEmail }
          );
          executionEventBus.emitStatus({
            workspaceId: params.workspaceId,
            workflowId: params.workflowId,
            executionId,
            status: 'waiting',
            triggerType: params.triggerType,
          });
          await incrementWorkspaceUsage(client, params.workspaceId, 0, nodeOpsCount);

          // F07 — in-app notification (best effort; table ships with 0002).
          try {
            await createInAppNotification(
              client,
              params.workspaceId,
              'gate_pending',
              `Approval needed: ${workflowName}`,
              `Workflow "${workflowName}" is waiting for your approval at "${nodeLabel}".`,
              `#/executions/${executionId}`
            );
          } catch {
            // in_app_notifications table not present on legacy schemas.
          }

          // Approval email — the raw token exists ONLY in these links.
          try {
            const appUrl = process.env.APP_URL?.trim() || 'http://localhost:3000';
            await sendGateDecisionEmail({
              to: gate.approverEmail,
              workflowName,
              nodeName: String(nodeLabel),
              approveUrl: `${appUrl}/#/gate/${gate.rawToken}?action=approve`,
              rejectUrl: `${appUrl}/#/gate/${gate.rawToken}?action=reject`,
              note: gate.note,
              db: client,
              workspaceId: params.workspaceId,
            });
          } catch (err) {
            await logExecutionEvent(
              client,
              executionId,
              params.workspaceId,
              params.workflowId,
              'waiting',
              params.triggerType,
              node.id,
              'warn',
              'gate_email_failed',
              `Approval email to ${gate.approverEmail} could not be sent: ${err instanceof Error ? err.message : 'unknown error'}`
            ).catch(() => undefined);
          }

          const gateDetail = await getExecutionDetail(client, params.workspaceId, executionId);
          return gateDetail!;
        }

        if (suspended) {
          completed.add(node.id);
          ctx.nodeOutputs[node.id] = suspended.nodeOutput;
          for (const outE of outgoingMap.get(node.id) || []) {
            activeEdges.add(outE.id);
          }
          const checkpoint = {
            nodeOutputs: ctx.nodeOutputs,
            skippedNodes: [...skipped],
          };
          await client.run(
            `UPDATE executions SET status = 'waiting', resume_at = ?, checkpoint_state = ? WHERE id = ?`,
            suspended.resumeAt,
            JSON.stringify(checkpoint),
            executionId
          );
          await logExecutionEvent(
            client,
            executionId,
            params.workspaceId,
            params.workflowId,
            'waiting',
            params.triggerType,
            node.id,
            'info',
            'execution_waiting',
            `Execution durably suspended until ${suspended.resumeAt}.`
          );
          executionEventBus.emitStatus({
            workspaceId: params.workspaceId,
            workflowId: params.workflowId,
            executionId,
            status: 'waiting',
            triggerType: params.triggerType,
          });
          await incrementWorkspaceUsage(client, params.workspaceId, 0, nodeOpsCount);
          const waitingDetail = await getExecutionDetail(client, params.workspaceId, executionId);
          return waitingDetail!;
        }

        if (!res) continue;
        completed.add(node.id);
        ctx.nodeOutputs[node.id] = res.output;

        const outEdges = outgoingMap.get(node.id) || [];
        for (const outE of outEdges) {
          if (res.selectedPorts) {
            if (outE.sourceHandle && res.selectedPorts.includes(outE.sourceHandle)) {
              activeEdges.add(outE.id);
            } else {
              disabledEdges.add(outE.id);
            }
          } else {
            activeEdges.add(outE.id);
          }
        }

        if (res.terminateSuccess) {
          terminateEarly = true;
        }
      }
    }

    const finishedAt = nowIso();
    const totalDuration = Date.now() - startedMs;
    await client.run(
      `UPDATE executions SET status = 'succeeded', finished_at = ?, duration_ms = ?, checkpoint_state = NULL WHERE id = ?`,
      finishedAt,
      totalDuration,
      executionId
    );

    await logExecutionEvent(
      client,
      executionId,
      params.workspaceId,
      params.workflowId,
      'succeeded',
      params.triggerType,
      null,
      'info',
      'execution_succeeded',
      `Execution completed successfully in ${totalDuration}ms.`
    );
    executionEventBus.emitStatus({
      workspaceId: params.workspaceId,
      workflowId: params.workflowId,
      executionId,
      status: 'succeeded',
      triggerType: params.triggerType,
      durationMs: totalDuration,
      finishedAt,
    });
    await incrementWorkspaceUsage(client, params.workspaceId, existingRow ? 0 : 1, nodeOpsCount);

    // F07 — in-app notification for every successful execution (best effort).
    try {
      await createInAppNotification(
        client,
        params.workspaceId,
        'execution_succeeded',
        `Workflow succeeded: ${workflowName}`,
        `Execution ${executionId} completed in ${totalDuration}ms.`,
        `#/executions/${executionId}`
      );
    } catch {
      // in_app_notifications table not present on legacy schemas.
    }

    if (params.graph.settings?.notifyOnSuccess) {
      await sendWorkspaceNotification(client, {
        workspaceId: params.workspaceId,
        notificationType: 'execution_succeeded',
        subject: `Flow Studio: Workflow execution succeeded`,
        htmlBody: `<p>Execution <code>${executionId}</code> completed in ${totalDuration}ms.</p>`,
        textBody: `Execution ${executionId} completed in ${totalDuration}ms.`,
      });
    }
  } catch (err) {
    if (err instanceof ExecutionCancelledError) {
      const finishedAt = nowIso();
      const totalDuration = Date.now() - startedMs;
      await client.run(
        `UPDATE executions SET status = 'cancelled', finished_at = ?, duration_ms = ? WHERE id = ?`,
        finishedAt,
        totalDuration,
        executionId
      );
      await logExecutionEvent(
        client,
        executionId,
        params.workspaceId,
        params.workflowId,
        'cancelled',
        params.triggerType,
        null,
        'warn',
        'execution_cancelled',
        'Execution cancelled by user.'
      );
      executionEventBus.emitStatus({
        workspaceId: params.workspaceId,
        workflowId: params.workflowId,
        executionId,
        status: 'cancelled',
        triggerType: params.triggerType,
        durationMs: totalDuration,
        finishedAt,
      });
      const cancelledDetail = await getExecutionDetail(client, params.workspaceId, executionId);
      return cancelledDetail!;
    }

    const finishedAt = nowIso();
    const totalDuration = Date.now() - startedMs;
    const message = err instanceof Error ? err.message : 'Execution failed.';
    const errorPayload = { message, nodeId: ctx.currentNodeId || undefined };

    await client.run(
      `UPDATE executions SET status = 'failed', finished_at = ?, duration_ms = ?, error = ?, checkpoint_state = ? WHERE id = ?`,
      finishedAt,
      totalDuration,
      JSON.stringify(errorPayload),
      JSON.stringify({
        nodeOutputs: ctx.nodeOutputs,
        skippedNodes: [...skipped],
      }),
      executionId
    );
    await logExecutionEvent(
      client,
      executionId,
      params.workspaceId,
      params.workflowId,
      'failed',
      params.triggerType,
      ctx.currentNodeId || null,
      'error',
      'execution_failed',
      `Execution failed in ${totalDuration}ms: ${message}`
    );
    executionEventBus.emitStatus({
      workspaceId: params.workspaceId,
      workflowId: params.workflowId,
      executionId,
      status: 'failed',
      triggerType: params.triggerType,
      durationMs: totalDuration,
      finishedAt,
    });
    await incrementWorkspaceUsage(client, params.workspaceId, existingRow ? 0 : 1, nodeOpsCount);

    // F07 — in-app notification for every failed execution (best effort).
    try {
      await createInAppNotification(
        client,
        params.workspaceId,
        'execution_failed',
        `Workflow failed: ${workflowName}`,
        `Execution ${executionId} failed${ctx.currentNodeId ? ` at node ${ctx.currentNodeId}` : ''}: ${message}`,
        `#/executions/${executionId}`
      );
    } catch {
      // in_app_notifications table not present on legacy schemas.
    }

    await sendWorkspaceNotification(client, {
      workspaceId: params.workspaceId,
      notificationType: 'execution_failed',
      subject: `Flow Studio Alert: Workflow execution failed`,
      htmlBody: `<p>Execution <code>${executionId}</code> failed at node <code>${ctx.currentNodeId}</code>:</p><pre>${message}</pre>`,
      textBody: `Execution ${executionId} failed: ${message}`,
    });
  }

  const finalDetail = await getExecutionDetail(client, params.workspaceId, executionId);
  return finalDetail!;
}

// ---------------------------------------------------------------------------
// Execution detail
// ---------------------------------------------------------------------------

const EXECUTION_DETAIL_SQL = `SELECT e.*, w.name AS workflow_name, v.graph_definition
  FROM executions e
  JOIN workflows w ON w.id = e.workflow_id
  JOIN workflow_versions v ON v.id = e.workflow_version_id
  WHERE e.id = ? AND e.workspace_id = ?`;

function mapExecutionDetail(
  row: Record<string, unknown>,
  steps: Array<Record<string, unknown>>,
  events: Array<Record<string, unknown>>
): ExecutionRecord {
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    workflow_id: String(row.workflow_id),
    workflow_name: String(row.workflow_name || ''),
    workflow_version_id: String(row.workflow_version_id),
    trigger_type: String(row.trigger_type),
    trigger_data: parseJsonCol<unknown>(row.trigger_data, {}),
    status: row.status as ExecutionRecord['status'],
    started_at: row.started_at ? String(row.started_at) : null,
    finished_at: row.finished_at ? String(row.finished_at) : null,
    duration_ms: row.duration_ms !== null && row.duration_ms !== undefined ? Number(row.duration_ms) : null,
    resume_at: row.resume_at ? String(row.resume_at) : null,
    error: row.error ? (parseJsonCol<ExecutionRecord['error']>(row.error, null) as ExecutionRecord['error']) : null,
    created_at: String(row.created_at),
    graph_snapshot: parseJsonCol<WorkflowGraph>(row.graph_definition, { nodes: [], edges: [] }),
    steps: steps.map((s) => ({
      id: String(s.id),
      execution_id: String(s.execution_id),
      node_id: String(s.node_id),
      node_type: String(s.node_type),
      node_label: String(s.node_label || ''),
      status: s.status as NodeStepStatus,
      input_data: s.input_data ? parseJsonCol<unknown>(s.input_data, null) : null,
      output_data: s.output_data ? parseJsonCol<unknown>(s.output_data, null) : null,
      attempt_number: Number(s.attempt_number || 1),
      started_at: s.started_at ? String(s.started_at) : null,
      finished_at: s.finished_at ? String(s.finished_at) : null,
      duration_ms: s.duration_ms !== null && s.duration_ms !== undefined ? Number(s.duration_ms) : null,
      error: s.error ? (parseJsonCol<{ message: string; code?: string }>(s.error, { message: 'Unknown error' })) : null,
    })),
    events: events.map((ev) => ({
      id: String(ev.id),
      execution_id: String(ev.execution_id),
      node_id: ev.node_id ? String(ev.node_id) : null,
      severity: ev.severity as 'info' | 'warn' | 'error',
      event_type: String(ev.event_type),
      message: String(ev.message),
      metadata: (parseJsonCol<Record<string, unknown>>(ev.metadata, {}) as Record<string, unknown>) || {},
      created_at: String(ev.created_at),
    })),
  };
}

/**
 * Load an execution with steps + events. Async when given a `DbClient`
 * (Next.js port); the legacy sync `DatabaseSync` overload keeps the Express
 * server's non-awaited call sites working until it is deleted.
 */
export function getExecutionDetail(
  db: DatabaseSync,
  workspaceId: string,
  executionId: string
): ExecutionRecord | null;
export function getExecutionDetail(
  db: DbClient,
  workspaceId: string,
  executionId: string
): Promise<ExecutionRecord | null>;
export function getExecutionDetail(
  db: DbClient | DatabaseSync,
  workspaceId: string,
  executionId: string
): ExecutionRecord | null | Promise<ExecutionRecord | null> {
  if (isLegacySyncDb(db)) {
    const row = db
      .prepare(EXECUTION_DETAIL_SQL)
      .get(executionId, workspaceId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const steps = db
      .prepare('SELECT * FROM execution_steps WHERE execution_id = ? ORDER BY rowid ASC')
      .all(executionId) as Array<Record<string, unknown>>;
    const events = db
      .prepare('SELECT * FROM execution_events WHERE execution_id = ? ORDER BY rowid ASC')
      .all(executionId) as Array<Record<string, unknown>>;
    return mapExecutionDetail(row, steps, events);
  }

  const client = db as DbClient;
  return (async () => {
    const row = await client.get<Record<string, unknown>>(EXECUTION_DETAIL_SQL, executionId, workspaceId);
    if (!row) return null;
    const steps = await client.all<Record<string, unknown>>(
      'SELECT * FROM execution_steps WHERE execution_id = ? ORDER BY created_at ASC, id ASC',
      executionId
    );
    const events = await client.all<Record<string, unknown>>(
      'SELECT * FROM execution_events WHERE execution_id = ? ORDER BY created_at ASC, id ASC',
      executionId
    );
    return mapExecutionDetail(row, steps, events);
  })();
}

// ---------------------------------------------------------------------------
// Resume / retry
// ---------------------------------------------------------------------------

/** F03 — resume payload for an execution parked at an approval gate. */
export interface ExecutionResumeInput {
  gateNodeId?: string;
  decision?: 'approve' | 'reject';
}

export async function resumeOrRetryExecution(
  db: DbClient | DatabaseSync,
  workspaceId: string,
  executionId: string,
  resumeInput?: ExecutionResumeInput
): Promise<ExecutionRecord> {
  const client = toDbClient(db);
  const row = await client.get<Record<string, unknown>>(
    `SELECT e.*, v.graph_definition
     FROM executions e
     JOIN workflow_versions v ON v.id = e.workflow_version_id
     WHERE e.id = ? AND e.workspace_id = ?`,
    executionId,
    workspaceId
  );

  if (!row) {
    throw new Error('Execution not found.');
  }
  const graph = parseJsonCol<WorkflowGraph>(row.graph_definition, { nodes: [], edges: [] });
  const checkpoint = row.checkpoint_state
    ? parseJsonCol<{
        type?: string;
        nodeOutputs?: Record<string, unknown>;
        skippedNodes?: string[];
        gateId?: string;
        gateNodeId?: string;
      }>(row.checkpoint_state, {})
    : {};

  // F03 — executions parked at an approval gate resume via an explicit decision.
  if (checkpoint.type === 'approval_gate') {
    const decision = resumeInput?.decision;
    const gateNodeId = resumeInput?.gateNodeId || checkpoint.gateNodeId || '';
    if (decision !== 'approve' && decision !== 'reject') {
      throw new Error(
        'Execution is parked at an approval gate and requires a decision (approve or reject).'
      );
    }

    const gateNode = graph.nodes.find((n) => n.id === gateNodeId);
    const gateLabel = String(
      gateNode?.data?.label || gateNode?.data?.nodeType || gateNodeId || 'approval gate'
    );

    if (decision === 'reject') {
      const finishedAt = nowIso();
      const startedMs = row.started_at ? Date.parse(String(row.started_at)) : NaN;
      const durationMs = Number.isNaN(startedMs) ? 0 : Math.max(0, Date.now() - startedMs);
      await client.run(
        `UPDATE executions SET status = 'cancelled', finished_at = ?, duration_ms = ?, error = ?, checkpoint_state = NULL WHERE id = ?`,
        finishedAt,
        durationMs,
        JSON.stringify({ message: `Rejected at approval gate "${gateLabel}"` }),
        executionId
      );
      await logExecutionEvent(
        client,
        executionId,
        workspaceId,
        String(row.workflow_id),
        'cancelled',
        String(row.trigger_type),
        gateNodeId || null,
        'warn',
        'gate_rejected',
        `Execution rejected at approval gate "${gateLabel}".`
      );
      executionEventBus.emitStatus({
        workspaceId,
        workflowId: String(row.workflow_id),
        executionId,
        status: 'cancelled',
        triggerType: String(row.trigger_type),
        durationMs,
        finishedAt,
      });
      const rejectedDetail = await getExecutionDetail(client, workspaceId, executionId);
      return rejectedDetail!;
    }

    // Approve: inject the gate decision as the gate node's output and continue
    // downstream (the gate node is already complete in the checkpoint).
    const nodeOutputs: Record<string, unknown> = { ...(checkpoint.nodeOutputs || {}) };
    if (gateNodeId) {
      nodeOutputs[gateNodeId] = {
        gate: 'approved',
        decision: 'approve',
        approvedAt: nowIso(),
      };
    }
    return runWorkflowExecution(client, {
      executionId,
      workspaceId,
      workflowId: String(row.workflow_id),
      workflowVersionId: String(row.workflow_version_id),
      graph,
      triggerType: String(row.trigger_type),
      triggerData: parseJsonCol<unknown>(row.trigger_data, {}),
      existingNodeOutputs: nodeOutputs,
      existingSkippedNodes: checkpoint.skippedNodes || [],
    });
  }

  return runWorkflowExecution(client, {
    executionId,
    workspaceId,
    workflowId: String(row.workflow_id),
    workflowVersionId: String(row.workflow_version_id),
    graph,
    triggerType: String(row.trigger_type),
    triggerData: parseJsonCol<unknown>(row.trigger_data, {}),
    existingNodeOutputs: checkpoint.nodeOutputs || {},
    existingSkippedNodes: checkpoint.skippedNodes || [],
  });
}
