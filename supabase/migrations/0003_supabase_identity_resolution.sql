-- ============================================================================
-- Wireee / Flow Studio — 0003: Supabase identity resolution (additive over 0001+0002)
-- ============================================================================
-- FIXES: /api/auth/me 500 ("duplicate key value violates unique constraint
-- users_email_key") on Supabase-Auth deployments.
--
-- ROOT CAUSE (application bug this function closes the schema gap for):
--   server/middleware/auth.ts resolveSupabaseIdentity() used to resolve the
--   Supabase identity with RAW `withSystem()` pool reads (SELECT ... WHERE
--   u.supabase_user_id = ? / WHERE email = ?). Under this project's RLS model
--   (0001 section 13/14) those reads run WITHOUT `SET LOCAL app.user_id`, so
--   every policy fails closed and they ALWAYS returned 0 rows. The app then
--   re-provisioned the SAME Supabase user on every request:
--     - 1st login  → provisioned users+workspaces, re-select saw nothing → 401
--     - 2nd login  → INSERT hit the users_email_key UNIQUE constraint → 500
--
-- THE FIX: resolving a Supabase subject to the application user is a
-- PRE-IDENTITY lookup (the caller's app identity is what we are determining),
-- exactly like authenticate_session / get_login_user. Per the 0001 "CONNECTION
-- CONTRACT" those may ONLY go through SECURITY DEFINER functions — this
-- migration adds the missing one, in the exact 0001 §14 / 0002 §16 style:
-- fixed search_path, REVOKE from PUBLIC, EXECUTE granted ONLY to app_backend.
--
-- Additive-only and idempotent; 0001 and 0002 stay untouched.
-- ============================================================================

-- Resolve a verified Supabase Auth subject (auth.users id) to its application
-- user + personal workspace. SECURITY DEFINER because the lookup happens
-- before the caller's app identity is known (RLS cannot scope it yet).
CREATE OR REPLACE FUNCTION public.resolve_supabase_identity(p_sub uuid)
RETURNS TABLE (user_id uuid, email text, full_name text,
               workspace_id uuid, workspace_name text, workspace_timezone text)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public
AS $$
  SELECT u.id, u.email, u.full_name, w.id, w.name, w.timezone
  FROM public.users u
  JOIN public.workspaces w ON w.owner_user_id = u.id
  WHERE u.supabase_user_id = p_sub;
$$;

REVOKE ALL ON FUNCTION public.resolve_supabase_identity(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_supabase_identity(uuid) TO app_backend;
