# Implementation Plan

1. **Core Domain & Schema**: Define shared TypeScript contracts, 37-node registry, AST expression engine, 20-point DAG validator, and `0001_initial_schema.sql` with strict single-owner RLS.
2. **Backend Security & Execution Engine**: Implement AES-256-GCM vault, SSRF guard, session/API-key auth, DAG/branch/loop/wait execution engine, Resend notifications, Razorpay billing, and `cronjob.org` atomic schedule dispatcher.
3. **Frontend Visual Studio**: Build React Flow editor with node palette, dynamic schema inspector, expression picker, undo/redo, templates gallery, encrypted connections vault, schedules manager, billing page, and workspace settings.
4. **Verification**: Run unit/integration tests, TypeScript/ESLint/Vite build gates, and end-to-end headless browser verification via Playwright.
