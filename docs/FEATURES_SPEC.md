# Flow Studio — 20 New Features + Existing-Feature Enhancements (BUILD SPEC)

This is the single source of truth for the 20 new features and the
existing-feature enhancements. Backend table/column names, endpoint paths and
payloads are FIXED here — the schema agent (0002 + SQLite), the engine agent
(executor/dispatcher), the endpoints agent, and the frontend agents must all
implement exactly these contracts.

Design principles (do not deviate):
- RLS model: identical to supabase/migrations/0001 (app_backend role, GUC
  `app.user_id`, workspace-scoped `USING (...) IN (SELECT w.id FROM
  workspaces w WHERE w.owner_user_id = public.app_user_id())` policies).
  ADDITIVE only — 0001 is immutable.
- SQLite (server/db/store.ts initSchema) mirrors every new table/column
  (booleans as INTEGER 0/1, JSON as TEXT).
- All ids are app-generated UUIDs (`newId()`).
- All timestamps ISO strings (`nowIso()`).

---

## F01 — Public Sharing Links
Table `workflow_shares`:
  id UUID PK, workspace_id UUID NOT NULL FK workspaces ON DELETE CASCADE,
  workflow_id UUID NOT NULL FK workflows ON DELETE CASCADE,
  version_id UUID NOT NULL, share_token TEXT NOT NULL UNIQUE,
  allow_execution_stats BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ/TEXT NOT NULL, revoked_at TIMESTAMPTZ/TEXT.
Indexes: (workspace_id), (workflow_id). RLS: workspace-scoped FOR ALL.
Endpoints:
- POST /api/workflows/[id]/share  { allow_execution_stats?: boolean }
  → creates share (token = `sh_` + 32 hex). One active share per workflow:
  revoke previous on re-create. Returns { share: { token, url } } where
  url = `${APP_URL}/#/share/<token>`.
- DELETE /api/workflows/[id]/share → revoke. Returns { ok: true }.
- GET /api/shares/[token] (PUBLIC — no auth; SECURITY DEFINER
  get_public_share(p_token text) in Postgres 0002) →
  { share: { token, workflow_name, description, created_at,
  allow_execution_stats }, graph: WorkflowGraph, stats: {total,succeeded,failed} | null }
  (stats only when allow_execution_stats; revocation/expiry → 404).

## F02 — Team Members & Invitations
Table `workspace_members`:
  id UUID PK, workspace_id FK workspaces ON DELETE CASCADE,
  user_id UUID NOT NULL FK users ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin','editor','viewer')),
  created_at. UNIQUE (workspace_id, user_id).
Table `workspace_invitations`:
  id UUID PK, workspace_id FK CASCADE, email TEXT NOT NULL,
  role TEXT CHECK same, token_hash TEXT NOT NULL UNIQUE,
  status TEXT CHECK ('pending','accepted','revoked','expired'),
  expires_at, created_at.
0002 ALSO adds member-access RLS policies for every workspace-scoped table:
  `CREATE POLICY <table>_members ON <table> FOR ALL TO app_backend
   USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m
     WHERE m.user_id = public.app_user_id())) WITH CHECK (same)` — additive.
Endpoints:
- GET /api/members → { members: [{id, user_id, email, full_name, role,
  created_at}], invitations: [{id, email, role, status, expires_at, created_at}] }
- POST /api/members/invite { email, role: 'admin'|'editor'|'viewer' }
  → creates invitation + sends Resend email with
  `${APP_URL}/#/login?invite=<raw-token>` (raw token shown once in response
  when Resend not configured). Max 20 pending invitations.
- DELETE /api/members/invitations/[id] → revoke.
- PATCH /api/members/[id] { role } → change role.
- DELETE /api/members/[id] → remove member.
- POST /api/members/accept { token } (auth required) → links current user as
  member (creates workspace_members row; invitation → 'accepted').
Role enforcement is APP-LEVEL: viewers may GET everything but not mutate
workflows/connections/schedules (endpoints return 403 'Viewer role is
read-only'); editors everything except members/billing/account deletion.
The OWNER is implicitly 'admin' (never in workspace_members table).

## F03 — Approval Gates (manual pause & approve)
Table `execution_gates`:
  id UUID PK, workspace_id FK CASCADE, execution_id UUID FK executions
  ON DELETE CASCADE, node_id TEXT NOT NULL,
  status TEXT CHECK ('pending','approved','rejected') DEFAULT 'pending',
  approver_email TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL UNIQUE, decided_at TIMESTAMPTZ, created_at.
Node type `approval_gate` (config: approverEmail, note). Executor: when
reached → insert pending gate row, set execution status 'waiting' with
resume_at NULL (parked for manual action), send Resend email to approver with
approve/reject links `${APP_URL}/#/gate/<raw-token>?action=approve|reject`.
Endpoints:
- GET /api/gates?status=pending → { gates: [{...gate, workflow_name,
  execution_id, execution_status}] }
- POST /api/gates/[id]/decide { decision: 'approve'|'reject', note? } (auth)
- POST /api/gates/[token]/decide (PUBLIC via token — SECURITY DEFINER
  resolve_public_gate(p_token text) → gate + owner_user_id) { decision, note? }
  → on approve: mark gate approved, resume execution
  (resumeOrRetryExecution with resume payload {gateNodeId, decision});
  on reject: mark rejected, execution → 'cancelled' with error
  'Rejected at approval gate "<node label>"'.
Executor contract: executions parked at a gate have checkpoint_state with
type 'approval_gate'; resumeOrRetryExecution must support resuming from it.

## F04 — Sub-workflows (call_workflow node)
Node type `call_workflow` (config: targetWorkflowId, waitForCompletion
default true, inputMapping JSON object). Executor: loads target's
published_version graph, cycle-safe (call stack depth max 5, target must not
be an ancestor — track via trigger_data._callStack), runs it inline with the
mapped inputs as trigger_data, output = { outputs, executionId, status }.
`executions.parent_execution_id` (ALTER in 0002, nullable, no FK).
On failure → the calling node fails (normal error path).

## F05 — Environment Variables (workspace secrets)
Table `workspace_variables`:
  id UUID PK, workspace_id FK CASCADE, name TEXT NOT NULL (pattern
  ^[A-Z][A-Z0-9_]{1,49}$), encrypted_value TEXT NOT NULL (AES-GCM via
  encryptCredentialPayload), masked_hint TEXT NOT NULL DEFAULT '',
  is_secret BOOLEAN NOT NULL DEFAULT false, created_at, updated_at,
  UNIQUE (workspace_id, name).
Endpoints: GET /api/variables → { variables: [{id,name,masked_hint,is_secret,
created_at,updated_at}] }; POST /api/variables {name, value, isSecret};
PATCH /api/variables/[id] {value?}; DELETE /api/variables/[id].
Executor: expression context gains `env` object (decrypted values) — resolver
in executor builds env map once per execution. Non-secret values also usable
directly.

## F06 — Data Store (append/query rows)
Table `data_store_tables`: id UUID PK, workspace_id FK CASCADE,
  name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  created_at, UNIQUE (workspace_id, name).
Table `data_store_rows`: id UUID PK, table_id FK data_store_tables
  ON DELETE CASCADE, workspace_id FK CASCADE, data JSONB/TEXT NOT NULL,
  created_at. Index (table_id, created_at DESC). Cap: 10,000 rows per table
  (oldest pruned on insert beyond cap).
Nodes: `data_store_append` (config: tableName, fields: mapping object or
'passthrough' default), `data_store_query` (config: tableName, filter JSON
path-ish = simple equality object, limit default 50, sortDesc default true).
Endpoints: GET /api/data-store/tables; POST /api/data-store/tables {name,
description}; DELETE /api/data-store/tables/[id]; GET
/api/data-store/tables/[id]/rows?limit=50&before=<iso>; POST .../rows {data};
DELETE .../rows (clear). Row_count via COUNT subquery.

## F07 — In-App Notification Center
Table `in_app_notifications`:
  id UUID PK, workspace_id FK CASCADE, type TEXT NOT NULL
  ('execution_failed','execution_succeeded','gate_pending','member_joined',
   'connection_error','share_created','system'),
  title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '' (hash route like '#/executions/<id>'),
  read_at TIMESTAMPTZ, created_at. Index (workspace_id, created_at DESC)
  partial WHERE read_at IS NULL.
Executor/notifier hooks: on execution_failed (always),
execution_succeeded (only when workflow has any notification pref? — keep:
always create), gate pending, connection auto-test failure.
Endpoints: GET /api/in-app-notifications?limit=30&unread_only=0 →
{ notifications, unread_count }; POST /api/in-app-notifications/[id]/read;
POST /api/in-app-notifications/read-all.
Frontend: bell in AppShell, dropdown, poll every 30s, red dot unread badge.

## F08 — Soft Delete & Trash (workflows)
ALTER workflows ADD deleted_at TIMESTAMPTZ/TEXT (nullable).
DELETE /api/workflows/[id] → soft delete (set deleted_at; keep versions).
Every workflow list/query adds `AND deleted_at IS NULL` (also in search,
dashboard counts, stats, bulk). Trash endpoints:
GET /api/workflows/trash/list → { workflows: [...with deleted_at] };
POST /api/workflows/[id]/restore (clears deleted_at);
POST /api/workflows/[id]/purge (HARD delete: versions, schedules,
webhook_endpoints, gates; executions kept but workflow FK... — cascade delete
executions via explicit deletes; use withSystem? NO — run under owner
identity, plain DELETE statements, they cascade via FKs).
Auto-purge: trashed older than 30 days removed by dispatcher pass.
IMPORTANT ROUTE ORDER: `/api/workflows/trash/list` must NOT be captured by
the dynamic `[id]` route — Next.js resolves static segments first
(src/app/api/workflows/trash/list/route.ts wins over [id]).

## F09 — Per-Workflow Concurrency & Queueing
ALTER workflows ADD max_concurrent_runs INTEGER NULL (CHECK >= 1),
overflow_policy TEXT NOT NULL DEFAULT 'queue' CHECK ('queue','reject').
PATCH /api/workflows/[id] accepts these two fields (zod validated).
Run enforcement in runWorkflowExecution (and webhook/dispatch entries):
count executions with status IN ('queued','running','waiting') for the
workflow; if >= max_concurrent_runs: policy 'reject' → 429 error
'Workflow concurrency limit reached' (webhooks log 429 delivery);
policy 'queue' → create execution with status 'queued' +
checkpoint_state {type:'concurrency_queue'}, return it.
Dispatcher pass claims queued executions whose running count dropped below
the limit and starts them (update status running + execute).
max_concurrent_runs NULL/absent = unlimited (current behavior).

## F10 — Canvas Sticky Notes
Node type `sticky_note` (data: { noteText, noteColor: 'amber'|'teal'|'rose'|
'violet'|'slate' }). NOT executed (executor skips; graph-validator treats as
pass-through node like annotation). Included in graph save/version/export/
import + n8n import ignores. Frontend: editor toolbar "Add note" button,
note node renders colored card with textarea inline editing.
No DB changes.

## F11 — Import from n8n
POST /api/workflows/import with { source: 'n8n', name?, data } where data is
an n8n workflow JSON export ({ nodes: [...], connections: {...} }).
Converter (server/workflows/n8n-import.ts): maps n8n node `type` → Flow Studio
node type: n8n-nodes-base.httpRequest → http_request; scheduleTrigger →
schedule_trigger; webhook → webhook_trigger; if → if_condition; switch →
switch_branch; set → set_variable; merge → merge; noOp → annotation;
code → code_transform (best-effort); slack/slackMessage → slack_message (if
registered); emailSend → send_email (if registered); everything else →
annotation node with the original type in the label. n8n connections object
(main edges) → Flow Studio connections. Create the workflow (draft v1) like
the existing import endpoint does; response shape identical to the existing
POST /api/workflows/import.
Frontend: ImportWorkflowModal gains a source toggle "n8n export JSON".

## F12 — Version Diff Viewer
GET /api/workflows/[id]/versions/diff?a=<versionId>&b=<versionId> →
{ a: {version_number, created_at, snapshot_label},
  b: {...},
  nodes: { added: [NodeMeta], removed: [NodeMeta], changed: [{node_id, label,
  fields: [field names changed]}] }, // NodeMeta: {id, label, type}
  connections: { added: [{from,to}], removed: [{from,to}] },
  summary: { added, removed, changed } }
Diff = pure function in server/workflows/graph-diff.ts (node id + config
deep-compare; connections from/to node ids).
Frontend: VersionHistoryPanel "Diff" button → side-by-side modal
(left A, right B, changed nodes highlighted).

## F13 — Personal Template Library
Table `user_templates`: id UUID PK, workspace_id FK CASCADE, name TEXT
NOT NULL, description TEXT NOT NULL DEFAULT '', tags JSONB/TEXT DEFAULT '[]',
graph_definition JSONB/TEXT NOT NULL, created_at, updated_at.
Endpoints: GET /api/user-templates; POST /api/user-templates {name,
description, tags, graphDefinition}; POST /api/user-templates/[id]/instantiate
→ creates a new draft workflow from template (same creation shape as
POST /api/workflows); DELETE /api/user-templates/[id]; PATCH
/api/user-templates/[id] {name?, description?, tags?}.
Frontend: Templates page tab "My Templates" + editor "Save as template".

## F14 — Connection Health Monitoring
ALTER connections ADD auto_test_enabled BOOLEAN NOT NULL DEFAULT false.
Table `connection_test_history`: id UUID PK, connection_id FK connections
ON DELETE CASCADE, workspace_id FK CASCADE, success BOOLEAN NOT NULL,
error TEXT, latency_ms INTEGER, tested_at.
Endpoints: PATCH /api/connections/[id] accepts autoTestEnabled;
GET /api/connections/[id]/history → { history: [...last 50] }.
Dispatcher pass (every ~10 min; tracked via a
`scheduler_runs.last_connection_test_at` or simple modulo on time window —
use: connection auto-tests run when minute % 10 === 0): for enabled
auto_test connections → testConnectionCredentials; record history row;
after 3 consecutive failures → connection_status='error' + in-app
notification 'connection_error'. On first success after failures → status
'connected'.

## F15 — Global Pause / Maintenance Mode
ALTER workspaces ADD paused BOOLEAN NOT NULL DEFAULT false.
POST /api/workspace/pause { paused: boolean } (admin only) →
{ workspace: {paused} }. GET /api/workspace (new) → { workspace: {...all
workspaces columns incl. paused, default_retention_days, timezone, name} }.
Dispatcher skips schedules of paused workspaces; webhook receiver returns
503 'Workspace paused' for paused workspaces; manual run still allowed.
Frontend: Settings danger-zone toggle + amber banner in AppShell when paused.

## F16 — Audit Log Viewer
GET /api/audit-logs?page=1&pageSize=50&action=&resource_type=&since=
→ { logs: [{id, action, resource_type, resource_id, metadata, actor_email,
created_at}], page, page_size, total } (total via COUNT; actor joined from
users). 0002 ADDs a SELECT policy for audit_logs TO app_backend (the 0001
policy is INSERT-only — keep it, add `audit_logs_select_app`).
Frontend: Settings → "Audit Log" tab, filterable table + pagination.

## F17 — Scheduler Observability
Table `scheduler_runs`: id UUID PK, ran_at TIMESTAMPTZ NOT NULL,
claimed INTEGER NOT NULL, dispatched INTEGER NOT NULL, resumed INTEGER
NOT NULL, queued_started INTEGER NOT NULL DEFAULT 0,
connections_tested INTEGER NOT NULL DEFAULT 0, purged INTEGER NOT NULL
DEFAULT 0, duration_ms INTEGER NOT NULL, errors TEXT NOT NULL DEFAULT ''.
GET /api/scheduler/status (admin) → { runs: [...last 20], stats: { due_now,
waiting_now, queued_now, last_run }, cron_hint: 'POST /api/internal/
scheduler/dispatch every minute via cronjob.org with Bearer CRON_SECRET' }.
Frontend: Settings → "Scheduler" tab (runs table + health chips).

## F18 — Two-Factor Authentication (TOTP)
ALTER users ADD totp_secret TEXT, totp_enabled BOOLEAN NOT NULL DEFAULT false.
Table `user_recovery_codes`: id UUID PK, user_id FK users ON DELETE CASCADE,
code_hash TEXT NOT NULL UNIQUE, used_at, created_at.
TOTP: RFC 6238, SHA-1, 6 digits, 30s step, base32 secret (server-generated
20 bytes). QR: otpauth://totp/Flow%20Studio:<email>?secret=<base32>&issuer=
Flow%20Studio — frontend renders QR with the `qrcode` npm package
(client-side data URL) from the secret string.
Endpoints (auth required):
- POST /api/auth/2fa/setup → { secret, otpauth_url } (NOT enabled yet;
stores totp_secret, totp_enabled stays false until verify)
- POST /api/auth/2fa/enable { code } → verifies code, sets totp_enabled,
generates 8 recovery codes (8 chars, random), returns { recovery_codes: [...] }
(only shown once)
- POST /api/auth/2fa/disable { code | recoveryCode } → clears secret+enabled,
deletes recovery codes
- POST /api/auth/2fa/status → { enabled: boolean }
Login flow: POST /api/auth/login accepts optional { totpCode?, recoveryCode? }
— if totp_enabled and missing/invalid code → 401 { error: 'Two-factor code
required.', needs_totp: true } (no token). With valid code → normal response.
Recovery code use consumes it. Rate-limit login already exists.
Supabase-Auth mode: TOTP stays app-level is NOT offered (disable 2FA UI when
providers.supabaseAuth.configured) — endpoints return 400 in that mode.

## F19 — Session Manager (active devices)
ALTER sessions ADD user_agent TEXT NOT NULL DEFAULT ''.
Login records request UA. Endpoints:
GET /api/sessions → { sessions: [{id, user_agent, created_at, expires_at,
current: boolean}] } (current = token_hash of the presented session)
DELETE /api/sessions/[id] (revoke one; not the current one → 400)
POST /api/sessions/revoke-others (all except current).
Supabase-Auth mode: respond { sessions: [], mode: 'supabase' } etc. (graceful).
Frontend: Settings → Security tab → active sessions list + revoke buttons.

## F20 — Execution Retention Auto-Purge
workspaces.default_retention_days EXISTS (0001) — now enforced:
PATCH /api/account accepts { retentionDays?: number (1..3650) } (also keep
existing fullName/avatarUrl fields) → updates workspaces.default_retention_days.
Dispatcher pass: DELETE executions WHERE created_at < now - retention for
each workspace (batch, count purged into scheduler_runs.purged); also delete
workspace_files with retention_expires_at < now.
GET /api/workspace includes default_retention_days. Frontend: Settings →
retention input + hint text.
NOTE: executions with status 'running'/'waiting' are never purged.

---

# Existing-feature ENHANCEMENTS (all agents implement their slice)

E1. Executions list: server-side pagination + filters
   GET /api/executions?page&pageSize&status&workflow_id&search →
   { executions, page, page_size, total, status_counts } (backwards
   compatible: existing params still work; default page=1 pageSize=50).
E2. Workflows list: server-side search/sort/pagination
   GET /api/workflows?search&sort=updated_at|name|created_at&dir=asc|desc
   &page&pageSize&folder_id&status&tag&favorite → adds page/pageSize/total
   to the existing response (keeps existing fields).
E3. Global search now includes user templates + data store tables + audit
   entries (GET /api/search response gains optional sections).
E4. Dashboard: failure breakdown by node type (GET /api/dashboard response
   gains `top_failing_nodes: [{node_type, count}]` from failed
   execution_steps of last 7 days).
E5. Command palette: actions (New workflow, Toggle theme, Go to Data Store,
   Go to Trash) + recent workflows (client-side, from workflows list).
E6. Signup: password strength meter (client-side zxcvbn-lite: length +
   class scoring) — pure frontend.
E7. Health endpoint: include db mode (sqlite|postgres) + uptime seconds.
E8. Logout everywhere: POST /api/auth/logout gains { allDevices?: boolean } —
   deletes all sessions of the user (not API keys).

Route ownership for enhancement edits (wave-2 endpoints agent):
- E1/E2/E3/E4/E7/E8 in the already-ported route files (edit them there).
- E5/E6 in the frontend agents' scope.

# API surface summary (wave-2 endpoints agent)

NEW route files to create (all follow server/PORTING.md):
/api/workflows/[id]/share (POST, DELETE)
/api/shares/[token] (GET, public)
/api/members (GET), /api/members/invite (POST),
/api/members/invitations/[id] (DELETE), /api/members/[id] (PATCH, DELETE),
/api/members/accept (POST)
/api/gates (GET), /api/gates/[id]/decide (POST),
/api/gates/[token]/decide (POST, public — token form `gt_...`; route file
must distinguish id vs token: [token] path is public)
/api/variables (GET, POST), /api/variables/[id] (PATCH, DELETE)
/api/data-store/tables (GET, POST), /api/data-store/tables/[id] (DELETE),
/api/data-store/tables/[id]/rows (GET, POST, DELETE)
/api/in-app-notifications (GET), /api/in-app-notifications/[id]/read (POST),
/api/in-app-notifications/read-all (POST)
/api/workflows/trash/list (GET), /api/workflows/[id]/restore (POST),
/api/workflows/[id]/purge (POST)
/api/user-templates (GET, POST), /api/user-templates/[id] (PATCH, DELETE),
/api/user-templates/[id]/instantiate (POST)
/api/connections/[id]/history (GET)
/api/workspace (GET), /api/workspace/pause (POST)
/api/audit-logs (GET)
/api/scheduler/status (GET)
/api/auth/2fa/setup|enable|disable|status (POST)
/api/sessions (GET), /api/sessions/[id] (DELETE),
/api/sessions/revoke-others (POST)
EDITS to existing ported routes: workflows PATCH (concurrency fields +
F08 filters everywhere), executions list (E1), workflows list (E2 + trash
filters), search (E3), dashboard (E4), health (E7), login/logout (F18/E8),
account PATCH (F20 retentionDays), connections PATCH (autoTestEnabled).
