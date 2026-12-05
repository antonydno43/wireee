-- ============================================================================
-- Wireee / Flow Studio — 0004: zero-config database login
-- (additive over 0001 + 0002 + 0003; never edit an applied migration)
-- ============================================================================
-- WHAT THIS DOES
--   Lets the app build its OWN database connection from the Supabase
--   environment variables it already needs (Project Settings → API):
--
--       NEXT_PUBLIC_SUPABASE_URL      (https://<PROJECT-REF>.supabase.co)
--       NEXT_PUBLIC_SUPABASE_ANON_KEY (anon public key)
--       SUPABASE_SECRET_KEY           (service_role key)
--
--   ...with NO DATABASE_URL on Vercel at all. The server derives the pooler
--   username (wireee_app.<PROJECT-REF>) and discovers the pooler host at
--   runtime; the DATABASE PASSWORD is taken from SUPABASE_SECRET_KEY (or the
--   optional SUPABASE_DB_PASSWORD).
--
--   For that to work, this migration sets the wireee_app LOGIN ROLE's
--   password to the same value as SUPABASE_SECRET_KEY.
--
-- BEFORE RUNNING — ONE REQUIRED EDIT
--   Replace <YOUR_SUPABASE_SECRET_KEY> below with your service_role key
--   (Project Settings → API; a long "eyJ..." string). It must be EXACTLY the
--   value of SUPABASE_SECRET_KEY on Vercel. The migration refuses to run with
--   the placeholder unreplaced.
--
--   Prefer a different database password? Put any value in the quotes and set
--   SUPABASE_DB_PASSWORD on Vercel to the same value (a redeploy applies it).
--
-- SECURITY
--   wireee_app stays a LEAST-PRIVILEGE role: member of app_backend only —
--   every table remains RLS-protected (deny-by-default without app.user_id).
--   Using the service_role key as this role's password reveals nothing new:
--   anyone who already holds the service_role key can read the same data
--   (and more) through PostgREST. To rotate later:
--       ALTER ROLE wireee_app WITH LOGIN PASSWORD '<new-password>';
--   ...then set SUPABASE_DB_PASSWORD on Vercel to the same value.
--
-- VERIFY (no Vercel logs needed): open https://<your-app>.vercel.app/api/health
--   database.connected must be true and database.problems empty.
-- ============================================================================

DO $$
DECLARE
  -- !!! REPLACE with the SAME value as SUPABASE_SECRET_KEY on Vercel !!!
  pw text := '<YOUR_SUPABASE_SECRET_KEY>';
BEGIN
  IF pw LIKE '<%>' THEN
    RAISE EXCEPTION
      'Migration 0004: replace <YOUR_SUPABASE_SECRET_KEY> with your service_role key '
      '(Project Settings -> API; it must match the SUPABASE_SECRET_KEY value on Vercel) '
      'and run this migration again.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wireee_app') THEN
    EXECUTE format('CREATE ROLE wireee_app LOGIN PASSWORD %L', pw);
  ELSE
    EXECUTE format('ALTER ROLE wireee_app WITH LOGIN PASSWORD %L', pw);
  END IF;
END $$;

-- app_backend holds the table/function grants + RLS policies (0001/0002).
-- Re-running this grant is safe.
GRANT app_backend TO wireee_app;
