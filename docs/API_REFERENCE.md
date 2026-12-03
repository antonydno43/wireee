# API Reference

All workspace endpoints enforce session cookie (`flowstudio_session`), Bearer session token, or `fs_live_*` workspace API key authentication and scope queries strictly to `req.auth.workspaceId`.

## Authentication & Account
- `POST /api/auth/signup` — Register user + provision personal workspace + default notification prefs + Free plan.
- `POST /api/auth/login` — Authenticate and set session cookie + return token.
- `POST /api/auth/logout` — Revoke session token and clear cookie.
- `GET /api/auth/me` — Return current user, personal workspace, and provider configuration flags.
- `POST /api/auth/forgot-password` / `POST /api/auth/reset-password`
- `PATCH /api/account` / `DELETE /api/account`

## Dashboard, Folders & Workflows
- `GET /api/dashboard` — Metrics, daily execution chart, recent workflows/executions, connections, usage.
- `GET/POST /api/folders`, `DELETE /api/folders/:id`
- `GET/POST /api/workflows`, `POST /api/workflows/import`
- `GET/PATCH/DELETE /api/workflows/:id`
- `POST /api/workflows/:id/validate` — Run 20-point DAG validator.
- `POST /api/workflows/:id/activate` (validates + publishes + activates + syncs schedules/webhooks), `/deactivate`, `/duplicate`, `/restore-version`
- `POST /api/workflows/bulk` — Pause/duplicate/delete up to 100 workflows.
- `GET /api/workflows/stats`, `GET /api/workflows/:id/analytics`, `GET /api/workflows/:id/logs`, `GET /api/workflows/:id/logs/stream` (SSE)
- `POST /api/workflows/export-bundle` — Portable multi-workflow backup export.
- `GET /api/workflows/:id/export` — Portable JSON export with `credentialId` stripped.
- `POST /api/workflows/:id/run` — Execute workflow manually or with custom `triggerData`.
- `POST /api/workflows/:id/test-node` — Execute a single node with mock/prior node inputs.

## Executions
- `GET /api/executions`, `GET /api/executions/:id`
- `POST /api/executions/:id/cancel`, `POST /api/executions/:id/retry`, `POST /api/executions/:id/replay`

## Templates
- `POST /api/templates/:id/test-run` — Server-side simulated dry-run of a built-in template (the catalog itself ships as a static client bundle).

## Connections & OAuth2
- `GET/POST /api/connections`, `POST /api/connections/:id/test`, `PATCH /api/connections/:id` (rename / replace credentials), `DELETE /api/connections/:id`
- `GET /api/oauth/:provider/url`, `GET /api/oauth/callback`

## Schedules & cronjob.org Dispatcher
- `GET/POST /api/schedules`, `PATCH/DELETE /api/schedules/:id`
- `POST /api/schedules/dispatch-now` — Workspace-scoped manual trigger pass.
- `ALL /api/internal/scheduler/dispatch` — Centralized cronjob.org dispatcher (`Authorization: Bearer <CRON_SECRET>`).

## Webhooks, Billing, Notifications, API Keys & Files
- `ALL /api/webhooks/:publicIdentifier` — Public workflow webhook ingress.
- `GET /api/billing`, `POST /api/billing/subscribe`, `POST /api/billing/verify`, `POST /api/billing/cancel`, `POST /api/billing/webhook/razorpay`
- `GET /api/notifications`, `PATCH /api/notifications/preferences`
- `GET/POST /api/api-keys`, `DELETE /api/api-keys/:id`
- `GET /api/files`, `POST /api/files/upload`, `GET /api/files/:id/download`, `DELETE /api/files/:id`
