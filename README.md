# Flow Studio

Flow Studio is a single-owner-per-workspace visual workflow automation SaaS platform built with React, TypeScript, Tailwind CSS, React Flow (`@xyflow/react`), Express, SQLite (`node:sqlite`) / Supabase PostgreSQL migrations, Resend, Razorpay, and centralized **cronjob.org** scheduling.

## Architecture Highlights
- **Single-Owner Personal Workspaces**: Every account provisions one isolated personal workspace (`UNIQUE(owner_user_id)`). No multi-user teams, invitations, or shared RBAC.
- **Interactive Visual Builder**: `@xyflow/react` canvas with drag-and-drop node palette, auto-layout, zoom/fit, Undo/Redo history, version snapshots, portable JSON import/export, and bottom execution trace drawer.
- **37 Executable Nodes**: Manual/Schedule/Webhook/App Event triggers, HTTP Request & Webhook Response, 8 Control Flow nodes (`if_else`, `switch`, `filter`, `loop`, `split_batches`, `merge`, `wait_delay`, `stop_error`), 20 Data Transformation nodes, and Core Connectors (Resend, Customer Supabase, Slack, Discord, Google Sheets/Gmail, Microsoft Outlook/Excel/SharePoint).
- **Safe Expression Engine**: AST tokenizer and recursive-descent evaluator for `{{...}}` mappings — zero `eval` or `new Function`, prototype-pollution blocked.
- **Encrypted Credential Vault**: AES-256-GCM encryption at rest; decrypted only inside the server execution runtime.
- **SSRF & Secret Protection**: Private IPv4/IPv6, loopback, link-local, and metadata CIDR blocking on outbound requests.
- **cronjob.org Centralized Scheduler**: Atomic `schedule_dispatch_claims` locking on `/api/internal/scheduler/dispatch` with `CRON_SECRET` verification.

## Quick Start
```bash
npm install
cp .env.example .env
npm run dev
```
Open `http://localhost:3000`.

## Testing & Verification
```bash
npm test
npm run lint
npm run build
```

## Documentation
See `/docs/` for full architecture, database migrations (`supabase/migrations/0001_initial_schema.sql`), API reference, cronjob.org setup, and deployment notes.
