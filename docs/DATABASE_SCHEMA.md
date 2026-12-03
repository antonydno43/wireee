# Database Schema & Manual Supabase Migrations

The PostgreSQL schema lives in a single consolidated baseline under `supabase/migrations/`:
- `supabase/migrations/0001_initial_schema.sql`: Complete schema (identity, workspaces, workflows/versions, connections, schedules + dispatch claims, webhooks, executions/steps/events, files, notifications, billing, API keys, audit logs), scale indexes, and the hardened RLS model. The former 0002–0005 files were folded into it (none had ever been applied).

## Core Tables
- `users`: Account identity and `scrypt` password hashes.
- `workspaces`: Personal workspace with `owner_user_id UUID NOT NULL UNIQUE` enforcing one workspace per user, plus onboarding tour completion tracking.
- `sessions` & `password_resets`: SHA-256 hashed session and reset tokens.
- `workflow_folders`, `workflows`, `workflow_versions`: Draft/published immutable snapshots and validation results.
- `executions`, `execution_steps`, `execution_events`: Full run audit trail, input/output JSON snapshots, timing, and `wait_delay` `resume_at` checkpoints.
- `connections`, `oauth_states`: AES-256-GCM encrypted integration credentials and CSRF OAuth2 state nonces.
- `schedules`, `schedule_dispatch_claims`: Cron schedules (`origin` = `graph` for schedule_trigger-node-owned rows rebuilt on workflow save, `manual` for user-created rows that survive graph re-syncs) and unique `execution_key` (`schedule_id:slot_iso`) locking to prevent duplicate cronjob.org runs.
- `webhook_endpoints`, `webhook_deliveries`: Per-workflow public webhook paths, encrypted signing secrets, and delivery logs.
- `billing_subscriptions`, `usage_records`: Plan tier (`free`, `starter`, `pro`) and monthly execution/operation/storage counters.
- `notification_preferences`, `notification_deliveries`, `api_keys`, `workspace_files`, `audit_logs`.

## Row Level Security Model
- RLS is enabled on every table; `anon`/`authenticated` (PostgREST) have no policies and all grants revoked.
- The backend connects with a least-privilege `app_backend` role, calls the SECURITY DEFINER helpers (`authenticate_session`, `authenticate_api_key`, `get_login_user`, `get_password_reset`), and asserts `SET LOCAL app.user_id` per transaction; policies scope every row to the workspaces owned by that user.
- Full details are documented in the migration file header.

## Applying Migrations Manually
1. Open your Supabase project SQL Editor (or run `supabase db push` via Supabase CLI).
2. Execute `supabase/migrations/0001_initial_schema.sql`.
3. Create the app login role (`CREATE ROLE wireee_app LOGIN PASSWORD '...'; GRANT app_backend TO wireee_app;`) and verify the private `workspace-files` bucket exists.
