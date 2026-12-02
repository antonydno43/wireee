# Testing Guide

## Unit & Integration Test Suites (`node:test`)
```bash
npm test
```
Covers:
- `src/core/__tests__/core.test.ts`: Safe AST expression evaluation, prototype-pollution protection, 20-point DAG graph validation, cycle detection, unreachable node detection, and all 20 data transform definitions.
- `server/engine/__tests__/executor.test.ts`: IF/ELSE branch isolation, Loop subgraph execution, Parallel Merge, durable `wait_delay` checkpointing/resumption, AES-256-GCM vault round-trip, `scrypt` password hashing, SSRF blocking, and atomic `claimDueSchedules`.
- `server/engine/__tests__/api-isolation.test.ts`: User signup/login, duplicate workspace prevention, cross-customer isolation across workflows/executions/connections/schedules, webhook execution with custom `webhook_response`, `switch` routing, and `CRON_SECRET` enforcement.

## Static & Build Checks
```bash
npm run lint
npx tsc --noEmit
npm run build
```
