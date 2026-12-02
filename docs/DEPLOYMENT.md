# Deployment Guide (Manual Migrations + cronjob.org)

## 1. Apply Database Migrations Manually
1. Open your Supabase SQL Editor or run `supabase db push`.
2. Apply `supabase/migrations/0001_initial_schema.sql` to create all tables, `UNIQUE(owner_user_id)` single-owner workspace constraint, RLS policies (`is_workspace_owner`), `handle_new_user()` trigger, and the private `workspace-files` bucket.

## 2. Build & Run Server
```bash
npm install
npm run build
NODE_ENV=production npm start
```
The Express server serves both `/api/*` and the compiled Vite SPA from `dist/` on port `3000` (or `process.env.PORT`).

## 3. Configure cronjob.org Centralized Dispatcher
Because Flow Studio relies on an external scheduler rather than unreliable in-process timers:
1. Create an account on **cronjob.org** and add a new Cronjob.
2. **URL**: `https://<YOUR_APP_DOMAIN>/api/internal/scheduler/dispatch`
3. **Method**: `POST`
4. **Headers**: `Authorization: Bearer <YOUR_CRON_SECRET>`
5. **Schedule**: Every 1 minute (`* * * * *`).
6. Atomic `schedule_dispatch_claims` locks guarantee a schedule slot only dispatches once even if ticks overlap.

## 4. Hosting Notes
- Long-running workflows, persistent Node.js processes, and `.data/flowstudio.sqlite` require a persistent container/VM (such as Cloud Run / Render / Fly.io / VPS) or external PostgreSQL (Supabase). Vercel Hobby is suitable only for non-commercial evaluation and short stateless functions.
