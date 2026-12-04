import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Browser-side Supabase Auth client.
 *
 * Configured ONLY when NEXT_PUBLIC_SUPABASE_URL + NEXT_PUBLIC_SUPABASE_ANON_KEY
 * are present (production). In that mode:
 *  - signups use supabase.auth.signUp — Supabase sends the built-in signup
 *    confirmation email (the ONLY email handled by Supabase's mail system)
 *  - logins use supabase.auth.signInWithPassword
 *  - password resets use supabase.auth.resetPasswordForEmail
 *  - the access token is attached as `Authorization: Bearer <jwt>` on API
 *    calls (see lib/api.ts) and verified server-side
 *
 * Without these env vars (local dev / self-host), the app's own local session
 * auth (/api/auth/*) is used instead and this client is null.
 */
let client: SupabaseClient | null = null;
let initialized = false;

export function getSupabaseBrowserClient(): SupabaseClient | null {
  if (initialized) return client;
  initialized = true;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) return null;
  client = createClient(url, anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  return client;
}

export function isSupabaseAuthEnabled(): boolean {
  return getSupabaseBrowserClient() !== null;
}
