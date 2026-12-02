# System Architecture

## Overview
Flow Studio separates authoring, validation, credential custody, and execution across clean layers:

1. **Client SPA (`src/`)**:
   - React 19 + TypeScript + Tailwind CSS v4 + `@xyflow/react` v13.
   - Pure client state in Zustand (`useAppStore`, `useEditorStore`) with no decrypted secrets ever stored or transmitted to the browser.
   - Shared pure core modules in `src/core/` (`expression-engine.ts`, `graph-validator.ts`, `node-registry.ts`, `templates.ts`, `types.ts`) used identically by both browser validation previews and server execution.

2. **Application & Execution Server (`server.ts`, `server/`)**:
   - Express 4 server serving both `/api/*` endpoints and Vite dev/prod static assets on port `3000`.
   - `server/engine/executor.ts`: Executes workflow graphs topologically, tracks branch skipping, routes `if_else`/`switch` ports, executes `loop` subgraphs, handles `merge` modes, suspends/resumes `wait_delay` checkpoints, and retries transient HTTP 429/5xx failures.
   - `server/security/`: AES-256-GCM vault (`crypto.ts`) and DNS/IP SSRF firewall (`ssrf.ts`).
   - `server/scheduler/dispatcher.ts`: `cron-parser` next-run calculation and atomic `BEGIN IMMEDIATE` schedule claiming via `schedule_dispatch_claims`.
   - `server/connectors/adapters.ts`: Real outbound connectors for HTTP, Resend, Supabase, Slack, Discord, Google Workspace, and Microsoft 365.
   - `server/billing/razorpay.ts`: Razorpay subscription creation and constant-time HMAC signature verification.

3. **Persistence (`supabase/migrations/0001_initial_schema.sql` & `server/db/store.ts`)**:
   - PostgreSQL schema with strict `is_workspace_owner(workspace_id)` RLS policies for Supabase production deployment.
   - Local `node:sqlite` store (`.data/flowstudio.sqlite`) mirroring the relational schema for instant zero-config local execution.
