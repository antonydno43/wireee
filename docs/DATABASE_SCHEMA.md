# Database Schema & Manual Supabase Migrations

The PostgreSQL schema is organized into additive manual migrations under `supabase/migrations/`:
- `supabase/migrations/0001_initial_schema.sql`: Initial schema, indexes, and RLS policies.
- `supabase/migrations/0002_guided_tour_state.sql`: Adds `guided_tour_completed` and `guided_tour_completed_at` columns to `public.workspaces`.

## Core Tables
- `users`: Account identity and `scrypt` password hashes.
- `workspaces`: Personal workspace with `owner_user_id UUID NOT NULL UNIQUE` enforcing one workspace per user, plus onboarding tour completion tracking.
- `sessions` & `password_resets`: SHA-256 hashed session and reset tokens.
- `workflow_folders`, `workflows`, `workflow_versions`: Draft/published immutable snapshots and validation results.
- `executions`, `execution_steps`, `execution_events`: Full run audit trail, input/output JSON snapshots, timing, and `wait_delay` `resume_at` checkpoints.
- `connections`, `oauth_states`: AES-256-GCM encrypted integration credentials and CSRF OAuth2 state nonces.
- `schedules`, `schedule_dispatch_claims`: Cron schedules and unique `execution_key` (`schedule_id:slot_iso`) locking to prevent duplicate cronjob.org runs.
- `webhook_endpoints`, `webhook_deliveries`: Per-workflow public webhook paths, encrypted signing secrets, and delivery logs.
- `billing_subscriptions`, `usage_records`: Plan tier (`free`, `starter`, `pro`) and monthly execution/operation/storage counters.
- `notification_preferences`, `notification_deliveries`, `api_keys`, `workspace_files`, `audit_logs`.

## Applying Migrations Manually
1. Open your Supabase project SQL Editor (or run `supabase db push` via Supabase CLI).
2. Execute `supabase/migrations/0001_initial_schema.sql`, then `supabase/migrations/0002_guided_tour_state.sql` in order.
3. Verify RLS is enabled on all workspace-owned tables via `is_workspace_owner(workspace_id)` and that the private `workspace-files` bucket exists.
