# Feature Status

| Capability | Status | Notes |
| --- | --- | --- |
| Dual-mode auth (Supabase Auth + local sessions) | Implemented | Production: Supabase Auth (built-in signup confirmation email, JWT bearer); local: scrypt + session cookies + `fs_live_` API keys |
| Visual `@xyflow/react` workflow builder | Implemented | Undo/redo, auto-layout, import/export (native + n8n), version snapshots + diff viewer |
| 20-point DAG & expression validation | Implemented | Enforced in UI & prior to publish/activate |
| Safe AST expression engine (`{{...}}`) | Implemented | Zero `eval`/`new Function`, prototype pollution blocked, `{{env.NAME}}` workspace variables |
| Execution engine (DAG, IF/ELSE, Switch, Loop, Merge, Wait) | Implemented | Durable `wait_delay` checkpoints + retries |
| 20 Data Transformation nodes | Implemented | All 20 registered and executable |
| Approval Gates | Implemented | F03 — pause runs for manual sign-off; email approve/reject links + public decision page + Gates tab |
| Sub-workflows | Implemented | F04 — `call_workflow` node, cycle-safe (depth 5), parent/child executions |
| Data Store nodes | Implemented | F06 — `data_store_append` / `data_store_query` + Data Store browser page (10k rows/table cap) |
| Sticky Notes | Implemented | F10 — colored canvas annotations, inline editing, never executed |
| Encrypted credential vault (AES-256-GCM) | Implemented | Server-side only decryption |
| SSRF outbound firewall | Implemented | Blocks loopback, RFC1918, metadata IPs |
| Centralized `cronjob.org` scheduler | Implemented | Idempotent `/api/internal/scheduler/dispatch` + atomic claim lock + scheduler observability (Settings → Scheduler) |
| Connection health monitoring | Implemented | F14 — opt-in auto-tests every 10 min, history, auto-error on 3 consecutive failures |
| Execution concurrency & queueing | Implemented | F09 — per-workflow max concurrent runs, queue/reject overflow policy |
| Workflow trash (soft delete) | Implemented | F08 — soft delete, restore, permanent purge, 30-day auto-purge |
| Public sharing links | Implemented | F01 — read-only share pages (optional execution stats), revoke anytime |
| Team members & invitations | Implemented | F02 — admin/editor/viewer roles, email invitations, member RLS policies |
| Workspace environment variables | Implemented | F05 — encrypted values, `{{env.NAME}}` in expressions |
| In-app notification center | Implemented | F07 — bell + dropdown, unread badges, 30s polling, mark read |
| Personal template library | Implemented | F13 — save workflows as templates, instantiate |
| Version diff viewer | Implemented | F12 — A/B structural diff (nodes/connections/fields) |
| Two-factor authentication (TOTP) | Implemented | F18 — QR setup, recovery codes, login challenge (Supabase-Auth mode defers to Supabase) |
| Session manager | Implemented | F19 — active devices, revoke one / all others |
| Audit log viewer | Implemented | F16 — filterable, paginated activity feed |
| Global maintenance pause | Implemented | F15 — pauses schedules + webhooks, banner in app |
| Execution retention auto-purge | Implemented | F20 — per-workspace retention days enforced by dispatcher |
| Scheduler observability | Implemented | F17 — run history, due/waiting/queued stats, cron setup hint |
| n8n workflow import | Implemented | F11 — node/edge mapping converter in the import modal |
| Resend notifications & Razorpay billing | Implemented | Real APIs; requires env keys for live dispatch/checkout |
| Google / Microsoft / Slack OAuth2 popup | Implemented | Real OAuth2; requires provider client IDs/secrets |
| Dashboard stats & featured templates | Implemented | Recharts success trend + tag-filtered templates + top failing nodes card |
| Global navbar search & command palette | Implemented | Workflows, connections, executions, templates, data tables + navigation actions |
| Server-side pagination & filters | Implemented | Executions + workflows lists (search/sort/filters/counts) |
| PostgreSQL / Supabase migrations | Ready for manual apply | `0001_initial_schema.sql`, `0002_collaboration_and_platform_features.sql` (additive; never edit applied files) |
| Next.js 16 App Router platform | Implemented | Single app: SPA at `/` (hash routing) + API routes under `/api/**`; Vercel-ready, `output: standalone` for containers |
