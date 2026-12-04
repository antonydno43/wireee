# Porting & API conventions (READ FULLY BEFORE WRITING ROUTES)

This document defines how the Express API (`server/routes/api.ts` — legacy,
being deleted) is ported to Next.js App Router route handlers under
`src/app/api/**`, and how ALL application database code is written.

## 1. Database access — `withUser` + `DbClient`

All SQL goes through the async client (`server/db`). NEVER use `node:sqlite`
or a Postgres driver directly in routes.

```ts
import { withUser, parseJsonCol, dbBool, dbNum } from '@/server/db';

return withAuth(request, async (auth) => {
  return withUser(auth.userId, async (db) => {
    const row = await db.get<{ id: string; name: string }>(
      'SELECT id, name FROM workflows WHERE id = ? AND workspace_id = ?',
      id, auth.workspaceId
    );
    ...
  });
});
```

Rules:
- `?` placeholders only (translated to `$n` for Postgres automatically).
- Boolean literals in SQL: use `TRUE` / `FALSE` (e.g. `WHERE enabled = TRUE`),
  and bind booleans as JS `true` / `false` — never `1` / `0`.
- JSON columns (graph_definition, validation_result, trigger_data, metadata,
  tags, ...): SQLite returns TEXT, Postgres returns parsed objects. Always
  read via `parseJsonCol<T>(value, fallback)`; always WRITE with
  `JSON.stringify(...)`.
- `withUser(auth.userId, ...)` — one per request. Do NOT open a second
  `withUser` inside an existing one (it throws for different users).
- Pre-auth lookups (webhook ingress, OAuth callback, cron, share links,
  billing webhooks) use the helpers in `server/db/rpc.ts` (SECURITY DEFINER
  functions in Postgres mode) — see existing exports there.

## 2. Route handler shape

Every route file:

```ts
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { withAuth, fail, json, parseJsonBody, rateLimit, clientIp } from '@/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) { ... }
```

Mapping from Express:
- `req.params.id` → `const { id } = await params;` (Next 15+: `params` is a
  Promise — signature: `(request: NextRequest, { params }: { params: Promise<{ id: string }> })`)
- `req.query.x` → `new URL(request.url).searchParams.get('x')`
- `req.body` (json) → `const body = await parseJsonBody<T>(request);` then
  `if (!body) return fail(400, 'Invalid request body.')`
- `res.json(x)` → `return json(x)` / `NextResponse.json(x)`
- `res.status(404).json({ error })` → `return fail(404, 'message')`
- `req.auth` → the `auth: AuthContext` argument of `withAuth(request, async (auth) => ...)`
- `rateLimit('auth', 20, 60_000)` → `const limited = rateLimit(request, 'auth', 20, 60_000); if (limited) return limited;`
- cookies: `setSessionCookie(response, token, request)` / `clearSessionCookie(response, request)`
  from `@/server/middleware/auth`
- file uploads: see `request.arrayBuffer()` / `await request.formData()` — the
  legacy handler used `express.raw({ type: '*/*' })`; read the raw body with
  `Buffer.from(await request.arrayBuffer())`.

## 3. Shared helpers (DO NOT re-implement)

From `@/server/api-helpers`:
- `getWorkspacePlan(db, workspaceId)` — now returns a Promise: `await`
- `getWorkspaceUsage(db, workspaceId)`
- `serializeVersionRow(row)` — handles JSON columns correctly
- `syncWorkflowTriggers(db, workspaceId, workflowId, versionId, graph, active)` — await it
- `updateAccountSchema`, `folderSchema`

From `@/server/db/store` (now async where noted):
- `newId()`, `nowIso()`, `getCurrentBillingPeriod()` — pure, sync
- `await incrementWorkspaceUsage(db, wsId, executionsDelta, nodeOpsDelta, storageDelta)`
- `await writeAuditLog(db, wsId, actorUserId, action, resourceType, resourceId, metadata)`

Engine (ALL async — always `await`, pass `db` from `withUser`):
- `runWorkflowExecution`, `resumeOrRetryExecution`, `getExecutionDetail`,
  `executeSingleNode` from `@/server/engine/executor`
- `simulateTemplateDryRun` from `@/server/engine/templateDryRun`

Others: `executionEventBus` (`@/server/engine/event-bus`),
`claimDueSchedules`/`validateCronAndComputeNext` (`@/server/scheduler/dispatcher`),
`testConnectionCredentials` (`@/server/connectors/adapters`),
Razorpay + resend helpers unchanged (see their legacy imports in api.ts).

## 4. SSE (Server-Sent Events) route pattern

```ts
const stream = new ReadableStream({ start(controller) { ... } , cancel() { ... } });
return new NextResponse(stream, {
  headers: {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  },
});
```
Do all database reads BEFORE constructing the stream (the Postgres
transaction must not stay open while streaming).

## 5. File layout

`/api/workflows/:id/versions` → `src/app/api/workflows/[id]/versions/route.ts`
`/api/internal/scheduler/dispatch` → `src/app/api/internal/scheduler/dispatch/route.ts`
etc. — one folder per path segment, one `route.ts` per folder, one exported
function (GET/POST/PATCH/DELETE/PUT) per method.

## 6. Do not touch

- `server/db/*` (facade, rpc, store) — foundation, already done
- `server/middleware/auth.ts`, `server/http.ts`, `server/api-helpers.ts`
- `server/engine/executor.ts`, `server/scheduler/dispatcher.ts`,
  `server/notifications/resend-notifier.ts` — owned by the features agent
- `src/**` — frontend, owned by the frontend agents
- The legacy `server/routes/api.ts` stays untouched (port FROM it; it gets
  deleted after the port is verified)
