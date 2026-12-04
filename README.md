# Flow Studio

Flow Studio is a visual workflow automation platform built with **Next.js 16 (App Router)**, React 19, TypeScript, Tailwind CSS 4, React Flow (`@xyflow/react`), a dual-dialect database layer (**local SQLite** in development, **Supabase PostgreSQL with full Row-Level Security** in production), Resend email, Razorpay billing, and centralized **cronjob.org** scheduling.

## Architecture Highlights
- **Supabase Auth + local auth (dual-mode)**: In production, signups/logins go through Supabase Auth — Supabase sends the built-in signup confirmation email (the ONLY mail Supabase sends). Every other email (execution alerts, member invitations, approval-gate links) goes through Resend. Locally, the app's own session auth (scrypt + SHA-256 session tokens) runs with zero configuration.
- **Team Workspaces**: workspace members with `admin`/`editor`/`viewer` roles, email invitations, and additive RLS member policies on every workspace-scoped table.
- **42 Executable Nodes + Canvas Notes**: triggers (manual/schedule/webhook), HTTP, webhook response, 8 control-flow nodes, 20 data transformations, core connectors (Resend, Supabase, Slack, Discord, Google, Microsoft), **approval gates**, **call-workflow (sub-workflows)**, **data store append/query** — plus non-executing **sticky notes**.
- **20 New Platform Features**: public sharing links, team members & invitations, approval gates, sub-workflows, workspace environment variables (`{{env.NAME}}`), data store tables, in-app notification center, workflow trash (soft delete + restore/purge), per-workflow concurrency limits & queueing, version diff viewer, personal template library, connection health monitoring (auto-tests), global maintenance pause, audit log viewer, scheduler observability, TOTP two-factor auth, session manager, execution retention auto-purge, n8n workflow import, sticky notes.
- **Billion-row-scale RLS model**: deny-by-default policies, a least-privilege `app_backend` role, per-request `SET LOCAL app.user_id` (transaction-scoped GUC), partial hot-path indexes, and SECURITY DEFINER bootstrap functions for every pre-auth path.
- **Durable execution engine**: DAG execution with retries, `wait_delay` checkpoints, approval-gate parking, concurrency queueing, parent/child sub-workflow executions, SSE live log streaming.
- **Encrypted credential vault** (AES-256-GCM), **SSRF firewall**, safe AST expression engine (zero `eval`).
- **cronjob.org centralized scheduler**: one idempotent, atomically-claimed `POST /api/internal/scheduler/dispatch` endpoint drives schedules, resumes, queue pickups, connection auto-tests, and retention purges.

## Quick Start
```bash
bun install
bun run db:push     # initialize the local SQLite database
bun run dev         # http://localhost:3000
```

## Testing & Verification
```bash
bun run test         # 53 tests: core modules + engine + full API isolation suite
bun run lint
bun run typecheck
```

## Production (Vercel + Supabase + cronjob.org + Resend)
See **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)** for the complete step-by-step
guide (Supabase migrations + role, Vercel environment variables, Supabase Auth
signup emails, Resend domain, cronjob.org job, Google/Microsoft/Slack OAuth,
Razorpay billing).

## Documentation
See `/docs/` — architecture, API reference, feature spec, credential security,
node specifications, connector development, troubleshooting, and deployment.
Database migrations live in `supabase/migrations/` (0001 baseline + 0002
collaboration/platform features; always additive — never edit an applied file).
