-- ============================================================================
-- Wireee / Flow Studio — Initial PostgreSQL & Supabase Migration (consolidated)
-- ============================================================================
-- SUPERSEDES the former 0001–0005 files. None of the old migrations were ever
-- applied anywhere, so they were consolidated into this single, idempotent
-- baseline instead of stacking corrections on a wrong foundation.
--
-- WHAT CHANGED vs. THE OLD 0001–0005, AND WHY
-- --------------------------------------------
-- 1. The old migrations assumed Supabase Auth (a `profiles` table keyed to
--    `auth.users`, a `handle_new_user()` trigger, and RLS policies keyed to
--    `auth.uid()`). The application does NOT use Supabase Auth: it implements
--    its own session auth (scrypt password hashing, SHA-256-hashed session
--    tokens, `fs_live_` API keys) stored in `users` / `sessions` /
--    `password_resets`. Those tables now exist here, `profiles` is gone, and
--    the trigger is gone.
-- 2. RLS is keyed to the application's own identity instead of `auth.uid()`:
--    a least-privilege `app_backend` role + `SET LOCAL app.user_id` per
--    transaction (the standard multi-tenant GUC pattern for pooled
--    connections at very large scale). PostgREST roles (anon / authenticated)
--    are fully locked out: zero policies for them, all grants revoked.
-- 3. Columns the app actually reads/writes but the old migrations missed:
--    `users.email_verified`, `users.avatar_url`, and (new in this revision)
--    `schedules.origin` — 'graph' rows are rebuilt by workflow saves while
--    'manual' rows are user-owned and survive graph re-syncs.
-- 4. `webhook_deliveries.execution_id` now has a real FK (ON DELETE SET NULL);
--    the old file left it a bare UUID.
-- 5. Scale hardening for 10⁹+ workflow rows:
--    - BIGINT counters/durations (usage_records, execution durations) so they
--      can never overflow 32-bit INTEGER.
--    - Hot-path partial indexes: the dispatcher scan (`schedules` WHERE
--      enabled) and the waiting-execution resume scan (`executions` WHERE
--      status='waiting') index only the tiny hot subset of a billion-row table.
--    - Full composite indexes for every query the API issues (workspace +
--      created_at, workflow + created_at, workspace + status + created_at,
--      webhook deliveries per endpoint, sessions per user, ...).
--    - UNIQUE constraints doing real work: idempotent dispatch claims
--      (`execution_key`), one workspace per owner, one folder name per
--      workspace, one version number per workflow, one key/token hash.
--
-- CONNECTION CONTRACT (read this before deploying)
-- -------------------------------------------------
-- The backend must connect with a login role that has `app_backend` granted:
--     CREATE ROLE wireee_app LOGIN PASSWORD '...';
--     GRANT app_backend TO wireee_app;
-- Per request/transaction it must:
--   1. Resolve the caller identity with the SECURITY DEFINER helpers below
--      (authenticate_session / authenticate_api_key / get_login_user /
--      get_password_reset) — these are the ONLY privileged reads in the model.
--   2. `SET LOCAL app.user_id = '<uuid>'` inside the transaction.
-- Every policy then scopes rows to that user's workspaces. Unset/malformed
-- `app.user_id` fails CLOSED (NULL predicate → zero rows).
-- SIGNUP (the one pre-identity write path): the backend generates the new
-- user's UUID, runs `SET LOCAL app.user_id = '<new user uuid>'` in the signup
-- transaction, and then inserts the users + workspaces rows. Both INSERTs pass
-- the WITH CHECK predicates above (id = app_user_id() and
-- owner_user_id = app_user_id()) without weakening the model with an
-- anonymous-insert policy.
--
-- NOTE ON THE TABLE OWNER: connecting as the table owner (e.g. Supabase's
-- `postgres` role) bypasses RLS by PostgreSQL design. The lockdown below is
-- what protects the PostgREST surface (anon / authenticated) and any
-- least-privilege app role. Do not connect the application as `postgres`
-- if you want the policies enforced.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 01. USERS & SESSION AUTH (application-managed; replaces old profiles model)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,                -- scrypt "salt:hex", verified in the app
  avatar_url TEXT,
  email_verified BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,            -- SHA-256 of the raw session token
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.password_resets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,            -- SHA-256 of the raw reset token
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 02. WORKSPACES (strictly one personal workspace per owner; no teams)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Personal Workspace',
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  default_retention_days INTEGER NOT NULL DEFAULT 30 CHECK (default_retention_days >= 1),
  guided_tour_completed BOOLEAN NOT NULL DEFAULT false,       -- was 0002
  guided_tour_completed_at TIMESTAMPTZ,                       -- was 0002
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.workflow_folders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, name)
);

-- ============================================================================
-- 03. WORKFLOWS & IMMUTABLE VERSIONS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.workflows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  folder_id UUID REFERENCES public.workflow_folders(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'inactive', 'archived')),
  is_favorite BOOLEAN NOT NULL DEFAULT false,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,                    -- was 0003
  -- Deliberately bare UUIDs (no FK): versions cascade from workflow deletes,
  -- and a circular FK workflows <-> workflow_versions would make cascade
  -- ordering ambiguous. Integrity is maintained by the application layer.
  current_draft_version_id UUID,
  published_version_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.workflow_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id UUID NOT NULL REFERENCES public.workflows(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  graph_definition JSONB NOT NULL,
  validation_result JSONB NOT NULL DEFAULT '{"valid": true, "errors": [], "warnings": []}'::jsonb,
  snapshot_label TEXT NOT NULL DEFAULT '',                    -- was 0003
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  UNIQUE (workflow_id, version_number)
);

-- ============================================================================
-- 04. ENCRYPTED CONNECTIONS VAULT (AES-256-GCM ciphertext only, never plaintext)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  connection_name TEXT NOT NULL,
  encrypted_credentials TEXT NOT NULL,
  encryption_version INTEGER NOT NULL DEFAULT 1,
  connection_status TEXT NOT NULL DEFAULT 'configuration_required'
    CHECK (connection_status IN ('connected', 'configuration_required', 'expired', 'error')),
  masked_hint TEXT NOT NULL DEFAULT '',
  last_tested_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 05. SCHEDULES & ATOMIC DISPATCH CLAIMS (cronjob.org-style pull dispatcher)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  workflow_id UUID NOT NULL REFERENCES public.workflows(id) ON DELETE CASCADE,
  workflow_version_id UUID NOT NULL REFERENCES public.workflow_versions(id) ON DELETE CASCADE,
  cron_expression TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  next_run_at TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ,
  start_date TIMESTAMPTZ,
  end_date TIMESTAMPTZ,
  enabled BOOLEAN NOT NULL DEFAULT true,
  -- 'graph' schedules are owned by schedule_trigger nodes and rebuilt on every
  -- workflow save/publish; 'manual' schedules are created by the user in the
  -- Schedules page and MUST survive graph re-syncs.
  origin TEXT NOT NULL DEFAULT 'graph' CHECK (origin IN ('graph', 'manual')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.schedule_dispatch_claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id UUID NOT NULL REFERENCES public.schedules(id) ON DELETE CASCADE,
  -- "scheduleId:slotIso" — the UNIQUE constraint makes external cron dispatch
  -- idempotent: concurrent dispatchers cannot double-fire the same slot.
  execution_key TEXT NOT NULL UNIQUE,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 06. WEBHOOK ENDPOINTS (deliveries are defined after executions, which they reference)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.webhook_endpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  workflow_id UUID NOT NULL REFERENCES public.workflows(id) ON DELETE CASCADE,
  public_identifier TEXT NOT NULL UNIQUE,     -- hot public-ingress lookup key
  encrypted_signing_secret TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 07. EXECUTIONS, STEPS & EVENTS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.executions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  workflow_id UUID NOT NULL REFERENCES public.workflows(id) ON DELETE CASCADE,
  workflow_version_id UUID NOT NULL REFERENCES public.workflow_versions(id) ON DELETE RESTRICT,
  trigger_type TEXT NOT NULL,
  trigger_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled', 'timed_out')),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  duration_ms BIGINT,                          -- BIGINT: safe for multi-day executions
  resume_at TIMESTAMPTZ,
  checkpoint_state JSONB,
  error JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.execution_steps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  execution_id UUID NOT NULL REFERENCES public.executions(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  node_type TEXT NOT NULL,
  node_label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'waiting', 'succeeded', 'failed', 'skipped', 'cancelled')),
  input_data JSONB,
  output_data JSONB,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  duration_ms BIGINT,
  error JSONB
);

CREATE TABLE IF NOT EXISTS public.execution_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  execution_id UUID NOT NULL REFERENCES public.executions(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  node_id TEXT,
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warn', 'error')),
  event_type TEXT NOT NULL,
  message TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Defined after executions because of the execution_id FK
CREATE TABLE IF NOT EXISTS public.webhook_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  webhook_endpoint_id UUID NOT NULL REFERENCES public.webhook_endpoints(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  execution_id UUID REFERENCES public.executions(id) ON DELETE SET NULL,
  method TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  request_headers JSONB NOT NULL DEFAULT '{}'::jsonb,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 08. WORKSPACE FILES METADATA (file bytes live in local disk / object storage)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.workspace_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  execution_id UUID REFERENCES public.executions(id) ON DELETE SET NULL,
  storage_path TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  retention_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 09. NOTIFICATIONS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.notification_preferences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, notification_type)
);

CREATE TABLE IF NOT EXISTS public.notification_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'skipped')),
  provider_message_id TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 10. USAGE & BILLING (Razorpay)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.usage_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  billing_period_start TIMESTAMPTZ NOT NULL,
  billing_period_end TIMESTAMPTZ NOT NULL,
  execution_count BIGINT NOT NULL DEFAULT 0,   -- BIGINT: monthly counters at scale
  node_operation_count BIGINT NOT NULL DEFAULT 0,
  storage_bytes BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, billing_period_start)
);

CREATE TABLE IF NOT EXISTS public.billing_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL UNIQUE REFERENCES public.workspaces(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'razorpay',
  customer_reference TEXT,
  subscription_reference TEXT,
  plan_id TEXT NOT NULL DEFAULT 'free' CHECK (plan_id IN ('free', 'starter', 'pro')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'authenticated', 'pending', 'halted', 'cancelled', 'expired')),
  current_period_start TIMESTAMPTZ NOT NULL DEFAULT now(),
  current_period_end TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '30 days'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 11. API KEYS, OAUTH STATES & AUDIT LOGS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,              -- SHA-256 of the raw fs_live_ key
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.oauth_states (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  state_token TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 12. INDEXES (every query the API actually issues; hot paths use PARTIAL
--     indexes so billion-row tables only index their tiny hot subsets)
-- ============================================================================

-- Workflows
CREATE INDEX IF NOT EXISTS idx_workflows_workspace ON public.workflows(workspace_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_workflows_folder ON public.workflows(folder_id) WHERE folder_id IS NOT NULL;
-- Server-side tag filtering (currently client-side per workspace; GIN is ready
-- when the list API moves `tags @> '["x"]'` into SQL at scale).
CREATE INDEX IF NOT EXISTS idx_workflows_tags ON public.workflows USING gin(tags);

-- Versions
CREATE INDEX IF NOT EXISTS idx_versions_workflow ON public.workflow_versions(workflow_id, version_number DESC);

-- Connections
CREATE INDEX IF NOT EXISTS idx_connections_workspace ON public.connections(workspace_id, provider);

-- Schedules: the dispatcher hot path only scans ENABLED rows due next — a
-- partial index keeps it O(due schedules), not O(all schedules).
CREATE INDEX IF NOT EXISTS idx_schedules_due ON public.schedules(next_run_at) WHERE enabled;
CREATE INDEX IF NOT EXISTS idx_schedules_workspace ON public.schedules(workspace_id, created_at DESC);

-- Executions: list / per-workflow / status-filtered stats / waiting-resume
CREATE INDEX IF NOT EXISTS idx_executions_workspace ON public.executions(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_executions_workflow_created ON public.executions(workflow_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_executions_ws_status_created ON public.executions(workspace_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_executions_waiting ON public.executions(resume_at)
  WHERE status = 'waiting' AND resume_at IS NOT NULL;

-- Steps & events
CREATE INDEX IF NOT EXISTS idx_execution_steps_exec ON public.execution_steps(execution_id);
CREATE INDEX IF NOT EXISTS idx_execution_events_exec ON public.execution_events(execution_id, created_at);
CREATE INDEX IF NOT EXISTS idx_execution_events_ws_created ON public.execution_events(workspace_id, created_at DESC);

-- Webhooks: deliveries "last 10 per endpoint" lookup
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_endpoint ON public.webhook_deliveries(webhook_endpoint_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_webhook_endpoints_ws_enabled ON public.webhook_endpoints(workspace_id, enabled);

-- Auth & keys
CREATE INDEX IF NOT EXISTS idx_sessions_user ON public.sessions(user_id);            -- kill-all-sessions on password reset
CREATE INDEX IF NOT EXISTS idx_api_keys_workspace ON public.api_keys(workspace_id);  -- key management list

-- Audit
CREATE INDEX IF NOT EXISTS idx_audit_logs_workspace ON public.audit_logs(workspace_id, created_at DESC);

-- ============================================================================
-- 13. ROW LEVEL SECURITY — deny-by-default, application-identity scoped
-- ============================================================================
-- Model:
--   * RLS ENABLED on every table. No policies exist for anon/authenticated and
--     all their table grants are revoked below → PostgREST sees nothing.
--   * A least-privilege `app_backend` role holds the policies. The backend
--     sets `app.user_id` per transaction; policies scope every row to the
--     workspaces owned by that user.
--   * The only privileged reads are the SECURITY DEFINER bootstrap functions
--     in section 14 (session/API-key/password verification), granted ONLY to
--     app_backend.
-- ============================================================================

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.password_resets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.schedule_dispatch_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.execution_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.execution_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.usage_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- The application role. Created here (before the policies, which reference it)
-- as NOLOGIN; the backend connects with its own login role granted app_backend:
--     CREATE ROLE wireee_app LOGIN PASSWORD '...';
--     GRANT app_backend TO wireee_app;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_backend') THEN
    CREATE ROLE app_backend NOLOGIN;
  END IF;
END $$;

-- Current application user, asserted by the backend via
-- `SET LOCAL app.user_id = '<uuid>'`. Returns NULL when unset → every policy
-- below fails closed. STABLE + PARALLEL SAFE so planners can optimize.
CREATE OR REPLACE FUNCTION public.app_user_id()
RETURNS UUID
LANGUAGE sql STABLE PARALLEL SAFE
AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '')::uuid
$$;

-- Self-scoped identity tables
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'users' AND policyname = 'users_app') THEN
    CREATE POLICY users_app ON public.users FOR ALL TO app_backend
      USING (id = public.app_user_id()) WITH CHECK (id = public.app_user_id());
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'sessions' AND policyname = 'sessions_app') THEN
    CREATE POLICY sessions_app ON public.sessions FOR ALL TO app_backend
      USING (user_id = public.app_user_id()) WITH CHECK (user_id = public.app_user_id());
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'password_resets' AND policyname = 'password_resets_app') THEN
    CREATE POLICY password_resets_app ON public.password_resets FOR ALL TO app_backend
      USING (user_id = public.app_user_id()) WITH CHECK (user_id = public.app_user_id());
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workspaces' AND policyname = 'workspaces_app') THEN
    CREATE POLICY workspaces_app ON public.workspaces FOR ALL TO app_backend
      USING (owner_user_id = public.app_user_id())
      WITH CHECK (owner_user_id = public.app_user_id());
  END IF;

END $$;

-- Workspace-scoped data tables. The uncorrelated IN-subquery is planned as an
-- InitPlan (evaluated once per statement, not per row) and is additionally
-- scoped by RLS on workspaces itself — two independent barriers.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workflow_folders' AND policyname = 'workflow_folders_app') THEN
    CREATE POLICY workflow_folders_app ON public.workflow_folders FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workflows' AND policyname = 'workflows_app') THEN
    CREATE POLICY workflows_app ON public.workflows FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workflow_versions' AND policyname = 'workflow_versions_app') THEN
    CREATE POLICY workflow_versions_app ON public.workflow_versions FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'connections' AND policyname = 'connections_app') THEN
    CREATE POLICY connections_app ON public.connections FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'schedules' AND policyname = 'schedules_app') THEN
    CREATE POLICY schedules_app ON public.schedules FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'webhook_endpoints' AND policyname = 'webhook_endpoints_app') THEN
    CREATE POLICY webhook_endpoints_app ON public.webhook_endpoints FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'webhook_deliveries' AND policyname = 'webhook_deliveries_app') THEN
    CREATE POLICY webhook_deliveries_app ON public.webhook_deliveries FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'executions' AND policyname = 'executions_app') THEN
    CREATE POLICY executions_app ON public.executions FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'execution_steps' AND policyname = 'execution_steps_app') THEN
    CREATE POLICY execution_steps_app ON public.execution_steps FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'execution_events' AND policyname = 'execution_events_app') THEN
    CREATE POLICY execution_events_app ON public.execution_events FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workspace_files' AND policyname = 'workspace_files_app') THEN
    CREATE POLICY workspace_files_app ON public.workspace_files FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'notification_preferences' AND policyname = 'notification_preferences_app') THEN
    CREATE POLICY notification_preferences_app ON public.notification_preferences FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'notification_deliveries' AND policyname = 'notification_deliveries_app') THEN
    CREATE POLICY notification_deliveries_app ON public.notification_deliveries FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'usage_records' AND policyname = 'usage_records_app') THEN
    CREATE POLICY usage_records_app ON public.usage_records FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'billing_subscriptions' AND policyname = 'billing_subscriptions_app') THEN
    CREATE POLICY billing_subscriptions_app ON public.billing_subscriptions FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'api_keys' AND policyname = 'api_keys_app') THEN
    CREATE POLICY api_keys_app ON public.api_keys FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'oauth_states' AND policyname = 'oauth_states_app') THEN
    CREATE POLICY oauth_states_app ON public.oauth_states FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

END $$;

-- Least privilege: the app only ever INSERTs audit logs (no reads/updates).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'audit_logs' AND policyname = 'audit_logs_insert_app') THEN
    CREATE POLICY audit_logs_insert_app ON public.audit_logs FOR INSERT TO app_backend
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  -- Least privilege: claims are write-once (INSERT) and pruned (DELETE);
  -- the dispatcher never SELECTs or UPDATEs them. The ledger itself carries no
  -- workspace_id column (it is a pure schedule_id + execution_key idempotency
  -- ledger), so the policies scope through schedules -> workspaces instead.
  -- The uncorrelated IN-subquery is planned as an InitPlan (once per statement).
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'schedule_dispatch_claims' AND policyname = 'dispatch_claims_insert_app') THEN
    CREATE POLICY dispatch_claims_insert_app ON public.schedule_dispatch_claims FOR INSERT TO app_backend
      WITH CHECK (schedule_id IN (
        SELECT s.id FROM public.schedules s
        JOIN public.workspaces w ON w.id = s.workspace_id
        WHERE w.owner_user_id = public.app_user_id()
      ));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'schedule_dispatch_claims' AND policyname = 'dispatch_claims_delete_app') THEN
    CREATE POLICY dispatch_claims_delete_app ON public.schedule_dispatch_claims FOR DELETE TO app_backend
      USING (schedule_id IN (
        SELECT s.id FROM public.schedules s
        JOIN public.workspaces w ON w.id = s.workspace_id
        WHERE w.owner_user_id = public.app_user_id()
      ));
  END IF;
END $$;


-- ============================================================================
-- 14. AUTHENTICATION BOOTSTRAP (SECURITY DEFINER) — the ONLY privileged reads
-- ============================================================================
-- Pre-auth lookups cannot be RLS-scoped (the caller's identity is what we are
-- still determining), so they go through these fixed-definition functions
-- instead of raw table access. REVOKE from PUBLIC/anon/authenticated; EXECUTE
-- granted ONLY to app_backend.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.authenticate_session(p_token_hash text)
RETURNS TABLE (user_id uuid, email text, full_name text, workspace_id uuid, workspace_name text, workspace_timezone text, expires_at timestamptz)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public
AS $$
  SELECT u.id, u.email, u.full_name, w.id, w.name, w.timezone, s.expires_at
  FROM public.sessions s
  JOIN public.users u ON u.id = s.user_id
  JOIN public.workspaces w ON w.owner_user_id = u.id
  WHERE s.token_hash = p_token_hash;
$$;

CREATE OR REPLACE FUNCTION public.authenticate_api_key(p_key_hash text)
RETURNS TABLE (key_id uuid, user_id uuid, email text, full_name text, workspace_id uuid, workspace_name text, workspace_timezone text)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public
AS $$
  SELECT k.id, u.id, u.email, u.full_name, w.id, w.name, w.timezone
  FROM public.api_keys k
  JOIN public.workspaces w ON w.id = k.workspace_id
  JOIN public.users u ON u.id = w.owner_user_id
  WHERE k.key_hash = p_key_hash AND k.revoked_at IS NULL;
$$;

CREATE OR REPLACE FUNCTION public.get_login_user(p_email text)
RETURNS TABLE (id uuid, email text, full_name text, password_hash text)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public
AS $$
  SELECT u.id, u.email, u.full_name, u.password_hash
  FROM public.users u
  WHERE u.email = lower(p_email);
$$;

CREATE OR REPLACE FUNCTION public.get_password_reset(p_token_hash text)
RETURNS TABLE (id uuid, user_id uuid, expires_at timestamptz, used_at timestamptz)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public
AS $$
  SELECT r.id, r.user_id, r.expires_at, r.used_at
  FROM public.password_resets r
  WHERE r.token_hash = p_token_hash;
$$;

REVOKE ALL ON FUNCTION public.app_user_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.authenticate_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.authenticate_api_key(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_login_user(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_password_reset(text) FROM PUBLIC;

-- ============================================================================
-- 15. GRANTS & POSTGREST LOCKDOWN
-- ============================================================================

GRANT USAGE ON SCHEMA public TO app_backend;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_backend;
GRANT EXECUTE ON FUNCTION public.app_user_id() TO app_backend;
GRANT EXECUTE ON FUNCTION public.authenticate_session(text) TO app_backend;
GRANT EXECUTE ON FUNCTION public.authenticate_api_key(text) TO app_backend;
GRANT EXECUTE ON FUNCTION public.get_login_user(text) TO app_backend;
GRANT EXECUTE ON FUNCTION public.get_password_reset(text) TO app_backend;

-- Fully lock the auto-provisioned PostgREST roles out of every table and
-- function. On a plain PostgreSQL instance (no anon/authenticated roles) this
-- is skipped. Combined with "no policies for those roles", PostgREST cannot
-- read, write, or even describe the data — defence in depth on top of RLS.
DO $$
BEGIN
  REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
  REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public
    REVOKE ALL ON TABLES FROM anon, authenticated;
EXCEPTION WHEN undefined_object OR others THEN
  RAISE NOTICE 'PostgREST role lockdown skipped (non-Supabase deployment): %', SQLERRM;
END $$;

-- ============================================================================
-- 16. STORAGE BUCKET (optional, for a future Supabase-Storage port)
-- ============================================================================
-- The current application stores file bytes on local disk under
-- `.data/workspace-files/<workspace>/` with metadata in workspace_files. This
-- private bucket is pre-provisioned for the storage-backend port; it has no
-- public policies because PostgREST access is fully revoked above.
DO $$
BEGIN
  INSERT INTO storage.buckets (id, name, public)
  VALUES ('workspace-files', 'workspace-files', false)
  ON CONFLICT (id) DO NOTHING;
EXCEPTION WHEN others THEN
  RAISE NOTICE 'Storage bucket provisioning skipped (no Supabase storage schema): %', SQLERRM;
END $$;
