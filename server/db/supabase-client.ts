export function isSupabaseConfigured(): boolean {
  const url = process.env.SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  return Boolean(url?.trim() && secretKey?.trim());
}

export function isDatabasePostgres(): boolean {
  const url = process.env.DATABASE_URL?.trim() || '';
  return url.startsWith('postgres://') || url.startsWith('postgresql://');
}

export function isSupabaseAuthMode(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim()
  );
}

export function getProviderConfigurationStatus() {
  return {
    supabase: {
      configured: isSupabaseConfigured(),
      hasServiceRole: Boolean(process.env.SUPABASE_SECRET_KEY?.trim()),
    },
    supabaseAuth: {
      // Production identity: Supabase Auth built-in signup confirmation emails
      configured: isSupabaseAuthMode(),
      signUpEmailsViaSupabase: isSupabaseAuthMode(),
    },
    postgres: {
      configured: isDatabasePostgres(),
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
