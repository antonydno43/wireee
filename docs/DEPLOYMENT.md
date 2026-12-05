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

> **Never edit an applied migration.** All three files are idempotent (safe to
> re-run). New schema changes always go in a NEW `0004_*.sql` file.

### 1.3 Create the least-privilege database login (required)
The app must NOT connect as `postgres` (table owners bypass RLS by design).
In **SQL Editor**, run (choose a strong password — **letters and digits only**:
an apostrophe `'` breaks the SQL quoting, and characters like `@ : / # ?` must
be URL-encoded when pasted into the connection URI below, so avoid them):

```sql
CREATE ROLE wireee_app LOGIN PASSWORD '<YOUR_STRONG_DB_PASSWORD>';
GRANT app_backend TO wireee_app;
```

> **This step is not optional and must SUCCEED.** The pooler username in
> `DATABASE_URL` (below) references this exact role. If the SQL editor shows
> ANY error, the role was NOT created and every authenticated API call will
> answer `503 Database connection failed` — the Vercel function logs show
> `(EAUTHQUERY) user not found in the database` (the missing role is reported
> by the pooler itself, not by a wrong password). Re-run the two statements;
> to change the password later use
> `ALTER ROLE wireee_app WITH LOGIN PASSWORD '<new-password>';` and update the
> value on Vercel (a redeploy applies it).

Then in **Project Settings → Database → Connection string → URI**, take the
**Session pooler** URI (port `5432`, host `aws-0-<region>.pooler.supabase.com`).
Its username looks like `postgres.<PROJECT-REF>` — replace ONLY the role part
(`postgres`) with your custom role (`wireee_app`), keeping `.<PROJECT-REF>`
exactly as Supabase wrote it:

```
DATABASE_URL=postgresql://wireee_app.<PROJECT-REF>:<YOUR_STRONG_DB_PASSWORD>@aws-0-<region>.pooler.supabase.com:5432/postgres
```

> The pooler username format is `<ROLE>.<PROJECT-REF>` — e.g. if the URI
> Supabase shows is `postgres.abcdefghijk`, your value becomes
> `wireee_app.abcdefghijk`.
>
> **`postgres.wireee_app` is NOT a valid username.** The pooler would read it
> as tenant `wireee_app` and every database call fails with
> `(ENOTFOUND) tenant/user postgres.wireee_app not found` — the app answers
> `503 Database connection failed` on every authenticated endpoint.

That is the value you set on Vercel. (The app sets
`SET LOCAL app.user_id` per request inside transactions, so the RLS
policies scope every query to the caller's workspaces.)

> **Verify — no Vercel logs needed:** after deploying, open
> `https://<your-app>.vercel.app/api/health` in a browser. `database`
> reports the parsed login role, the pooler host, whether the connection
> works (`connected`), and any missing migration/grant in `problems`
> (plain English). `connected: true` with an empty `problems` list is the
green light for signups.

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
| `DATABASE_URL` | The `wireee_app.<PROJECT-REF>` session-pooler URI from §1.3 (NOT `postgres.wireee_app`) |
| `NEXT_PUBLIC_SUPABASE_URL` | From §1.4 |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | From §1.4 |
| `SUPABASE_SECRET_KEY` | service_role key from §1.4 |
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
| Database errors after deploy | Run migrations 0001 + 0002 + 0003 in order; `DATABASE_URL` must use the `wireee_app.<PROJECT-REF>` pooler username (§1.3). Open `/api/health` — `database.problems` names exactly what is missing |
| API returns **503 Database connection failed** (or logs `(ENOTFOUND) tenant/user ... not found`) | `DATABASE_URL` username is wrong — the pooler format is `<ROLE>.<PROJECT-REF>` (e.g. `wireee_app.abcdefghijk`). `postgres.wireee_app` and `wireee_app` alone are both invalid. Fix the value on Vercel → it redeploys automatically |
| API returns **503 Database connection failed** (logs: `(EAUTHQUERY) user not found in the database`) | The `wireee_app` login role does **not exist** — the §1.3 `CREATE ROLE wireee_app LOGIN PASSWORD '...'; GRANT app_backend TO wireee_app;` was skipped, or the SQL editor showed an error (e.g. an apostrophe in the password). Re-run §1.3 with the SAME password as in `DATABASE_URL` — no redeploy needed once the role exists. Confirm via `/api/health` (`database.connected: true`) |
| API returns **503 Database connection failed** with `password authentication failed` in the logs | The password in `DATABASE_URL` doesn't match the one set in `CREATE ROLE wireee_app LOGIN PASSWORD '...'`. Reset it with `ALTER ROLE wireee_app WITH LOGIN PASSWORD '<new>';` and update Vercel |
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
