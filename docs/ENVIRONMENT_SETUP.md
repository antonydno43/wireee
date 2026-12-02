# Environment Setup

Copy `.env.example` to `.env` and populate values as needed. Never commit `.env` or secret tokens.

## Required & Optional Variables
- `APP_URL`: Public URL of the running app (used for OAuth2 callback URLs and reset links).
- `ENCRYPTION_MASTER_KEY`: 32+ character secret used to derive the AES-256-GCM vault key.
- `CRON_SECRET`: Secret bearer token protecting `/api/internal/scheduler/dispatch` for `cronjob.org`.
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`: Supabase project keys (when applying `supabase/migrations/0001_initial_schema.sql`).
- `RESEND_API_KEY`, `RESEND_FROM_EMAIL`: Resend email delivery credentials.
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_STARTER_PLAN_ID`, `RAZORPAY_PRO_PLAN_ID`: Live Razorpay billing keys.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`: OAuth2 popup credentials.

## OAuth Redirect URI
Register `${APP_URL}/api/oauth/callback` in Google Cloud Console, Microsoft Entra ID, and Slack App settings.
