# Flow Studio — Production Deployment Guide

**Stack**: Next.js 16 (App Router, this repository) · **Database**: Supabase
PostgreSQL (RLS-enforced) · **Hosting**: Vercel · **Cron**: cronjob.org ·
**Mail**: Supabase Auth built-in (signup/recovery only) + Resend (everything else)

> Local development needs none of this — the app runs on a local SQLite
> database with its own session auth (`bun run dev`).

---

## 1. Supabase setup (database + auth)

### 1.1 Create the project
1. Create a project at [supabase.com](https://supabase.com) (any region near your users).
2. Note your **Project URL** (`https://<ref>.supabase.co`) — you'll need it below.

### 1.2 Apply the database migrations (in this exact order)
Open **SQL Editor** in the Supabase dashboard and run:

| # | File | What it creates |
|---|------|-----------------|
| 1 | `supabase/migrations/0001_initial_schema.sql` | All tables, indexes, the `app_backend` role, RLS policies (deny-by-default), SECURITY DEFINER auth helpers, the `workspace-files` storage bucket |
| 2 | `supabase/migrations/0002_collaboration_and_platform_features.sql` | The 20 new feature tables (members, invitations, shares, gates, variables, data store, notifications, templates, scheduler runs…), member-access policies, public-ingress SECURITY DEFINERs, TOTP helpers |
| 3 | `supabase/migrations/0003_supabase_identity_resolution.sql` | The `resolve_supabase_identity` SECURITY DEFINER — links a verified Supabase Auth subject to its application user (required for Supabase-Auth logins; without it the server cannot resolve Supabase identities under RLS) |
| 4 | `supabase/migrations/0004_supabase_zero_config_login.sql` | The zero-config database login — sets the `wireee_app` login role's password to your service_role key so the server builds its own database connection from `NEXT_PUBLIC_SUPABASE_URL` + `SUPABASE_SECRET_KEY` alone (**no `DATABASE_URL` needed on Vercel**) |

> **Never edit an applied migration.** All four files are idempotent (safe to
> re-run). New schema changes always go in a NEW `0005_*.sql` file.

### 1.3 Database login — zero-config mode (no DATABASE_URL)
The app builds its OWN database connection from the Supabase variables it
already needs (`NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY`): the pooler
username is `wireee_app.<PROJECT-REF>`, the pooler host is discovered at
runtime, and the database password is `SUPABASE_SECRET_KEY` (or the optional
`SUPABASE_DB_PASSWORD`). **You never set `DATABASE_URL`.**

The ONLY database step is applying **migration 0004** above. It contains ONE
placeholder you must replace before running: `<YOUR_SUPABASE_SECRET_KEY>` →
your **service_role key** (Project Settings → API — the SAME value as the
`SUPABASE_SECRET_KEY` variable on Vercel, a long `eyJ...` string). The
migration refuses to run with the placeholder unreplaced, so a copy-paste
mistake cannot silently half-work. (Full SQL in the migration file — the
essence:)

```sql
DO $$
DECLARE pw text := '<YOUR_SUPABASE_SECRET_KEY>';  -- replace with your service_role key
BEGIN
  IF pw LIKE '<%>' THEN
    RAISE EXCEPTION 'replace <YOUR_SUPABASE_SECRET_KEY> and run again';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wireee_app') THEN
    EXECUTE format('CREATE ROLE wireee_app LOGIN PASSWORD %L', pw);
  ELSE
    EXECUTE format('ALTER ROLE wireee_app WITH LOGIN PASSWORD %L', pw);
  END IF;
END $$;
GRANT app_backend TO wireee_app;
```

> **Why the service key as the database password?** `wireee_app` stays a
> least-privilege role (member of `app_backend` — RLS still applies to every
> table), and anyone holding the service_role key can already read the same
> data through PostgREST. To use a different database password, put it in the
> quotes, set `SUPABASE_DB_PASSWORD` on Vercel to the same value, and redeploy.

**Then on Vercel: you can simply DELETE the `DATABASE_URL` variable** (if you
set one earlier) and redeploy — the zero-config connection takes over. Even
without deleting it the app keeps working: a `DATABASE_URL` that fails to
connect (missing role, password mismatch…) is **bypassed automatically** in
favor of the zero-config connection. A `DATABASE_URL` that DOES connect is
always preferred (self-hosted Postgres setups keep working unchanged).

> **Verify — no Vercel logs needed:** open
> `https://<your-app>.vercel.app/api/health`. `database.source` shows which
> connection is in use (`auto` = zero-config), `database.connected` must be
> `true`, and `database.problems` must be empty. It names exactly what is
> missing (role, migration, grant) if anything is.

### 1.4 Auth (built-in Supabase mail for signup emails)
1. **Authentication → Providers → Email**: keep Email enabled.
2. **Authentication → Sign In / Up → Email**: turn **Confirm email ON**
   (this makes Supabase send its built-in signup confirmation email — the
   only mail Supabase sends in this product).
3. **Authentication → URL Configuration**: set **Site URL** to your Vercel
   URL (`https://<your-app>.vercel.app`) and add
   `https://<your-app>.vercel.app/#/reset-password` to **Redirect URLs**
   (password recovery links).
4. From **Project Settings → API** collect:
   - `NEXT_PUBLIC_SUPABASE_URL` (Project URL)
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` (anon public key)
   - `SUPABASE_SECRET_KEY` (service_role key — server-only, never expose)

> While these three are set, signups/logins/password-resets go through
> Supabase Auth (its built-in mail), and the API verifies the JWT server-side
> and auto-provisions the app workspace on first login. WITHOUT them the app
> uses its own local session auth (password logins against the database).

---

## 2. Vercel deployment

### 2.1 Connect the repository
1. Push this repo to GitHub.
2. In Vercel: **Add New → Project → Import** the repo.
3. Framework preset: **Next.js** (auto-detected). No build overrides needed.

### 2.2 Environment variables (Project → Settings → Environment Variables)

Add every variable to **Production** and **Preview**:

| Variable | Value / notes |
|---|---|
| `APP_URL` | `https://<your-app>.vercel.app` (your final domain — used in share links, gate emails, OAuth redirects) |
| `NEXT_PUBLIC_SUPABASE_URL` | From §1.4 — together with `SUPABASE_SECRET_KEY` this is ALL the database config you need (zero-config mode, §1.3 + migration 0004) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | From §1.4 |
| `SUPABASE_SECRET_KEY` | service_role key from §1.4 — also the database password set by migration 0004 |
| `SUPABASE_DB_PASSWORD` | Optional — overrides `SUPABASE_SECRET_KEY` as the database password (set it to the SAME value you put in the migration 0004 quotes, then redeploy) |
| `SUPABASE_POOLER_HOST` | Optional — pins the session pooler hostname (e.g. `aws-0-ap-southeast-1.pooler.supabase.com`) when auto-discovery cannot find your project's region |
| `DATABASE_URL` | **Optional — normally omit it.** Zero-config mode (§1.3) is the default. Set only for self-hosted Postgres or to pin a specific connection; a value that fails to connect is bypassed automatically when the zero-config connection is available |
| `CREDENTIAL_ENCRYPTION_KEY` | **Required.** 64-char hex key: `openssl rand -hex 32` (encrypts stored connection credentials) |
| `CRON_SECRET` | **Required.** Strong random string: `openssl rand -hex 24` (protects the scheduler dispatch endpoint) |
| `RESEND_API_KEY` | From §3 (all product/automation mail) |
| `RESEND_FROM_EMAIL` | e.g. `Flow Studio <notifications@yourdomain.com>` (must be a Resend-verified domain) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Optional — Google Sheets/Gmail OAuth (§5) |
| `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` / `MICROSOFT_TENANT_ID` | Optional — Microsoft Graph (`common` for consumer+work accounts) |
| `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` | Optional — Slack OAuth |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` / `RAZORPAY_WEBHOOK_SECRET` / `RAZORPAY_STARTER_PLAN_ID` / `RAZORPAY_PRO_PLAN_ID` | Optional — billing |

> `NEXT_PUBLIC_*` variables are inlined into the browser bundle at build
> time — set them BEFORE the first deploy (a redeploy applies changes).

### 2.3 Deploy + first login
Deploy, open your URL, and sign up. With Supabase Auth configured you'll
receive the **Supabase built-in confirmation email**; after confirming, your
personal workspace is provisioned automatically.

---

## 3. Resend (all product mail)

Supabase only sends the signup confirmation + password recovery mails.
**Everything else** — execution failure alerts, team member invitations,
approval-gate approve/reject links — is sent through Resend:

1. Create an account at [resend.com](https://resend.com).
2. Add + verify your sending **Domain** (DNS records) — or use
   `onboarding@resend.dev` for testing.
3. Create an **API key** → `RESEND_API_KEY` on Vercel.
4. Set `RESEND_FROM_EMAIL` to a verified sender, e.g.
   `Flow Studio <notifications@yourdomain.com>`.

Users can toggle mail preferences per workspace in **Settings →
Notifications**.

---

## 4. cronjob.org (the scheduler)

Flow Studio deliberately has NO in-process timers. The entire schedule
dispatcher (due schedules, waiting-execution resumes, concurrency queue,
connection auto-tests, retention purges) is one idempotent HTTP endpoint:

1. Create an account at [cronjob.org](https://cronjob.org) → **Create Cronjob**.
2. **URL**: `https://<your-app>.vercel.app/api/internal/scheduler/dispatch`
3. **Method**: `POST`
4. **Headers**: `Authorization: Bearer <CRON_SECRET>` (the same value as on Vercel)
5. **Schedule**: every 1 minute (`* * * * *`).

Overlapping ticks are safe: atomic `schedule_dispatch_claims` guarantee each
schedule slot fires exactly once. Health is visible in the app under
**Settings → Scheduler** (last runs, claim/dispatch counts, errors) and via
`GET /api/scheduler/status`.

> Alternative: Vercel Cron can call the same endpoint (add a header with the
> CRON_SECRET bearer token). cronjob.org is the primary supported model.

---

## 5. OAuth connectors (Google / Microsoft / Slack)

For each provider you want:

**Google** ([console.cloud.google.com](https://console.cloud.google.com) → Credentials → OAuth client → Web application):
- Authorized redirect URI: `https://<your-app>.vercel.app/api/oauth/callback`
- Scopes used: Sheets/Gmail read-write
- Set `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET`.

**Microsoft** ([portal.azure.com](https://portal.azure.com) → App registrations):
- Redirect URI: same as above. Supported account types: any org + personal.
- Set `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT_ID=common`.

**Slack** ([api.slack.com/apps](https://api.slack.com/apps) → Create App → OAuth & Permissions):
- Redirect URL: same as above. Scopes: `chat:write`, `incoming-webhook`, `users:read.email`.
- Set `SLACK_CLIENT_ID` + `SLACK_CLIENT_SECRET`.

Users then connect accounts from **Connections → Add Connection** (popup
OAuth flow). Status chips in **Settings → Environment** show what's
configured.

---

## 6. Razorpay billing (optional)

1. Create plans in the Razorpay dashboard → note the plan ids for
   `RAZORPAY_STARTER_PLAN_ID` / `RAZORPAY_PRO_PLAN_ID`.
2. Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`.
3. Razorpay dashboard → Webhooks → add
   `https://<your-app>.vercel.app/api/billing/webhook/razorpay`
   (event: `subscription.*`).

---

## 7. Troubleshooting

| Symptom | Fix |
|---|---|
| Signup says "Confirmation email sent" but nothing arrives | Supabase → Authentication → Emails: check rate limits; also check the user's spam folder |
| API returns 401 right after signup | Confirm email first (Supabase Auth), or disable "Confirm email" in Supabase for testing |
| Webhooks/schedules never fire | cronjob.org job active? Header exactly `Authorization: Bearer <CRON_SECRET>`? Check Settings → Scheduler |
| Connection credentials rejected | `CREDENTIAL_ENCRYPTION_KEY` missing/changed (must be stable across deploys) |
| Database errors after deploy | Run migrations 0001 + 0002 + 0003 + 0004 in order (0004 = the zero-config login, §1.3). Open `/api/health` — `database.problems` names exactly what is missing |
| API returns **503 Database connection failed** (or logs `(ENOTFOUND) tenant/user ... not found`) | The pooler username is malformed — the format is `<ROLE>.<PROJECT-REF>` (e.g. `wireee_app.abcdefghijk`); `postgres.wireee_app` and `wireee_app` alone are invalid. With zero-config mode you never write a username at all — prefer that (§1.3) |
| API returns **503 Database connection failed** (logs: `(EAUTHQUERY) user not found in the database`) | The `wireee_app` login role does **not exist** — migration 0004 was not run (or was pasted without replacing `<YOUR_SUPABASE_SECRET_KEY>` — it refuses to run, check the SQL editor output). Apply migration 0004 (§1.3) and re-check `/api/health` |
| API returns **503 Database connection failed** (logs: `password authentication failed for user "wireee_app"`) | The database password ≠ the app's connection password. Zero-config mode uses `SUPABASE_SECRET_KEY` (or `SUPABASE_DB_PASSWORD`) — re-run migration 0004 with EXACTLY that value in the quotes. If you insist on `DATABASE_URL`, make its password match `ALTER ROLE wireee_app WITH LOGIN PASSWORD '<same>'` |
| Zero-config connection cannot find the pooler (`/api/health` error mentions no pooler host answered) | Your project's region is not in the built-in host list — set `SUPABASE_POOLER_HOST` to your session pooler hostname (Project Settings → Database → Connection string → URI), or set `DATABASE_URL` manually |
| `GET /api/auth/me` returns 500 right after Supabase sign-in | Migration 0003 (`resolve_supabase_identity`) not applied yet, or `DATABASE_URL` missing/wrong on the server — open `/api/health` first (it reports the DB role, migrations and grants); a 503 with a reason in the body names the exact fix |
| Emails not sending | `RESEND_API_KEY` / `RESEND_FROM_EMAIL` (verified domain) on Vercel |
| OAuth popup error | Redirect URI must be exactly `https://<domain>/api/oauth/callback` |

---

## 8. Local development

```bash
bun install
bun run db:push     # initialize the local SQLite database (.data/)
bun run dev         # http://localhost:3000
bun run test        # core + engine test suites
bun run lint && bun run typecheck
```

Local auth is the app's own session system (no Supabase env needed). All
features work locally; provider-driven mail/OAuth/billing degrade
gracefully when their env keys are absent.

> Setting `NEXT_PUBLIC_SUPABASE_URL` in `.env` switches the server to the
> Supabase Postgres backend (zero-config connection, §1.3 — requires
> migration 0004). Keep `.env` empty for the local SQLite database.
