import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { withAuth, json } from '@/server/http';
import { withUser } from '@/server/db';
import { newId, nowIso } from '@/server/db/store';
import { generateRandomToken } from '@/server/security/crypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  // Strict allowlist: the provider value round-trips into an OAuth state row
  // and back into the callback's inline popup script — never trust it blindly.
  const ALLOWED_PROVIDERS = ['google', 'microsoft', 'slack'] as const;
  if (!ALLOWED_PROVIDERS.includes(provider as (typeof ALLOWED_PROVIDERS)[number])) {
    return NextResponse.json({ error: 'Unsupported OAuth provider.' }, { status: 400 });
  }
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const appUrl = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
      const redirectUri = `${appUrl}/api/oauth/callback`;
      const stateToken = `${provider}:${generateRandomToken(20)}`;
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

      await db.run(
        'INSERT INTO oauth_states (id, workspace_id, provider, state_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        newId(),
        auth.workspaceId,
        provider,
        stateToken,
        expiresAt,
        nowIso()
      );

      if (provider === 'google') {
        const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
        if (!clientId) {
          return NextResponse.json(
            {
              error:
                'Google OAuth2 requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in environment secrets.',
              redirectUri,
            },
            { status: 400 }
          );
        }
        const urlParams = new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          access_type: 'offline',
          prompt: 'consent',
          scope:
            'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly openid email',
          state: stateToken,
        });
        return json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${urlParams}`, redirectUri });
      }

      if (provider === 'microsoft') {
        const clientId = process.env.MICROSOFT_CLIENT_ID?.trim();
        const tenant = process.env.MICROSOFT_TENANT_ID?.trim() || 'common';
        if (!clientId) {
          return NextResponse.json(
            {
              error:
                'Microsoft OAuth2 requires MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET in environment secrets.',
              redirectUri,
            },
            { status: 400 }
          );
        }
        const urlParams = new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          scope: 'offline_access User.Read Mail.Send Mail.Read Files.ReadWrite Sites.ReadWrite.All',
          state: stateToken,
        });
        return json({
          url: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize?${urlParams}`,
          redirectUri,
        });
      }

      if (provider === 'slack') {
        const clientId = process.env.SLACK_CLIENT_ID?.trim();
        if (!clientId) {
          return NextResponse.json(
            {
              error:
                'Slack OAuth2 requires SLACK_CLIENT_ID and SLACK_CLIENT_SECRET, or save a Bot Token / Webhook directly.',
              redirectUri,
            },
            { status: 400 }
          );
        }
        const urlParams = new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          scope: 'chat:write channels:read',
          state: stateToken,
        });
        return json({ url: `https://slack.com/oauth/v2/authorize?${urlParams}`, redirectUri });
      }

      return NextResponse.json({ error: `Unsupported OAuth provider "${provider}".` }, { status: 400 });
    })
  );
}
