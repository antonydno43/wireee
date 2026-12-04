-- ============================================================================
-- Flow Studio — 0002: Collaboration & Platform Features (additive over 0001)
-- ============================================================================
-- ADDITIVE-ONLY companion to 0001_initial_schema.sql, which stays untouched.
-- Everything in this file is safe to apply repeatedly on top of a database
-- that has 0001: every CREATE TABLE / CREATE INDEX / ALTER TABLE uses
-- IF NOT EXISTS, every CREATE POLICY (in this file AND in 0001) is guarded
-- by a pg_policies existence check (bare CREATE POLICY made re-runs fail
-- with "policy ... already exists", so both files now guard), every
-- function is CREATE OR REPLACE, and every grant/revoke is naturally
-- idempotent.
--
-- WHAT THIS MIGRATION ADDS (one entry per FEATURES_SPEC.md feature):
--   F01 Public sharing links ...... table workflow_shares
--                                  + definer get_public_share(p_token)
--   F02 Team members & invites ... tables workspace_members + workspace_invitations,
--                                  member-access RLS policies (<table>_members) on
--                                  EVERY workspace-scoped table
--                                  + definer resolve_workspace_invitation(p_token_hash)
--   F03 Approval gates ........... table execution_gates
--                                  + definer resolve_public_gate(p_token)
--   F04 Sub-workflows ............. executions.parent_execution_id (bare UUID)
--   F05 Environment variables .... table workspace_variables
--   F06 Data store ................ tables data_store_tables + data_store_rows
--   F07 In-app notifications ..... table in_app_notifications
--   F08 Soft delete & trash ...... workflows.deleted_at
--   F09 Concurrency & queueing ... workflows.max_concurrent_runs + overflow_policy
--   F13 Personal templates ....... table user_templates
--   F14 Connection health ........ connections.auto_test_enabled,
--                                  table connection_test_history,
--                                  definer get_auto_test_connections(p_now)
--   F15 Global pause ............. workspaces.paused
--   F16 Audit log viewer .......... SELECT policy audit_logs_select_app
--   F17 Scheduler observability ... table scheduler_runs,
--                                  definers claim_due_schedules(...) +
--                                  record_scheduler_run(...)
--   F18 TOTP two-factor .......... users.totp_secret + users.totp_enabled,
--                                  table user_recovery_codes
--   F19 Session manager .......... sessions.user_agent
--   (+ users.supabase_user_id — Postgres parity with the column the SQLite
--    schema already maintains, with the same partial-unique index)
--   F10 sticky notes / F11 n8n import / F12 version diff / F20 retention
--   enforcement need no schema changes (graph-side or app-side only).
--
-- RLS MODEL (unchanged from 0001): least-privilege app_backend role, per
-- transaction `SET LOCAL app.user_id`, every policy fails closed when the GUC
-- is unset. New tables follow the exact 0001 policy shapes:
--   * workspace-scoped tables get an owner-scoped FOR ALL policy
--     (`<table>_app`), identical in shape to 0001's;
--   * F02 adds an additive member-access policy (`<table>_members`) so users
--     who are members of a workspace (via workspace_members) get the same
--     row access its owner has. Role semantics (viewer/editor/admin) stay
--     APP-LEVEL as the spec demands.
--
-- THREE deliberate additions beyond the spec's policy list, each REQUIRED to
-- make F02 actually function under RLS, each explained at its definition:
--   1. workspace_members_own (SELECT-only, user-scoped) — without it, every
--      `<table>_members` subquery on workspace_members is itself RLS-filtered
--      by workspace_members_app to workspaces the CALLER owns, so members
--      would always resolve zero rows and see nothing.
--   2. NO workspace_members_members policy — it would reference
--      workspace_members from its own policy expression, which PostgreSQL
--      rejects at query time with "infinite recursion detected in policy".
--   3. users_members (SELECT-only) — GET /api/members must join member
--      email/full_name from users, which users_app (id = app_user_id()) hides
--      from the workspace owner.
--
-- PUBLIC / SYSTEM PATHS: section 16 adds the SECURITY DEFINER bootstrap
-- functions in the 0001 section-14 style (fixed search_path, REVOKE from
-- PUBLIC, EXECUTE granted only to app_backend). They are the only privileged
-- reads/writes beyond 0001's auth bootstrappers.
-- ============================================================================

-- ============================================================================
-- 01. ADDITIVE COLUMNS ON EXISTING TABLES
-- ============================================================================

-- Supabase-Auth identity link (parity with the SQLite schema's column of the
-- same name): production signups can flow through Supabase Auth and the app
-- links auth.users ids to application users. Partial UNIQUE — at most one
-- local user per Supabase identity, app-managed users stay NULL.
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS supabase_user_id UUID;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_supabase_id
  ON public.users(supabase_user_id) WHERE supabase_user_id IS NOT NULL;

-- F18 (TOTP): RFC 6238 base32 secret (app-encrypted at rest by the caller)
-- and the enablement flag. `totp_enabled` only flips after a verified code.
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS totp_secret TEXT;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT false;

-- F19 (session manager): captured at login so the security page can list
-- "active devices". Empty for all pre-existing sessions.
ALTER TABLE public.sessions ADD COLUMN IF NOT EXISTS user_agent TEXT NOT NULL DEFAULT '';

-- F15 (global pause / maintenance mode): dispatcher skips schedules of
-- paused workspaces; webhook ingress answers 503; manual runs stay allowed.
ALTER TABLE public.workspaces ADD COLUMN IF NOT EXISTS paused BOOLEAN NOT NULL DEFAULT false;

-- F08 (soft delete & trash): trashed workflows keep versions and stay
-- restorable for 30 days; every list/query adds `deleted_at IS NULL`.
ALTER TABLE public.workflows ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

-- F09 (per-workflow concurrency & queueing): NULL/absent = unlimited.
-- 'queue' parks over-limit runs as queued executions, 'reject' refuses them.
ALTER TABLE public.workflows ADD COLUMN IF NOT EXISTS max_concurrent_runs INTEGER CHECK (max_concurrent_runs >= 1);
ALTER TABLE public.workflows ADD COLUMN IF NOT EXISTS overflow_policy TEXT NOT NULL DEFAULT 'queue'
  CHECK (overflow_policy IN ('queue', 'reject'));

-- F04 (sub-workflows): parent link for call_workflow executions. Deliberately
-- a bare UUID (no FK) — the chain is app-maintained and children outlive
-- neither parent hard-deletes nor cascade ambiguity.
ALTER TABLE public.executions ADD COLUMN IF NOT EXISTS parent_execution_id UUID;
-- Insertion-order column for execution_steps (the Postgres port of SQLite's
-- implicit rowid ordering; backfills to NULL for pre-existing rows which sort
-- first under NULLS-FIRST ASC).
ALTER TABLE public.execution_steps ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;

-- F14 (connection health monitoring): opt-in periodic credential tests.
ALTER TABLE public.connections ADD COLUMN IF NOT EXISTS auto_test_enabled BOOLEAN NOT NULL DEFAULT false;

-- ============================================================================
-- 02. TEAM MEMBERSHIP & INVITATIONS (F02)
-- ============================================================================

-- Workspace members. The OWNER is implicitly 'admin' and is NEVER stored here
-- (0001 keeps exactly one personal workspace per owner_user_id). Roles are
-- advisory to the app: viewers may read everything, editors may mutate
-- workflows/connections/schedules, admins additionally manage members.
CREATE TABLE IF NOT EXISTS public.workspace_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, user_id)
);

-- Pending/decided invitations. `token_hash` is SHA-256 hex of the raw invite
-- token (app convention, see server/security/crypto.ts hashApiKey); the raw
-- token is emailed once inside ${APP_URL}/#/login?invite=<raw-token>.
CREATE TABLE IF NOT EXISTS public.workspace_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 03. PUBLIC SHARING LINKS (F01)
-- ============================================================================

-- One share row per link; re-creating a share revokes the previous one
-- (app-managed "one active share per workflow"). `share_token` is the raw
-- `sh_` + 32-hex token that appears in ${APP_URL}/#/share/<token> — it is a
-- public identifier, not a secret, so it is stored as-is (like
-- webhook_endpoints.public_identifier). `version_id` is a bare UUID on
-- purpose: it pins the shared snapshot, mirroring 0001's deliberately bare
-- workflows.current_draft_version_id / published_version_id.
CREATE TABLE IF NOT EXISTS public.workflow_shares (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  workflow_id UUID NOT NULL REFERENCES public.workflows(id) ON DELETE CASCADE,
  version_id UUID NOT NULL,
  share_token TEXT NOT NULL UNIQUE,
  allow_execution_stats BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ
);

-- ============================================================================
-- 04. APPROVAL GATES (F03)
-- ============================================================================

-- A pending row is created when an execution reaches an `approval_gate`
-- node; the execution parks with status 'waiting' (resume_at NULL) until the
-- approver opens ${APP_URL}/#/gate/<raw-token>?action=approve|reject.
-- `token_hash` is SHA-256 hex of the raw gate token (same convention as
-- sessions / api_keys / password_resets).
CREATE TABLE IF NOT EXISTS public.execution_gates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  execution_id UUID NOT NULL REFERENCES public.executions(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  approver_email TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL UNIQUE,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 05. WORKSPACE ENVIRONMENT VARIABLES (F05)
-- ============================================================================

-- AES-256-GCM ciphertext via encryptCredentialPayload (never plaintext).
-- `name` is validated by the app (zod) AND here: ^[A-Z][A-Z0-9_]{1,49}$ so
-- the executor's `env` expression context always gets valid identifiers.
CREATE TABLE IF NOT EXISTS public.workspace_variables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (name ~ '^[A-Z][A-Z0-9_]{1,49}$'),
  encrypted_value TEXT NOT NULL,
  masked_hint TEXT NOT NULL DEFAULT '',
  is_secret BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, name)
);

-- ============================================================================
-- 06. DATA STORE (F06)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.data_store_tables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, name)
);

-- Append-only rows; the 10,000-rows-per-table cap and oldest-first pruning are
-- enforced by the app on insert.
CREATE TABLE IF NOT EXISTS public.data_store_rows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id UUID NOT NULL REFERENCES public.data_store_tables(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 07. IN-APP NOTIFICATION CENTER (F07)
-- ============================================================================

-- Bell dropdown rows; `link` is a hash route like '#/executions/<id>'.
CREATE TABLE IF NOT EXISTS public.in_app_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('execution_failed', 'execution_succeeded', 'gate_pending',
                                     'member_joined', 'connection_error', 'share_created', 'system')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 08. PERSONAL TEMPLATE LIBRARY (F13)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.user_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  graph_definition JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 09. CONNECTION TEST HISTORY (F14)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.connection_test_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id UUID NOT NULL REFERENCES public.connections(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  success BOOLEAN NOT NULL,
  error TEXT,
  latency_ms INTEGER,
  tested_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 10. TOTP RECOVERY CODES (F18)
-- ============================================================================

-- One-time recovery codes; consuming a code sets used_at. `code_hash` is
-- SHA-256 hex of the raw 8-char code (same hashing convention as above).
CREATE TABLE IF NOT EXISTS public.user_recovery_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 11. SCHEDULER OBSERVABILITY (F17)
-- ============================================================================

-- One row per dispatcher pass. Written ONLY by record_scheduler_run()
-- (SECURITY DEFINER) — see section 13 for why it deliberately carries no
-- policies at all.
CREATE TABLE IF NOT EXISTS public.scheduler_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ran_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed INTEGER NOT NULL,
  dispatched INTEGER NOT NULL,
  resumed INTEGER NOT NULL,
  queued_started INTEGER NOT NULL DEFAULT 0,
  connections_tested INTEGER NOT NULL DEFAULT 0,
  purged INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL,
  errors TEXT NOT NULL DEFAULT ''
);

-- ============================================================================
-- 12. INDEXES (0001 naming: idx_<table>_<cols>; hot paths stay partial)
-- ============================================================================

-- F02: members of a user (member-access policies resolve through this),
-- invitations list per workspace. (workspace_id lookups on workspace_members
-- are covered by the UNIQUE (workspace_id, user_id) constraint index.)
CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON public.workspace_members(user_id);
CREATE INDEX IF NOT EXISTS idx_workspace_invitations_workspace ON public.workspace_invitations(workspace_id, created_at DESC);

-- F01: per-workflow/per-workspace share listings; the token lookup is covered
-- by the share_token UNIQUE constraint.
CREATE INDEX IF NOT EXISTS idx_workflow_shares_workspace ON public.workflow_shares(workspace_id);
CREATE INDEX IF NOT EXISTS idx_workflow_shares_workflow ON public.workflow_shares(workflow_id);

-- F03: pending-gate scan (GET /api/gates?status=pending) and the workspace
-- list ordered by creation.
CREATE INDEX IF NOT EXISTS idx_execution_gates_status ON public.execution_gates(status);
CREATE INDEX IF NOT EXISTS idx_execution_gates_workspace ON public.execution_gates(workspace_id, created_at DESC);

-- F06: hot path — newest rows of a store table (the only access pattern).
CREATE INDEX IF NOT EXISTS idx_data_store_rows_table_created ON public.data_store_rows(table_id, created_at DESC);

-- F07: bell dropdown list + the unread badge count (partial index keeps only
-- the tiny unread hot subset, exactly like 0001's idx_executions_waiting).
CREATE INDEX IF NOT EXISTS idx_in_app_notifications_workspace_created
  ON public.in_app_notifications(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_in_app_notifications_unread
  ON public.in_app_notifications(workspace_id, created_at DESC) WHERE read_at IS NULL;

-- F13: template library listing, most recently updated first.
CREATE INDEX IF NOT EXISTS idx_user_templates_workspace_updated ON public.user_templates(workspace_id, updated_at DESC);

-- F14: "last 50 test results" per connection.
CREATE INDEX IF NOT EXISTS idx_connection_test_history_connection ON public.connection_test_history(connection_id, tested_at DESC);

-- F18: recovery-code consumption / listing for the current user.
CREATE INDEX IF NOT EXISTS idx_user_recovery_codes_user ON public.user_recovery_codes(user_id);

-- F17: "last 20 runs" health table.
CREATE INDEX IF NOT EXISTS idx_scheduler_runs_ran_at ON public.scheduler_runs(ran_at DESC);

-- ============================================================================
-- 13. ROW LEVEL SECURITY — enable + owner-scoped policies on new tables
-- ============================================================================
-- Same model as 0001: RLS enabled everywhere, policies only for app_backend,
-- everything fails closed on an unset `app.user_id`. scheduler_runs keeps RLS
-- enabled but gets NO policies at all: it is system-written only by the
-- record_scheduler_run() definer and must stay invisible even to app_backend
-- (deny-by-default; /api/scheduler/status reads it through a privileged
-- connection, not through app_backend policies).
-- ============================================================================

ALTER TABLE public.workspace_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.execution_gates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_variables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_store_tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_store_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.in_app_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connection_test_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scheduler_runs ENABLE ROW LEVEL SECURITY;

-- Owner-scoped policies, byte-for-byte the 0001 uncorrelated IN-subquery
-- pattern (planned as an InitPlan, evaluated once per statement, additionally
-- scoped by RLS on workspaces itself — two independent barriers).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workspace_members' AND policyname = 'workspace_members_app') THEN
    CREATE POLICY workspace_members_app ON public.workspace_members FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workspace_invitations' AND policyname = 'workspace_invitations_app') THEN
    CREATE POLICY workspace_invitations_app ON public.workspace_invitations FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workflow_shares' AND policyname = 'workflow_shares_app') THEN
    CREATE POLICY workflow_shares_app ON public.workflow_shares FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'execution_gates' AND policyname = 'execution_gates_app') THEN
    CREATE POLICY execution_gates_app ON public.execution_gates FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workspace_variables' AND policyname = 'workspace_variables_app') THEN
    CREATE POLICY workspace_variables_app ON public.workspace_variables FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'data_store_tables' AND policyname = 'data_store_tables_app') THEN
    CREATE POLICY data_store_tables_app ON public.data_store_tables FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'data_store_rows' AND policyname = 'data_store_rows_app') THEN
    CREATE POLICY data_store_rows_app ON public.data_store_rows FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'in_app_notifications' AND policyname = 'in_app_notifications_app') THEN
    CREATE POLICY in_app_notifications_app ON public.in_app_notifications FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'user_templates' AND policyname = 'user_templates_app') THEN
    CREATE POLICY user_templates_app ON public.user_templates FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'connection_test_history' AND policyname = 'connection_test_history_app') THEN
    CREATE POLICY connection_test_history_app ON public.connection_test_history FOR ALL TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;

  -- F18: recovery codes are user-scoped (no workspace dimension), exactly
  -- like sessions / password_resets in 0001.
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'user_recovery_codes' AND policyname = 'user_recovery_codes_app') THEN
    CREATE POLICY user_recovery_codes_app ON public.user_recovery_codes FOR ALL TO app_backend
      USING (user_id = public.app_user_id())
      WITH CHECK (user_id = public.app_user_id());
  END IF;

  -- F02 enabler #1: members must be able to READ their own membership rows.
  -- Policy subqueries run under the caller's RLS, so without this SELECT
  -- policy every <table>_members predicate below resolves its subquery
  -- against workspace_members_app and finds ZERO rows for a non-owner
  -- member. SELECT-only by design: membership writes (invite/accept/role
  -- changes) go through the owner-scoped workspace_members_app policy, never
  -- through a self-service path.
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workspace_members' AND policyname = 'workspace_members_own') THEN
    CREATE POLICY workspace_members_own ON public.workspace_members FOR SELECT TO app_backend
      USING (user_id = public.app_user_id());
  END IF;

  -- F02 enabler #3: GET /api/members joins member email/full_name from users;
  -- users_app (id = app_user_id()) hides other users from the owner. This
  -- SELECT-only policy exposes exactly the users that hold a membership in
  -- one of the caller's workspaces — nothing else, and nothing on unset GUC.
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'users' AND policyname = 'users_members') THEN
    CREATE POLICY users_members ON public.users FOR SELECT TO app_backend
      USING (id IN (
        SELECT m.user_id FROM public.workspace_members m
        WHERE m.workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id())
      ));
  END IF;
END $$;

-- ============================================================================
-- 14. MEMBER ACCESS POLICIES (F02, additive on every workspace-scoped table)
-- ============================================================================
-- Identical template for every table that carries a workspace_id: a user who
-- is a member of a workspace gets the same FOR ALL row access its owner has.
-- The uncorrelated IN-subquery is planned as an InitPlan (once per statement)
-- and is scoped by workspace_members_own + workspace_members_app above.
--
-- NOTE — there is intentionally NO `workspace_members_members` policy: it
-- would reference workspace_members from its own policy expression, which
-- PostgreSQL rejects with "infinite recursion detected in policy". Membership
-- rows are covered by workspace_members_app (owner) + workspace_members_own
-- (self-read), which is everything the endpoints need.
--
-- NOTE — billing_subscriptions is deliberately excluded (billing stays
-- owner-only per F02: "editors everything except members/billing/account
-- deletion"), and audit_logs only gains the owner-scoped SELECT policy in
-- section 15.
-- ============================================================================

DO $$
BEGIN
  -- ---- 0001 tables -------------------------------------------------------
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workflow_folders' AND policyname = 'workflow_folders_members') THEN
    CREATE POLICY workflow_folders_members ON public.workflow_folders FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workflows' AND policyname = 'workflows_members') THEN
    CREATE POLICY workflows_members ON public.workflows FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workflow_versions' AND policyname = 'workflow_versions_members') THEN
    CREATE POLICY workflow_versions_members ON public.workflow_versions FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'connections' AND policyname = 'connections_members') THEN
    CREATE POLICY connections_members ON public.connections FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'schedules' AND policyname = 'schedules_members') THEN
    CREATE POLICY schedules_members ON public.schedules FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'webhook_endpoints' AND policyname = 'webhook_endpoints_members') THEN
    CREATE POLICY webhook_endpoints_members ON public.webhook_endpoints FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'webhook_deliveries' AND policyname = 'webhook_deliveries_members') THEN
    CREATE POLICY webhook_deliveries_members ON public.webhook_deliveries FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'executions' AND policyname = 'executions_members') THEN
    CREATE POLICY executions_members ON public.executions FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'execution_steps' AND policyname = 'execution_steps_members') THEN
    CREATE POLICY execution_steps_members ON public.execution_steps FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'execution_events' AND policyname = 'execution_events_members') THEN
    CREATE POLICY execution_events_members ON public.execution_events FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workspace_files' AND policyname = 'workspace_files_members') THEN
    CREATE POLICY workspace_files_members ON public.workspace_files FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'notification_preferences' AND policyname = 'notification_preferences_members') THEN
    CREATE POLICY notification_preferences_members ON public.notification_preferences FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'notification_deliveries' AND policyname = 'notification_deliveries_members') THEN
    CREATE POLICY notification_deliveries_members ON public.notification_deliveries FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'usage_records' AND policyname = 'usage_records_members') THEN
    CREATE POLICY usage_records_members ON public.usage_records FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'api_keys' AND policyname = 'api_keys_members') THEN
    CREATE POLICY api_keys_members ON public.api_keys FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'oauth_states' AND policyname = 'oauth_states_members') THEN
    CREATE POLICY oauth_states_members ON public.oauth_states FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  -- ---- 0002 tables -------------------------------------------------------
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workspace_invitations' AND policyname = 'workspace_invitations_members') THEN
    CREATE POLICY workspace_invitations_members ON public.workspace_invitations FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workflow_shares' AND policyname = 'workflow_shares_members') THEN
    CREATE POLICY workflow_shares_members ON public.workflow_shares FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'execution_gates' AND policyname = 'execution_gates_members') THEN
    CREATE POLICY execution_gates_members ON public.execution_gates FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workspace_variables' AND policyname = 'workspace_variables_members') THEN
    CREATE POLICY workspace_variables_members ON public.workspace_variables FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'data_store_tables' AND policyname = 'data_store_tables_members') THEN
    CREATE POLICY data_store_tables_members ON public.data_store_tables FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'data_store_rows' AND policyname = 'data_store_rows_members') THEN
    CREATE POLICY data_store_rows_members ON public.data_store_rows FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'in_app_notifications' AND policyname = 'in_app_notifications_members') THEN
    CREATE POLICY in_app_notifications_members ON public.in_app_notifications FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'user_templates' AND policyname = 'user_templates_members') THEN
    CREATE POLICY user_templates_members ON public.user_templates FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'connection_test_history' AND policyname = 'connection_test_history_members') THEN
    CREATE POLICY connection_test_history_members ON public.connection_test_history FOR ALL TO app_backend
      USING (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()))
      WITH CHECK (workspace_id IN (SELECT m.workspace_id FROM public.workspace_members m WHERE m.user_id = public.app_user_id()));
  END IF;
END $$;

-- ============================================================================
-- 15. AUDIT LOG VIEWER (F16) — additive owner-scoped SELECT policy
-- ============================================================================
-- 0001's audit_logs_insert_app stays untouched (least privilege: the app only
-- ever INSERTs audit rows through it). F16's viewer additionally needs an
-- owner-scoped read policy; members are intentionally NOT granted audit
-- access (the Settings → Audit Log tab is owner/admin territory).
-- ============================================================================
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'audit_logs' AND policyname = 'audit_logs_select_app') THEN
    CREATE POLICY audit_logs_select_app ON public.audit_logs FOR SELECT TO app_backend
      USING (workspace_id IN (SELECT w.id FROM public.workspaces w WHERE w.owner_user_id = public.app_user_id()));
  END IF;
END $$;

-- ============================================================================
-- 16. SECURITY DEFINER BOOTSTRAP FUNCTIONS (0001 section-14 style)
-- ============================================================================
-- Public / pre-identity / system paths that cannot be RLS-scoped. All are
-- fixed search_path = public, REVOKEd from PUBLIC, EXECUTE granted ONLY to
-- app_backend. Read helpers are STABLE; the three writers (claim_due_schedules,
-- apply_billing_event, record_scheduler_run) are VOLATILE.
-- ============================================================================

-- F01: GET /api/shares/[token] (public, no auth). Returns the non-revoked
-- share joined with its (non-deleted) workflow. Beyond the share row fields,
-- it also returns the version's graph_definition (the endpoint renders the
-- shared graph) and the workspace owner_user_id (the endpoint adopts that
-- identity to compute the optional execution stats when
-- allow_execution_stats = true — withSystem table access sees zero rows).
CREATE OR REPLACE FUNCTION public.get_public_share(p_token text)
RETURNS TABLE (token text, workflow_name text, description text, created_at timestamptz,
               allow_execution_stats boolean, version_id uuid, workflow_id uuid,
               graph_definition jsonb, owner_user_id uuid)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public
AS $$
  SELECT sh.share_token, w.name, w.description, sh.created_at, sh.allow_execution_stats,
         sh.version_id, sh.workflow_id, v.graph_definition, ws.owner_user_id
  FROM public.workflow_shares sh
  JOIN public.workflows w ON w.id = sh.workflow_id AND w.deleted_at IS NULL
  JOIN public.workspaces ws ON ws.id = sh.workspace_id
  LEFT JOIN public.workflow_versions v ON v.id = sh.version_id
  WHERE sh.share_token = p_token
    AND sh.revoked_at IS NULL;
$$;

-- F03: POST /api/gates/[token]/decide (public decide-by-token). `p_token` is
-- the RAW gate token from the email link; token_hash is its SHA-256 hex
-- (app convention: crypto.createHash('sha256').update(raw).digest('hex')).
-- The hash uses the CORE built-in sha256() (pg_catalog, PG 11+) instead of
-- pgcrypto's digest(): hosted platforms like Supabase install pgcrypto into
-- the `extensions` schema, so digest() is invisible to a function that pins
-- SET search_path = public and CREATE fails with
-- 42883: function digest(text, unknown) does not exist.
-- sha256(convert_to(p_token, 'UTF8')) is byte-identical to
-- digest(p_token, 'sha256') and to the Node.js convention above.
-- Only PENDING gates resolve; the caller checks the workflow/execution state
-- and performs the decide + resume under the returned owner identity.
CREATE OR REPLACE FUNCTION public.resolve_public_gate(p_token text)
RETURNS TABLE (id uuid, workspace_id uuid, execution_id uuid, node_id text, status text,
               approver_email text, note text, decided_at timestamptz, created_at timestamptz,
               owner_user_id uuid)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public
AS $$
  SELECT g.id, g.workspace_id, g.execution_id, g.node_id, g.status, g.approver_email,
         g.note, g.decided_at, g.created_at, ws.owner_user_id
  FROM public.execution_gates g
  JOIN public.executions e ON e.id = g.execution_id
  JOIN public.workspaces ws ON ws.id = e.workspace_id
  WHERE g.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
    AND g.status = 'pending';
$$;

-- Webhook ingress (already consumed by server/db/rpc.ts). Returns the endpoint
-- row regardless of `enabled` and regardless of workflow soft-delete state —
-- the caller owns those policy decisions (503 on paused workspace, 410/404 on
-- disabled or deleted). Owner identity is included so the caller can adopt it
-- for the scoped execution writes that follow.
CREATE OR REPLACE FUNCTION public.get_webhook_endpoint_by_identifier(p_identifier text)
RETURNS TABLE (id uuid, workspace_id uuid, workflow_id uuid, public_identifier text,
               encrypted_signing_secret text, enabled boolean, owner_user_id uuid)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public
AS $$
  SELECT we.id, we.workspace_id, we.workflow_id, we.public_identifier,
         we.encrypted_signing_secret, we.enabled, ws.owner_user_id
  FROM public.webhook_endpoints we
  JOIN public.workspaces ws ON ws.id = we.workspace_id
  WHERE we.public_identifier = p_identifier;
$$;

-- OAuth callback state resolution (already consumed by server/db/rpc.ts):
-- unexpired states only; the caller marks the state consumed under the
-- returned owner identity.
CREATE OR REPLACE FUNCTION public.resolve_oauth_state(p_state_token text)
RETURNS TABLE (id uuid, workspace_id uuid, provider text, owner_user_id uuid)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public
AS $$
  SELECT os.id, os.workspace_id, os.provider, ws.owner_user_id
  FROM public.oauth_states os
  JOIN public.workspaces ws ON ws.id = os.workspace_id
  WHERE os.state_token = p_state_token
    AND os.expires_at > now();
$$;

-- F02: POST /api/members/accept. The invitee's identity cannot see the
-- invitation row (workspace-scoped), exactly like password resets cannot be
-- seen before login — so the lookup goes through this definer, mirroring
-- 0001's get_password_reset. `p_token_hash` is the SHA-256 hex of the raw
-- invite token (hashed app-side before calling, like getPasswordReset).
-- Returns the invitation regardless of status/expiry — the caller validates
-- pending/unexpired/email-match, then performs the membership INSERT and the
-- invitation 'accepted' update under the returned owner identity.
CREATE OR REPLACE FUNCTION public.resolve_workspace_invitation(p_token_hash text)
RETURNS TABLE (id uuid, workspace_id uuid, email text, role text, status text,
               expires_at timestamptz, created_at timestamptz, owner_user_id uuid)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public
AS $$
  SELECT i.id, i.workspace_id, i.email, i.role, i.status, i.expires_at, i.created_at,
         ws.owner_user_id
  FROM public.workspace_invitations i
  JOIN public.workspaces ws ON ws.id = i.workspace_id
  WHERE i.token_hash = p_token_hash;
$$;

-- F17/F09 dispatcher claim (Postgres port of server/scheduler/dispatcher.ts
-- claimDueSchedules). PURE CLAIM: inserts idempotent dispatch claims and
-- returns the claimed rows — it does NOT advance schedules.next_run_at /
-- last_run_at, because the next cron occurrence must be computed with the
-- app's cron-parser. The caller MUST advance both columns itself right
-- after (under the returned owner identity, which it also uses to create
-- the execution).
--
-- Due-selection semantics copied from the legacy dispatcher plus the two new
-- feature gates: enabled AND due (next_run_at <= p_now), inside the
-- start/end window, workflow still active AND not soft-deleted (F08),
-- workspace not paused (F15), owner still exists. Oldest next_run_at first,
-- at most p_limit rows (a negative/NULL limit claims nothing).
--
-- Atomicity: each claim INSERT relies on the schedule_dispatch_claims
-- execution_key UNIQUE constraint — a concurrent pass that already claimed
-- the same slot raises unique_violation, which is swallowed so the row is
-- simply not returned. The execution_key is
--   <schedule_id> || ':' || <ISO-8601 UTC rendering of the slot>
-- exactly matching the legacy `${row.id}:${row.next_run_at}` produced by
-- Date.toISOString() (UTC, millisecond precision), so both modes derive the
-- same key for the same slot. slot_at is the claimed slot timestamp.
CREATE OR REPLACE FUNCTION public.claim_due_schedules(p_limit integer, p_now timestamptz)
RETURNS TABLE (id uuid, workspace_id uuid, workflow_id uuid, workflow_version_id uuid,
               cron_expression text, timezone text, owner_user_id uuid, slot_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER VOLATILE SET search_path = public
AS $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT s.id AS sched_id, s.workspace_id, s.workflow_id, s.workflow_version_id,
           s.cron_expression, s.timezone, ws.owner_user_id, s.next_run_at AS slot_ts
    FROM public.schedules s
    JOIN public.workflows w ON w.id = s.workflow_id
    JOIN public.workspaces ws ON ws.id = s.workspace_id
    JOIN public.users u ON u.id = ws.owner_user_id
    WHERE s.enabled = TRUE
      AND s.next_run_at IS NOT NULL
      AND s.next_run_at <= p_now
      AND (s.start_date IS NULL OR s.start_date <= p_now)
      AND (s.end_date IS NULL OR s.end_date >= p_now)
      AND w.deleted_at IS NULL
      AND w.status = 'active'
      AND ws.paused = FALSE
    ORDER BY s.next_run_at ASC
    LIMIT GREATEST(COALESCE(p_limit, 0), 0)
  LOOP
    BEGIN
      INSERT INTO public.schedule_dispatch_claims (id, schedule_id, execution_key)
      VALUES (gen_random_uuid(), r.sched_id,
              r.sched_id || ':' || to_char(r.slot_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
      id := r.sched_id;
      workspace_id := r.workspace_id;
      workflow_id := r.workflow_id;
      workflow_version_id := r.workflow_version_id;
      cron_expression := r.cron_expression;
      timezone := r.timezone;
      owner_user_id := r.owner_user_id;
      slot_at := r.slot_ts;
      RETURN NEXT;
    EXCEPTION WHEN unique_violation THEN
      NULL;  -- slot already claimed by a concurrent pass — idempotent skip
    END;
  END LOOP;
END $$;

-- Razorpay subscription webhooks arrive with no user identity; the definer
-- applies the plan/status/period update by subscription_reference. CHECK
-- values are validated via CASE: anything outside the plan/status domains is
-- ignored for that column (keeps the existing row untouched). Unknown
-- reference → the UPDATE simply matches zero rows (no-op).
CREATE OR REPLACE FUNCTION public.apply_billing_event(p_reference text, p_plan text,
                                                      p_status text, p_period_end timestamptz)
RETURNS void
LANGUAGE sql SECURITY DEFINER VOLATILE SET search_path = public
AS $$
  UPDATE public.billing_subscriptions
  SET plan_id = CASE WHEN p_plan IN ('free', 'starter', 'pro') THEN p_plan ELSE plan_id END,
      status = CASE WHEN p_status IN ('active', 'authenticated', 'pending', 'halted', 'cancelled', 'expired')
                    THEN p_status ELSE status END,
      current_period_end = COALESCE(p_period_end, current_period_end),
      updated_at = now()
  WHERE subscription_reference = p_reference;
$$;

-- F14: connection auto-test pass. Returns every auto_test_enabled connection
-- of an unpaused workspace together with its owner identity (the caller
-- adopts it to record history, flip connection_status, and raise the
-- 'connection_error' in-app notification). p_now is accepted for interface
-- symmetry with the dispatcher's reference clock; the pass cadence
-- (minute % 10 === 0) is decided app-side, so no time filter is baked in.
CREATE OR REPLACE FUNCTION public.get_auto_test_connections(p_now timestamptz)
RETURNS TABLE (connection_id uuid, workspace_id uuid, owner_user_id uuid, provider text,
               encrypted_credentials text, encryption_version int)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public
AS $$
  SELECT c.id, c.workspace_id, ws.owner_user_id, c.provider, c.encrypted_credentials,
         c.encryption_version
  FROM public.connections c
  JOIN public.workspaces ws ON ws.id = c.workspace_id AND ws.paused = FALSE
  WHERE c.auto_test_enabled = TRUE;
$$;

-- F17: one row per dispatcher pass. scheduler_runs carries no RLS policies at
-- all (section 13), so this definer is the ONLY writer; /api/scheduler/status
-- reads the table through a privileged connection.
CREATE OR REPLACE FUNCTION public.record_scheduler_run(p_claimed integer, p_dispatched integer,
                                                       p_resumed integer, p_queued_started integer,
                                                       p_connections_tested integer, p_purged integer,
                                                       p_duration_ms integer, p_errors text)
RETURNS void
LANGUAGE sql SECURITY DEFINER VOLATILE SET search_path = public
AS $$
  INSERT INTO public.scheduler_runs
    (id, ran_at, claimed, dispatched, resumed, queued_started, connections_tested,
     purged, duration_ms, errors)
  VALUES
    (gen_random_uuid(), now(), p_claimed, p_dispatched, p_resumed,
     COALESCE(p_queued_started, 0), COALESCE(p_connections_tested, 0), COALESCE(p_purged, 0),
     COALESCE(p_duration_ms, 0), COALESCE(p_errors, ''));
$$;

REVOKE ALL ON FUNCTION public.get_public_share(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_public_gate(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_webhook_endpoint_by_identifier(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_oauth_state(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_workspace_invitation(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_due_schedules(integer, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.apply_billing_event(text, text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_auto_test_connections(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_scheduler_run(integer, integer, integer, integer, integer, integer, integer, text) FROM PUBLIC;

-- F18 (2FA) pre-identity helpers: the login flow must verify TOTP codes and
-- consume recovery codes BEFORE a session exists, so these reads cannot be
-- RLS-scoped. Same SECURITY DEFINER pattern as 0001 section 14.

CREATE OR REPLACE FUNCTION public.get_totp_state(p_email text)
RETURNS TABLE (user_id uuid, totp_secret text, totp_enabled boolean)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public
AS $$
  SELECT u.id, u.totp_secret, u.totp_enabled
  FROM public.users u
  WHERE u.email = lower(p_email) AND u.totp_enabled AND u.totp_secret IS NOT NULL;
$$;

-- One-time recovery code consumption (used at login). Writes, so VOLATILE.
CREATE OR REPLACE FUNCTION public.consume_recovery_code(p_user_id uuid, p_code_hash text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER VOLATILE SET search_path = public
AS $$
DECLARE
  deleted_count integer;
BEGIN
  DELETE FROM public.user_recovery_codes
  WHERE user_id = p_user_id AND code_hash = p_code_hash AND used_at IS NULL;
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.get_totp_state(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.consume_recovery_code(uuid, text) FROM PUBLIC;

-- ============================================================================
-- 17. GRANTS (0001 granted ON ALL TABLES once; tables created later need
--     their own grants — table privileges without a matching policy still
--     resolve to zero rows under RLS, so this weakens nothing)
-- ============================================================================

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.workspace_members, public.workspace_invitations, public.workflow_shares,
  public.execution_gates, public.workspace_variables, public.data_store_tables,
  public.data_store_rows, public.in_app_notifications, public.user_templates,
  public.connection_test_history, public.user_recovery_codes, public.scheduler_runs
TO app_backend;

GRANT EXECUTE ON FUNCTION public.get_public_share(text) TO app_backend;
GRANT EXECUTE ON FUNCTION public.resolve_public_gate(text) TO app_backend;
GRANT EXECUTE ON FUNCTION public.get_webhook_endpoint_by_identifier(text) TO app_backend;
GRANT EXECUTE ON FUNCTION public.resolve_oauth_state(text) TO app_backend;
GRANT EXECUTE ON FUNCTION public.resolve_workspace_invitation(text) TO app_backend;
GRANT EXECUTE ON FUNCTION public.claim_due_schedules(integer, timestamptz) TO app_backend;
GRANT EXECUTE ON FUNCTION public.apply_billing_event(text, text, text, timestamptz) TO app_backend;
GRANT EXECUTE ON FUNCTION public.get_auto_test_connections(timestamptz) TO app_backend;
GRANT EXECUTE ON FUNCTION public.record_scheduler_run(integer, integer, integer, integer, integer, integer, integer, text) TO app_backend;
GRANT EXECUTE ON FUNCTION public.get_totp_state(text) TO app_backend;
GRANT EXECUTE ON FUNCTION public.consume_recovery_code(uuid, text) TO app_backend;
