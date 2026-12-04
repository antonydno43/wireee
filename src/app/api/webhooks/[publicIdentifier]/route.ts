import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { fail, json, rateLimit } from '@/server/http';
import { withUser, parseJsonCol, dbBool } from '@/server/db';
import { getWebhookEndpointByIdentifier } from '@/server/db/rpc';
import { runWorkflowExecution } from '@/server/engine/executor';
import { decryptCredentialPayload, verifyHmacSha256 } from '@/server/security/crypto';
import { newId, nowIso } from '@/server/db/store';
import type { WorkflowGraph, WorkflowNode } from '@/core/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface WebhookTriggerConfig {
  httpMethod?: string;
  verifySignature?: boolean;
  responseMode?: string;
}

function getTriggerConfig(graph: WorkflowGraph): WebhookTriggerConfig {
  const node: WorkflowNode | undefined = graph.nodes.find(
    (n) => (n.data?.nodeType || n.type) === 'webhook_trigger'
  );
  return (node?.data?.config || {}) as WebhookTriggerConfig;
}

/** URLSearchParams -> express-`req.query`-shaped plain object. */
function searchParamsToObject(searchParams: URLSearchParams): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of searchParams.entries()) {
    const existing = out[key];
    if (existing === undefined) {
      out[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      out[key] = [existing, value];
    }
  }
  return out;
}

/**
 * Public webhook ingress (all methods; the trigger node's `httpMethod` config
 * is enforced below). Rate-limited per IP, then: lookup the endpoint by its
 * public identifier (pre-auth SECURITY DEFINER read), enforce the signing
 * secret, run the workflow as the endpoint owner (RLS), record the delivery,
 * and return the workflow's response (or 202 Accepted).
 */
async function handleWebhookIngress(
  request: NextRequest,
  publicIdentifier: string
): Promise<NextResponse> {
  const limited = rateLimit(request, 'webhook', 60, 60_000);
  if (limited) return limited;

  const hook = await getWebhookEndpointByIdentifier(publicIdentifier);
  if (!hook || !dbBool(hook.enabled)) {
    return fail(404, 'Webhook endpoint not found or inactive.');
  }

  return withUser(hook.owner_user_id, async (db) => {
    const workflow = await db.get<{
      published_version_id: string | null;
      current_draft_version_id: string | null;
      workflow_status: string;
    }>(
      `SELECT published_version_id, current_draft_version_id, status AS workflow_status
       FROM workflows WHERE id = ? AND workspace_id = ?`,
      hook.workflow_id,
      hook.workspace_id
    );
    if (!workflow || workflow.workflow_status !== 'active') {
      return fail(404, 'Webhook endpoint not found or inactive.');
    }

    const verId = String(workflow.published_version_id || workflow.current_draft_version_id);
    const ver = await db.get<{ graph_definition: WorkflowGraph | string | null }>(
      'SELECT graph_definition FROM workflow_versions WHERE id = ?',
      verId
    );
    if (!ver) return fail(404, 'Workflow version missing.');

    const graph = parseJsonCol<WorkflowGraph>(ver.graph_definition, { nodes: [], edges: [] });
    const triggerConfig = getTriggerConfig(graph);
    const allowedMethod = String(triggerConfig.httpMethod || 'POST').toUpperCase();
    if (allowedMethod !== 'ANY' && request.method.toUpperCase() !== allowedMethod) {
      return fail(405, `Method ${request.method} not allowed; expected ${allowedMethod}.`);
    }

    // Trigger body: the JSON payload when parseable, otherwise the raw text
    // body (the legacy express.json parser left non-JSON bodies unparsed).
    const rawText = await request.text();
    let body: unknown;
    if (rawText === '') {
      body = undefined;
    } else {
      try {
        body = JSON.parse(rawText);
      } catch {
        body = rawText;
      }
    }

    if (triggerConfig.verifySignature) {
      const sig = request.headers.get('x-flow-signature') || '';
      const secretObj = decryptCredentialPayload(hook.encrypted_signing_secret);
      const rawBody = JSON.stringify(body || {});
      if (!sig || !verifyHmacSha256(rawBody, String(secretObj.secret || ''), sig)) {
        return fail(401, 'Invalid webhook HMAC signature.');
      }
    }

    const requestHeaders: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      requestHeaders[key] = value;
    });

    const exec = await runWorkflowExecution(db, {
      workspaceId: hook.workspace_id,
      workflowId: hook.workflow_id,
      workflowVersionId: verId,
      graph,
      triggerType: 'webhook',
      triggerData: {
        method: request.method,
        headers: requestHeaders,
        query: searchParamsToObject(new URL(request.url).searchParams),
        body,
      },
    });

    await db.run(
      `INSERT INTO webhook_deliveries (id, webhook_endpoint_id, workspace_id, execution_id, method, status_code, request_headers, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      newId(),
      hook.id,
      hook.workspace_id,
      exec.id,
      request.method,
      200,
      JSON.stringify({ 'content-type': request.headers.get('content-type') || '' }),
      nowIso()
    );

    // If the workflow uses a Webhook Response node and responseMode is
    // last_node, return its custom output.
    if (triggerConfig.responseMode === 'last_node') {
      const respStep = exec.steps?.find(
        (s) => s.node_type === 'webhook_response' && s.status === 'succeeded'
      );
      const out = respStep?.output_data as
        | { statusCode?: number; headers?: Record<string, string>; body?: unknown }
        | undefined;
      if (out && typeof out === 'object') {
        const responseHeaders = new Headers();
        if (out.headers) {
          for (const [k, v] of Object.entries(out.headers)) {
            responseHeaders.set(k, String(v));
          }
        }
        const status = Number(out.statusCode || 200);
        if (typeof out.body === 'string') {
          return new NextResponse(out.body, { status, headers: responseHeaders });
        }
        if (!responseHeaders.has('content-type')) {
          responseHeaders.set('content-type', 'application/json');
        }
        return new NextResponse(out.body === undefined ? '' : JSON.stringify(out.body), {
          status,
          headers: responseHeaders,
        });
      }
    }

    return json({ accepted: true, executionId: exec.id, status: exec.status }, 202);
  });
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ publicIdentifier: string }> }
) {
  const { publicIdentifier } = await params;
  return handleWebhookIngress(request, publicIdentifier);
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ publicIdentifier: string }> }
) {
  const { publicIdentifier } = await params;
  return handleWebhookIngress(request, publicIdentifier);
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ publicIdentifier: string }> }
) {
  const { publicIdentifier } = await params;
  return handleWebhookIngress(request, publicIdentifier);
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ publicIdentifier: string }> }
) {
  const { publicIdentifier } = await params;
  return handleWebhookIngress(request, publicIdentifier);
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ publicIdentifier: string }> }
) {
  const { publicIdentifier } = await params;
  return handleWebhookIngress(request, publicIdentifier);
}
