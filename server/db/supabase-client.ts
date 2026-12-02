import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export function isSupabaseConfigured(): boolean {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const anonKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  return Boolean(url?.trim() && (anonKey?.trim() || secretKey?.trim()));
}

export function getSupabaseAdminClient(): SupabaseClient | null {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL)?.trim();
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim();
  if (!url || !secretKey) return null;
  return createClient(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function getSupabaseAuthClient(): SupabaseClient | null {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL)?.trim();
  const anonKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url || !anonKey) return null;
  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function getProviderConfigurationStatus() {
  return {
    supabase: {
      configured: isSupabaseConfigured(),
      hasServiceRole: Boolean(process.env.SUPABASE_SECRET_KEY?.trim()),
    },
    resend: {
      configured: Boolean(process.env.RESEND_API_KEY?.trim()),
      fromEmail: process.env.RESEND_FROM_EMAIL?.trim() || null,
    },
    razorpay: {
      configured: Boolean(
        process.env.RAZORPAY_KEY_ID?.trim() && process.env.RAZORPAY_KEY_SECRET?.trim()
      ),
      webhookConfigured: Boolean(process.env.RAZORPAY_WEBHOOK_SECRET?.trim()),
    },
    googleOAuth: {
      configured: Boolean(
        process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim()
      ),
    },
    microsoftOAuth: {
      configured: Boolean(
        process.env.MICROSOFT_CLIENT_ID?.trim() && process.env.MICROSOFT_CLIENT_SECRET?.trim()
      ),
    },
    slackOAuth: {
      configured: Boolean(
        process.env.SLACK_CLIENT_ID?.trim() && process.env.SLACK_CLIENT_SECRET?.trim()
      ),
    },
    encryptionKey: {
      configured: Boolean(process.env.CREDENTIAL_ENCRYPTION_KEY?.trim()),
    },
    cronSecret: {
      configured: Boolean(process.env.CRON_SECRET?.trim()),
    },
  };
}
