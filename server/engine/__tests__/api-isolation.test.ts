import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import type { WorkflowGraph } from '../../../src/core/types';

/**
 * API isolation suite — drives the REAL Next.js App Router route handlers
 * in-process (no HTTP server): each request is dispatched to the matching
 * exported handler under src/app/api/**, exactly as the Next runtime would.
 *
 * The test process uses an isolated in-memory SQLite database
 * (DATABASE_URL=file::memory: — set BEFORE the route modules load).
 */

process.env.DATABASE_URL = 'file::memory:';

type RouteHandler = (
  request: NextRequest,
  ctx: { params: Promise<Record<string, string>> }
) => Promise<Response>;

interface RouteSpec {
  method: string;
  regex: RegExp;
  params: string[];
  handler: RouteHandler;
}

type RouteModule = Record<string, unknown>;

async function loadRoutes(): Promise<RouteSpec[]> {
  const [
    signup,
    me,
    account,
    search,
    workflows,
    workflowsBulk,
    workflowDetail,
    workflowActivate,
    workflowRun,
    workflowWebhookMeta,
    workflowWebhookTestPost,
    workflowVersions,
    workflowRestoreVersion,
    workflowLogs,
    workflowLogsStream,
    workflowAnalytics,
    executionDetail,
    connections,
    connectionTest,
    schedules,
    scheduleDetail,
    templateTestRun,
    webhookIngress,
    cronDispatch,
  ] = await Promise.all([
    import('../../../src/app/api/auth/signup/route'),
    import('../../../src/app/api/auth/me/route'),
    import('../../../src/app/api/account/route'),
    import('../../../src/app/api/search/route'),
    import('../../../src/app/api/workflows/route'),
    import('../../../src/app/api/workflows/bulk/route'),
    import('../../../src/app/api/workflows/[id]/route'),
    import('../../../src/app/api/workflows/[id]/activate/route'),
    import('../../../src/app/api/workflows/[id]/run/route'),
    import('../../../src/app/api/workflows/[id]/webhook/route'),
    import('../../../src/app/api/workflows/[id]/webhook/test-post/route'),
    import('../../../src/app/api/workflows/[id]/versions/route'),
    import('../../../src/app/api/workflows/[id]/restore-version/route'),
    import('../../../src/app/api/workflows/[id]/logs/route'),
    import('../../../src/app/api/workflows/[id]/logs/stream/route'),
    import('../../../src/app/api/workflows/[id]/analytics/route'),
    import('../../../src/app/api/executions/[id]/route'),
    import('../../../src/app/api/connections/route'),
    import('../../../src/app/api/connections/[id]/test/route'),
    import('../../../src/app/api/schedules/route'),
    import('../../../src/app/api/schedules/[id]/route'),
    import('../../../src/app/api/templates/[id]/test-run/route'),
    import('../../../src/app/api/webhooks/[publicIdentifier]/route'),
    import('../../../src/app/api/internal/scheduler/dispatch/route'),
  ]);

  const h = (mod: RouteModule, method: string): RouteHandler => mod[method] as RouteHandler;
  const staticRoute = (method: string, path: string, handler: RouteHandler): RouteSpec => ({
    method,
    regex: new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
    params: [],
    handler,
  });
  const dynamicRoute = (
    method: string,
    pattern: string,
    params: string[],
    handler: RouteHandler
  ): RouteSpec => ({
    method,
    regex: new RegExp(`^${pattern}$`),
    params,
    handler,
  });

  return [
    // Static segments first (they must win over [id] patterns)
    staticRoute('POST', '/api/auth/signup', h(signup, 'POST')),
    staticRoute('GET', '/api/auth/me', h(me, 'GET')),
    staticRoute('PATCH', '/api/account', h(account, 'PATCH')),
    staticRoute('GET', '/api/search', h(search, 'GET')),
    staticRoute('GET', '/api/workflows', h(workflows, 'GET')),
    staticRoute('POST', '/api/workflows', h(workflows, 'POST')),
    staticRoute('POST', '/api/workflows/bulk', h(workflowsBulk, 'POST')),
    staticRoute('GET', '/api/executions/__NONE__', h(executionDetail, 'GET')), // replaced below
    staticRoute('POST', '/api/connections', h(connections, 'POST')),
    staticRoute('GET', '/api/connections', h(connections, 'GET')),
    staticRoute('POST', '/api/schedules', h(schedules, 'POST')),
    staticRoute('GET', '/api/schedules', h(schedules, 'GET')),
    staticRoute('POST', '/api/internal/scheduler/dispatch', h(cronDispatch, 'POST')),
    // Workflow detail + sub-routes
    dynamicRoute('GET', '/api/workflows/([^/]+)', ['id'], h(workflowDetail, 'GET')),
    dynamicRoute('PATCH', '/api/workflows/([^/]+)', ['id'], h(workflowDetail, 'PATCH')),
    dynamicRoute('DELETE', '/api/workflows/([^/]+)', ['id'], h(workflowDetail, 'DELETE')),
    dynamicRoute('POST', '/api/workflows/([^/]+)/activate', ['id'], h(workflowActivate, 'POST')),
    dynamicRoute('POST', '/api/workflows/([^/]+)/run', ['id'], h(workflowRun, 'POST')),
    dynamicRoute('GET', '/api/workflows/([^/]+)/webhook', ['id'], h(workflowWebhookMeta, 'GET')),
    dynamicRoute(
      'POST',
      '/api/workflows/([^/]+)/webhook/test-post',
      ['id'],
      h(workflowWebhookTestPost, 'POST')
    ),
    dynamicRoute('POST', '/api/workflows/([^/]+)/versions', ['id'], h(workflowVersions, 'POST')),
    dynamicRoute(
      'POST',
      '/api/workflows/([^/]+)/restore-version',
      ['id'],
      h(workflowRestoreVersion, 'POST')
    ),
    dynamicRoute('GET', '/api/workflows/([^/]+)/logs/stream', ['id'], h(workflowLogsStream, 'GET')),
    dynamicRoute('GET', '/api/workflows/([^/]+)/logs', ['id'], h(workflowLogs, 'GET')),
    dynamicRoute('GET', '/api/workflows/([^/]+)/analytics', ['id'], h(workflowAnalytics, 'GET')),
    dynamicRoute('GET', '/api/executions/([^/]+)', ['id'], h(executionDetail, 'GET')),
    dynamicRoute('POST', '/api/connections/([^/]+)/test', ['id'], h(connectionTest, 'POST')),
    dynamicRoute('PATCH', '/api/schedules/([^/]+)', ['id'], h(scheduleDetail, 'PATCH')),
    dynamicRoute('DELETE', '/api/schedules/([^/]+)', ['id'], h(scheduleDetail, 'DELETE')),
    dynamicRoute('POST', '/api/templates/([^/]+)/test-run', ['id'], h(templateTestRun, 'POST')),
    // Public webhook ingress
    dynamicRoute(
      'POST',
      '/api/webhooks/([^/]+)',
      ['publicIdentifier'],
      h(webhookIngress, 'POST')
    ),
    dynamicRoute(
      'GET',
      '/api/webhooks/([^/]+)',
      ['publicIdentifier'],
      h(webhookIngress, 'GET')
    ),
  ].filter((r) => !r.regex.source.includes('__NONE__'));
}

let routesPromise: Promise<RouteSpec[]> | null = null;
function getRoutes(): Promise<RouteSpec[]> {
  routesPromise = routesPromise ?? loadRoutes();
  return routesPromise;
}

const BASE = 'http://flowstudio.test';

interface RequestOptions {
  method?: string;
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

async function dispatch(method: string, path: string, options: RequestOptions = {}): Promise<Response> {
  const url = new URL(path, BASE);
  const routes = await getRoutes();
  for (const route of routes) {
    if (route.method !== method) continue;
    const match = url.pathname.match(route.regex);
    if (!match) continue;
    const paramObj: Record<string, string> = {};
    route.params.forEach((p, i) => {
      paramObj[p] = decodeURIComponent(match[i + 1]);
    });
    const headers = new Headers(options.headers || {});
    if (options.token) headers.set('Authorization', `Bearer ${options.token}`);
    if (options.body !== undefined) headers.set('Content-Type', 'application/json');
    const request = new NextRequest(url, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    return route.handler(request, { params: Promise.resolve(paramObj) });
  }
  throw new Error(`No route matched: ${method} ${path}`);
}

async function reqJson(_baseUrl: string, path: string, options: RequestOptions = {}) {
  const res = await dispatch(options.method || 'GET', path, options);
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

// Warm the shared in-memory database before the suites run.
const baseUrl = BASE;

test('API Isolation: Registration, personal workspace ownership, and strict cross-customer isolation', async () => {
  await getRoutes();

  // Register Customer A
  const signupA = await reqJson(baseUrl, '/api/auth/signup', {
    method: 'POST',
    body: { email: 'alice@example.com', password: 'Password123!', fullName: 'Alice', timezone: 'UTC' },
  });
  assert.equal(signupA.status, 201);
  const tokenA = String(signupA.json.token);
  assert.ok(tokenA.length > 10);

  // Duplicate email rejected
  const dupA = await reqJson(baseUrl, '/api/auth/signup', {
    method: 'POST',
    body: { email: 'alice@example.com', password: 'Password123!', fullName: 'Alice 2' },
  });
  assert.equal(dupA.status, 409);

  // Register Customer B
  const signupB = await reqJson(baseUrl, '/api/auth/signup', {
    method: 'POST',
    body: { email: 'bob@example.com', password: 'Password123!', fullName: 'Bob', timezone: 'UTC' },
  });
  assert.equal(signupB.status, 201);
  const tokenB = String(signupB.json.token);

  // Alice creates a workflow, connection, schedule, and API key
  const wfRes = await reqJson(baseUrl, '/api/workflows', {
    method: 'POST',
    token: tokenA,
    body: { name: 'Alice Private Flow' },
  });
  assert.equal(wfRes.status, 201);
  const wfIdA = String(wfRes.json.id);

  const connRes = await reqJson(baseUrl, '/api/connections', {
    method: 'POST',
    token: tokenA,
    body: {
      provider: 'http_bearer',
      connection_name: 'Alice Secret Token',
      credentials: { token: 'super_secret_bearer_999' },
      testOnSave: false,
    },
  });
  assert.equal(connRes.status, 201);
  const connIdA = String((connRes.json.connection as { id: string }).id);
  // Secret must never appear in API response
  assert.ok(!JSON.stringify(connRes.json).includes('super_secret_bearer_999'));

  const schedRes = await reqJson(baseUrl, '/api/schedules', {
    method: 'POST',
    token: tokenA,
    body: { workflow_id: wfIdA, cron_expression: '0 * * * *', timezone: 'UTC' },
  });
  assert.equal(schedRes.status, 201);
  const schedIdA = String(schedRes.json.id);

  const execRes = await reqJson(baseUrl, `/api/workflows/${wfIdA}/run`, {
    method: 'POST',
    token: tokenA,
    body: { triggerData: { hello: 'world' } },
  });
  assert.equal(execRes.status, 200);
  const execIdA = String((execRes.json.execution as { id: string }).id);

  // Cross-customer isolation checks for Bob
  const listWfB = await reqJson(baseUrl, '/api/workflows', { token: tokenB });
  assert.equal((listWfB.json.workflows as unknown[]).length, 0);

  const getWfAasB = await reqJson(baseUrl, `/api/workflows/${wfIdA}`, { token: tokenB });
  assert.equal(getWfAasB.status, 404);

  const runWfAasB = await reqJson(baseUrl, `/api/workflows/${wfIdA}/run`, {
    method: 'POST',
    token: tokenB,
    body: {},
  });
  assert.equal(runWfAasB.status, 404);

  const getExecAasB = await reqJson(baseUrl, `/api/executions/${execIdA}`, { token: tokenB });
  assert.equal(getExecAasB.status, 404);

  const testConnAasB = await reqJson(baseUrl, `/api/connections/${connIdA}/test`, {
    method: 'POST',
    token: tokenB,
  });
  assert.equal(testConnAasB.status, 404);

  const patchSchedAasB = await reqJson(baseUrl, `/api/schedules/${schedIdA}`, {
    method: 'PATCH',
    token: tokenB,
    body: { enabled: false },
  });
  assert.equal(patchSchedAasB.status, 404);

  // Global search returns Alice's workflow, connection (without secrets), and execution for Alice
  const searchAlice = await reqJson(baseUrl, '/api/search?q=Alice', { token: tokenA });
  assert.equal(searchAlice.status, 200);
  const aliceWorkflows = searchAlice.json.workflows as Array<{ id: string; name: string }>;
  const aliceConnections = searchAlice.json.connections as Array<Record<string, unknown>>;
  const aliceExecutions = searchAlice.json.executions as Array<{ id: string; workflow_id: string }>;
  assert.equal(aliceWorkflows.length, 1);
  assert.equal(aliceWorkflows[0].id, wfIdA);
  assert.equal(aliceConnections.length, 1);
  assert.equal(aliceConnections[0].id, connIdA);
  assert.ok(!JSON.stringify(searchAlice.json).includes('super_secret_bearer_999'));
  assert.equal(aliceExecutions.length, 1);
  assert.equal(aliceExecutions[0].id, execIdA);

  // Bob's global search must never leak Alice's records (and wildcard % must be escaped)
  const searchBobAlice = await reqJson(baseUrl, '/api/search?q=Alice', { token: tokenB });
  assert.equal(searchBobAlice.status, 200);
  assert.equal((searchBobAlice.json.workflows as unknown[]).length, 0);
  assert.equal((searchBobAlice.json.connections as unknown[]).length, 0);
  assert.equal((searchBobAlice.json.executions as unknown[]).length, 0);

  const searchWildcardA = await reqJson(baseUrl, '/api/search?q=%25', { token: tokenA });
  assert.equal(searchWildcardA.status, 200);
  assert.equal((searchWildcardA.json.workflows as unknown[]).length, 0);

  // Guided tour completion defaults to false and persists via PATCH /api/account
  const meBefore = await reqJson(baseUrl, '/api/auth/me', { token: tokenA });
  assert.equal(meBefore.status, 200);
  assert.equal((meBefore.json.user as { workspace: { guided_tour_completed: boolean } }).workspace.guided_tour_completed, false);

  const patchTour = await reqJson(baseUrl, '/api/account', {
    method: 'PATCH',
    token: tokenA,
    body: { guided_tour_completed: true },
  });
  assert.equal(patchTour.status, 200);

  const meAfter = await reqJson(baseUrl, '/api/auth/me', { token: tokenA });
  assert.equal(meAfter.status, 200);
  assert.equal((meAfter.json.user as { workspace: { guided_tour_completed: boolean } }).workspace.guided_tour_completed, true);
});

test('Webhook execution, Webhook Response node, Switch routing, and cronjob.org dispatch auth', async () => {
  await getRoutes();

  const prevCronSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'test_cron_secret_12345';

  try {
    const signup = await reqJson(baseUrl, '/api/auth/signup', {
      method: 'POST',
      body: { email: 'hookowner@example.com', password: 'Password123!', fullName: 'Hook Owner' },
    });
    const token = String(signup.json.token);

    const graph: WorkflowGraph = {
      nodes: [
        {
          id: 'wh1',
          type: 'trigger',
          version: 1,
          position: { x: 0, y: 0 },
          data: {
            label: 'Incoming Webhook',
            nodeType: 'webhook_trigger',
            config: { httpMethod: 'POST', responseMode: 'last_node', verifySignature: false },
          },
        },
        {
          id: 'sw1',
          type: 'condition',
          version: 1,
          position: { x: 240, y: 0 },
          data: {
            label: 'Route Tier',
            nodeType: 'switch',
            config: {
              valueExpression: '{{trigger.body.plan}}',
              case1Value: 'pro',
              case2Value: 'starter',
            },
          },
        },
        {
          id: 'resp1',
          type: 'action',
          version: 1,
          position: { x: 500, y: -40 },
          data: {
            label: 'Pro Response',
            nodeType: 'webhook_response',
            config: {
              statusCode: 201,
              body: '{"accepted":true,"tier":"pro-fast-lane"}',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'wh1', target: 'sw1', sourceHandle: 'out', targetHandle: 'in' },
        { id: 'e2', source: 'sw1', target: 'resp1', sourceHandle: 'case_1', targetHandle: 'in' },
      ],
    };

    const wfRes = await reqJson(baseUrl, '/api/workflows', {
      method: 'POST',
      token,
      body: { name: 'Webhook Switch Flow', graph },
    });
    assert.equal(wfRes.status, 201);
    const wfId = String(wfRes.json.id);

    // PATCH workflow with webhook_trigger returns webhook endpoint immediately
    const patchRes = await reqJson(baseUrl, `/api/workflows/${wfId}`, {
      method: 'PATCH',
      token,
      body: { graph },
    });
    assert.equal(patchRes.status, 200);
    assert.ok(String((patchRes.json.webhook as { path: string }).path).startsWith('/api/webhooks/'));

    const actRes = await reqJson(baseUrl, `/api/workflows/${wfId}/activate`, {
      method: 'POST',
      token,
    });
    assert.equal(actRes.status, 200);
    assert.equal((actRes.json.webhook as { enabled: boolean }).enabled, true);

    const wfDetail = await reqJson(baseUrl, `/api/workflows/${wfId}`, { token });
    const hookPath = String((wfDetail.json.webhook as { path: string }).path);

    const testPostRes = await reqJson(baseUrl, `/api/workflows/${wfId}/webhook/test-post`, {
      method: 'POST',
      token,
      body: { body: { plan: 'pro', source: 'inspector-test' } },
    });
    assert.equal(testPostRes.status, 200);
    assert.equal((testPostRes.json.execution as { status: string }).status, 'succeeded');

    const hookMetaRes = await reqJson(baseUrl, `/api/workflows/${wfId}/webhook`, { token });
    assert.equal(hookMetaRes.status, 200);
    assert.ok((hookMetaRes.json.recentDeliveries as unknown[]).length >= 1);

    // Cross-workspace isolation: another user gets 404 on owner webhook routes
    const signupOther = await reqJson(baseUrl, '/api/auth/signup', {
      method: 'POST',
      body: { email: 'stranger@example.com', password: 'Password123!', fullName: 'Stranger' },
    });
    const strangerToken = String(signupOther.json.token);
    const getHookStranger = await reqJson(baseUrl, `/api/workflows/${wfId}/webhook`, {
      token: strangerToken,
    });
    assert.equal(getHookStranger.status, 404);
    const postTestStranger = await reqJson(baseUrl, `/api/workflows/${wfId}/webhook/test-post`, {
      method: 'POST',
      token: strangerToken,
      body: {},
    });
    assert.equal(postTestStranger.status, 404);

    const hookCall = await reqJson(baseUrl, hookPath, {
      method: 'POST',
      body: { plan: 'pro' },
    });
    assert.equal(hookCall.status, 201);
    assert.equal(hookCall.json.tier, 'pro-fast-lane');

    // cronjob.org dispatch endpoint requires valid CRON_SECRET
    const badCron = await reqJson(baseUrl, '/api/internal/scheduler/dispatch', {
      method: 'POST',
      token: 'wrong_secret',
    });
    assert.equal(badCron.status, 401);

    const okCron = await reqJson(baseUrl, '/api/internal/scheduler/dispatch', {
      method: 'POST',
      token: 'test_cron_secret_12345',
    });
    assert.equal(okCron.status, 200);
    assert.equal(okCron.json.ok, true);
  } finally {
    if (prevCronSecret === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = prevCronSecret;
    }
  }
});

test('Templates dry-run Test Run simulation without creating workflows', async () => {
  await getRoutes();

  const unauthDryRun = await reqJson(baseUrl, '/api/templates/tpl_vip_order_routing/test-run', {
    method: 'POST',
    body: {},
  });
  assert.equal(unauthDryRun.status, 401);

  const signup = await reqJson(baseUrl, '/api/auth/signup', {
    method: 'POST',
    body: { email: 'tpltester@example.com', password: 'Password123!', fullName: 'Tpl Tester' },
  });
  const token = String(signup.json.token);

  // Dry-run VIP Order Routing template with default payload (amount = 1500 -> VIP)
  const dryVip = await reqJson(baseUrl, '/api/templates/tpl_vip_order_routing/test-run', {
    method: 'POST',
    token,
    body: {},
  });
  assert.equal(dryVip.status, 200);
  const vipResult = dryVip.json.dryRun as {
    dryRun: boolean;
    status: string;
    finalOutput: { tier: string };
  };
  assert.equal(vipResult.dryRun, true);
  assert.equal(vipResult.status, 'succeeded');
  assert.equal(vipResult.finalOutput.tier, 'VIP');

  // Dry-run with custom triggerData override (amount = 250 -> Standard)
  const dryStd = await reqJson(baseUrl, '/api/templates/tpl_vip_order_routing/test-run', {
    method: 'POST',
    token,
    body: { triggerData: { amount: 250, customer: { name: 'Test' } } },
  });
  assert.equal(dryStd.status, 200);
  assert.equal(
    (dryStd.json.dryRun as { finalOutput: { tier: string } }).finalOutput.tier,
    'Standard'
  );

  // Dry-run external integration template (Webhook -> Resend) safely simulates without credentials
  const dryResend = await reqJson(baseUrl, '/api/templates/tpl_webhook_email/test-run', {
    method: 'POST',
    token,
    body: {},
  });
  assert.equal(dryResend.status, 200);
  const resendResult = dryResend.json.dryRun as {
    status: string;
    finalOutput: { simulated: boolean; to: string };
  };
  assert.equal(resendResult.status, 'succeeded');
  assert.equal(resendResult.finalOutput.simulated, true);
  assert.equal(resendResult.finalOutput.to, 'maya@example.com');

  // Missing template returns 404
  const missingDry = await reqJson(baseUrl, '/api/templates/tpl_does_not_exist/test-run', {
    method: 'POST',
    token,
    body: {},
  });
  assert.equal(missingDry.status, 404);

  // Verify dry-run created zero persisted workflows in workspace
  const workflowsList = await reqJson(baseUrl, '/api/workflows', { token });
  assert.equal((workflowsList.json.workflows as unknown[]).length, 0);
});

test('Bulk workflow actions: pause, duplicate, delete with auth and cross-workspace isolation', async () => {
  await getRoutes();

  const unauth = await reqJson(baseUrl, '/api/workflows/bulk', {
    method: 'POST',
    body: { action: 'pause', ids: ['wf_1'] },
  });
  assert.equal(unauth.status, 401);

  const signupA = await reqJson(baseUrl, '/api/auth/signup', {
    method: 'POST',
    body: { email: 'bulk_owner@example.com', password: 'Password123!', fullName: 'Bulk Owner' },
  });
  const tokenA = String(signupA.json.token);

  const signupB = await reqJson(baseUrl, '/api/auth/signup', {
    method: 'POST',
    body: { email: 'bulk_other@example.com', password: 'Password123!', fullName: 'Bulk Other' },
  });
  const tokenB = String(signupB.json.token);

  const wf1Res = await reqJson(baseUrl, '/api/workflows', {
    method: 'POST',
    token: tokenA,
    body: { name: 'Bulk Flow Alpha' },
  });
  const wf2Res = await reqJson(baseUrl, '/api/workflows', {
    method: 'POST',
    token: tokenA,
    body: { name: 'Bulk Flow Beta' },
  });
  const wf1Id = String(wf1Res.json.id);
  const wf2Id = String(wf2Res.json.id);

  // Activate both first so pause can deactivate them
  const act1 = await reqJson(baseUrl, `/api/workflows/${wf1Id}/activate`, { method: 'POST', token: tokenA });
  const act2 = await reqJson(baseUrl, `/api/workflows/${wf2Id}/activate`, { method: 'POST', token: tokenA });
  assert.equal(act1.status, 200);
  assert.equal(act2.status, 200);

  // Bob cannot bulk-pause or bulk-delete Alice's workflows
  const bobPause = await reqJson(baseUrl, '/api/workflows/bulk', {
    method: 'POST',
    token: tokenB,
    body: { action: 'pause', ids: [wf1Id, wf2Id] },
  });
  assert.equal(bobPause.status, 404);

  // Alice bulk-pauses both workflows
  const pauseRes = await reqJson(baseUrl, '/api/workflows/bulk', {
    method: 'POST',
    token: tokenA,
    body: { action: 'pause', ids: [wf1Id, wf2Id] },
  });
  assert.equal(pauseRes.status, 200);
  assert.equal(pauseRes.json.affectedCount, 2);

  const listAfterPause = await reqJson(baseUrl, '/api/workflows', { token: tokenA });
  const pausedWfs = listAfterPause.json.workflows as Array<{ id: string; status: string }>;
  assert.ok(pausedWfs.every((w) => w.status === 'inactive'));

  // Alice bulk-duplicates wf1 and wf2
  const dupRes = await reqJson(baseUrl, '/api/workflows/bulk', {
    method: 'POST',
    token: tokenA,
    body: { action: 'duplicate', ids: [wf1Id, wf2Id] },
  });
  assert.equal(dupRes.status, 201 === dupRes.status ? 201 : 200);
  assert.equal(dupRes.json.affectedCount, 2);
  const createdIds = dupRes.json.createdIds as string[];
  assert.equal(createdIds.length, 2);

  const listAfterDup = await reqJson(baseUrl, '/api/workflows', { token: tokenA });
  assert.equal((listAfterDup.json.workflows as unknown[]).length, 4);

  // Alice bulk-deletes the two duplicated workflows
  const delRes = await reqJson(baseUrl, '/api/workflows/bulk', {
    method: 'POST',
    token: tokenA,
    body: { action: 'delete', ids: createdIds, permanent: true },
  });
  assert.equal(delRes.status, 200);
  assert.equal(delRes.json.affectedCount, 2);

  const listAfterDel = await reqJson(baseUrl, '/api/workflows', { token: tokenA });
  assert.equal((listAfterDel.json.workflows as unknown[]).length, 2);
});

test('Workflow tags persistence & Version History immutable snapshots and revert isolation', async () => {
  await getRoutes();

  const signupA = await reqJson(baseUrl, '/api/auth/signup', {
    method: 'POST',
    body: { email: 'snap_owner@example.com', password: 'Password123!', fullName: 'Snap Owner' },
  });
  const tokenA = String(signupA.json.token);

  const signupB = await reqJson(baseUrl, '/api/auth/signup', {
    method: 'POST',
    body: { email: 'snap_other@example.com', password: 'Password123!', fullName: 'Snap Other' },
  });
  const tokenB = String(signupB.json.token);

  // 1. Create workflow with tags
  const createRes = await reqJson(baseUrl, '/api/workflows', {
    method: 'POST',
    token: tokenA,
    body: {
      name: 'Tagged Snapshot Flow',
      tags: ['Marketing', 'Data Sync', 'marketing'],
    },
  });
  assert.equal(createRes.status, 201);
  const wfId = String(createRes.json.id);

  const listRes = await reqJson(baseUrl, '/api/workflows', { token: tokenA });
  const createdWf = (listRes.json.workflows as Array<{ id: string; tags: string[] }>).find(
    (w) => w.id === wfId
  );
  assert.deepEqual(createdWf?.tags, ['Marketing', 'Data Sync']);

  // Update tags via PATCH and verify search finds by tag
  const patchTags = await reqJson(baseUrl, `/api/workflows/${wfId}`, {
    method: 'PATCH',
    token: tokenA,
    body: { tags: ['Billing', 'Notifications'] },
  });
  assert.equal(patchTags.status, 200);
  assert.deepEqual(patchTags.json.tags, ['Billing', 'Notifications']);

  const tagSearch = await reqJson(baseUrl, '/api/search?q=Billing', { token: tokenA });
  assert.equal((tagSearch.json.workflows as Array<{ id: string }>)[0]?.id, wfId);

  // 2. Save Snapshot "Baseline v1"
  const initialDetail = await reqJson(baseUrl, `/api/workflows/${wfId}`, { token: tokenA });
  const baseGraph = (initialDetail.json.workflow as { draft_graph: WorkflowGraph }).draft_graph;
  assert.equal(baseGraph.nodes.length, 1);

  const snap1 = await reqJson(baseUrl, `/api/workflows/${wfId}/versions`, {
    method: 'POST',
    token: tokenA,
    body: { label: 'Baseline v1', graph: baseGraph },
  });
  assert.equal(snap1.status, 201);
  const v1 = snap1.json.version as { id: string; version_number: number; snapshot_label: string };
  assert.equal(v1.snapshot_label, 'Baseline v1');

  // Cross-workspace isolation: Bob cannot create snapshot or restore Alice's workflow
  const bobSnap = await reqJson(baseUrl, `/api/workflows/${wfId}/versions`, {
    method: 'POST',
    token: tokenB,
    body: { label: 'Hijack' },
  });
  assert.equal(bobSnap.status, 404);

  const bobRestore = await reqJson(baseUrl, `/api/workflows/${wfId}/restore-version`, {
    method: 'POST',
    token: tokenB,
    body: { versionId: v1.id },
  });
  assert.equal(bobRestore.status, 404);

  // 3. Edit canvas and PATCH: named snapshot v1 stays immutable, a new working draft is forked
  const updatedGraph: WorkflowGraph = {
    nodes: [
      ...baseGraph.nodes,
      {
        id: 'log_1',
        type: 'action',
        version: 1,
        position: { x: 400, y: 160 },
        data: {
          label: 'Added Step',
          nodeType: 'log_note',
          config: { message: 'hello' },
        },
      },
    ],
    edges: [{ id: 'e_1', source: baseGraph.nodes[0].id, target: 'log_1', sourceHandle: 'out', targetHandle: 'in' }],
  };

  const patchGraph = await reqJson(baseUrl, `/api/workflows/${wfId}`, {
    method: 'PATCH',
    token: tokenA,
    body: { graph: updatedGraph },
  });
  assert.equal(patchGraph.status, 200);
  assert.notEqual(patchGraph.json.current_draft_version_id, v1.id);

  // Save Snapshot "Updated Flow"
  const snap2 = await reqJson(baseUrl, `/api/workflows/${wfId}/versions`, {
    method: 'POST',
    token: tokenA,
    body: { label: 'Updated Flow', graph: updatedGraph },
  });
  assert.equal(snap2.status, 201);
  const v2 = snap2.json.version as { id: string; version_number: number; snapshot_label: string };
  assert.equal(v2.snapshot_label, 'Updated Flow');
  assert.equal(v2.version_number, 2);

  // 4. Revert back to Baseline v1
  const restoreRes = await reqJson(baseUrl, `/api/workflows/${wfId}/restore-version`, {
    method: 'POST',
    token: tokenA,
    body: { versionId: v1.id },
  });
  assert.equal(restoreRes.status, 200);
  assert.equal(restoreRes.json.restoredVersionNumber, 3);
  const restoredGraph = restoreRes.json.restoredGraph as WorkflowGraph;
  assert.equal(restoredGraph.nodes.length, 1);

  // Confirm detail endpoint reflects reverted draft and preserves all 3 versions
  const afterRestoreDetail = await reqJson(baseUrl, `/api/workflows/${wfId}`, { token: tokenA });
  const persistedDraft = (afterRestoreDetail.json.workflow as { draft_graph: WorkflowGraph }).draft_graph;
  assert.equal(persistedDraft.nodes.length, 1);
  const versions = afterRestoreDetail.json.versions as Array<{ snapshot_label: string; version_number: number }>;
  assert.equal(versions.length, 3);
  assert.ok(versions.some((v) => v.snapshot_label === 'Baseline v1'));
  assert.ok(versions.some((v) => v.snapshot_label === 'Updated Flow'));
});

test('Real-time SSE workflow logs stream & 30-day analytics with workspace isolation', async () => {
  await getRoutes();

  const signupA = await reqJson(baseUrl, '/api/auth/signup', {
    method: 'POST',
    body: { email: 'stream_owner@example.com', password: 'Password123!', fullName: 'Stream Owner' },
  });
  const tokenA = String(signupA.json.token);

  const signupB = await reqJson(baseUrl, '/api/auth/signup', {
    method: 'POST',
    body: { email: 'stream_other@example.com', password: 'Password123!', fullName: 'Stream Other' },
  });
  const tokenB = String(signupB.json.token);

  // Create workflow for Alice
  const wfRes = await reqJson(baseUrl, '/api/workflows', {
    method: 'POST',
    token: tokenA,
    body: { name: 'Stream & Analytics Flow' },
  });
  assert.equal(wfRes.status, 201);
  const wfId = String(wfRes.json.id);

  // Bob cannot access Alice's logs, SSE stream, or analytics
  const bobLogs = await reqJson(baseUrl, `/api/workflows/${wfId}/logs`, { token: tokenB });
  assert.equal(bobLogs.status, 404);
  const bobStream = await reqJson(baseUrl, `/api/workflows/${wfId}/logs/stream`, { token: tokenB });
  assert.equal(bobStream.status, 404);
  const bobAnalytics = await reqJson(baseUrl, `/api/workflows/${wfId}/analytics`, { token: tokenB });
  assert.equal(bobAnalytics.status, 404);

  // Connect SSE stream for Alice (direct handler invocation — the returned
  // Response carries the live ReadableStream exactly as the Next runtime serves it)
  const sseResp = await dispatch('GET', `/api/workflows/${wfId}/logs/stream`, {
    token: tokenA,
    headers: { Accept: 'text/event-stream' },
  });
  assert.equal(sseResp.status, 200);
  assert.ok(sseResp.headers.get('content-type')?.includes('text/event-stream'));

  const reader = (sseResp.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';

  const readUntil = async (predicate: (text: string) => boolean) => {
    const deadline = Date.now() + 4000;
    while (!predicate(sseBuffer) && Date.now() < deadline) {
      const chunk = await reader.read();
      if (chunk.done) break;
      sseBuffer += decoder.decode(chunk.value, { stream: true });
    }
    assert.ok(predicate(sseBuffer), `Timed out waiting for SSE payload; got:\n${sseBuffer}`);
  };

  // Initial snapshot frame arrives immediately
  await readUntil((txt) => txt.includes('event: snapshot'));

  // Trigger a succeeding run while stream is open and verify live SSE events arrive
  const run1 = await reqJson(baseUrl, `/api/workflows/${wfId}/run`, {
    method: 'POST',
    token: tokenA,
    body: { triggerData: { batch: 1 } },
  });
  assert.equal(run1.status, 200);
  assert.equal((run1.json.execution as { status: string }).status, 'succeeded');

  await readUntil(
    (txt) =>
      txt.includes('event: log') &&
      txt.includes('execution_succeeded') &&
      txt.includes('event: status')
  );

  await reader.cancel().catch(() => {});

  // Add a Stop/Error node that intentionally fails so analytics reflect 1 success + 1 failure
  const failingGraph: WorkflowGraph = {
    nodes: [
      {
        id: 'trigger_1',
        type: 'trigger',
        version: 1,
        position: { x: 100, y: 100 },
        data: {
          label: 'Manual Trigger',
          nodeType: 'manual_trigger',
          config: {},
        },
      },
      {
        id: 'stop_err_1',
        type: 'action',
        version: 1,
        position: { x: 350, y: 100 },
        data: {
          label: 'Intentional Failure',
          nodeType: 'stop_error',
          config: { outcome: 'error', message: 'Simulated failure for analytics' },
        },
      },
    ],
    edges: [
      { id: 'e_fail', source: 'trigger_1', target: 'stop_err_1', sourceHandle: 'out', targetHandle: 'in' },
    ],
  };

  const patchFail = await reqJson(baseUrl, `/api/workflows/${wfId}`, {
    method: 'PATCH',
    token: tokenA,
    body: { graph: failingGraph },
  });
  assert.equal(patchFail.status, 200);

  const run2 = await reqJson(baseUrl, `/api/workflows/${wfId}/run`, {
    method: 'POST',
    token: tokenA,
    body: {},
  });
  assert.equal(run2.status, 200);
  assert.equal((run2.json.execution as { status: string }).status, 'failed');

  // Verify /logs endpoint returns info and error logs with level filtering
  const allLogsRes = await reqJson(baseUrl, `/api/workflows/${wfId}/logs`, { token: tokenA });
  assert.equal(allLogsRes.status, 200);
  const allLogs = allLogsRes.json.logs as Array<{ severity: string; execution_status: string }>;
  assert.ok(allLogs.some((l) => l.severity === 'info' && l.execution_status === 'succeeded'));
  assert.ok(allLogs.some((l) => l.severity === 'error' && l.execution_status === 'failed'));

  const errorLogsRes = await reqJson(baseUrl, `/api/workflows/${wfId}/logs?level=error`, { token: tokenA });
  assert.equal(errorLogsRes.status, 200);
  const errorLogs = errorLogsRes.json.logs as Array<{ severity: string }>;
  assert.ok(errorLogs.length >= 1);
  assert.ok(errorLogs.every((l) => l.severity === 'error'));

  // Verify /analytics endpoint returns 30-day execution frequency and 50% success / 50% failure rate
  const analyticsRes = await reqJson(baseUrl, `/api/workflows/${wfId}/analytics?days=30`, { token: tokenA });
  assert.equal(analyticsRes.status, 200);
  assert.equal(analyticsRes.json.days, 30);
  assert.equal(analyticsRes.json.totalRuns, 2);
  assert.equal(analyticsRes.json.succeededRuns, 1);
  assert.equal(analyticsRes.json.failedRuns, 1);
  assert.equal(analyticsRes.json.overallSuccessRate, 50);
  assert.equal(analyticsRes.json.overallFailureRate, 50);
  assert.equal((analyticsRes.json.points as unknown[]).length, 30);
});
