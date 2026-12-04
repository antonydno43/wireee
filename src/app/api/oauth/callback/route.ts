import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { withUser } from '@/server/db';
import { resolveOauthState } from '@/server/db/rpc';
import { newId, nowIso } from '@/server/db/store';
import { encryptCredentialPayload, maskSecret } from '@/server/security/crypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Public OAuth2 callback (no session auth) — the workspace is resolved from
 * the one-time state token stored when /api/oauth/:provider/url was called.
 */
export async function GET(request: NextRequest) {
  const searchParams = new URL(request.url).searchParams;
  const code = String(searchParams.get('code') || '');
  const state = String(searchParams.get('state') || '');
  const stateRow = await resolveOauthState(state);

  if (!stateRow || !code) {
    return new NextResponse('<html><body><p>Invalid or expired OAuth state.</p></body></html>', {
      status: 400,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }

  const appUrl = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
  const redirectUri = `${appUrl}/api/oauth/callback`;
  const provider = stateRow.provider;

  return withUser(stateRow.owner_user_id, async (db) => {
    await db.run('DELETE FROM oauth_states WHERE id = ?', stateRow.id);

    try {
      let tokenData: Record<string, unknown> = {};
      if (provider === 'google') {
        const resp = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: process.env.GOOGLE_CLIENT_ID || '',
            client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
          }),
        });
        tokenData = (await resp.json()) as Record<string, unknown>;
      } else if (provider === 'microsoft') {
        const tenant = process.env.MICROSOFT_TENANT_ID || 'common';
        const resp = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: process.env.MICROSOFT_CLIENT_ID || '',
            client_secret: process.env.MICROSOFT_CLIENT_SECRET || '',
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
          }),
        });
        tokenData = (await resp.json()) as Record<string, unknown>;
      } else if (provider === 'slack') {
        const resp = await fetch('https://slack.com/api/oauth.v2.access', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: process.env.SLACK_CLIENT_ID || '',
            client_secret: process.env.SLACK_CLIENT_SECRET || '',
            redirect_uri: redirectUri,
          }),
        });
        tokenData = (await resp.json()) as Record<string, unknown>;
      }

      const accessToken = String(tokenData.access_token || '');
      if (!accessToken) {
        throw new Error('OAuth provider did not return an access token.');
      }

      const now = nowIso();
      await db.run(
        `INSERT INTO connections (id, workspace_id, provider, connection_name, encrypted_credentials, encryption_version, connection_status, masked_hint, last_tested_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, 'connected', ?, ?, ?, ?)`,
        newId(),
        stateRow.workspace_id,
        provider,
        `${provider.charAt(0).toUpperCase() + provider.slice(1)} OAuth`,
        encryptCredentialPayload({
          accessToken,
          refreshToken: tokenData.refresh_token || null,
          expiresAt: tokenData.expires_in
            ? new Date(Date.now() + Number(tokenData.expires_in) * 1000).toISOString()
            : null,
        }),
        maskSecret(accessToken),
        now,
        now,
        now
      );

      return new NextResponse(
        `
        <html>
          <body>
            <script>
              if (window.opener) {
                window.opener.postMessage({ type: 'OAUTH_AUTH_SUCCESS', provider: '${provider.replace(/[^a-z]/g, '')}' }, '*');
                window.close();
              } else {
                window.location.href = '/connections';
              }
            </script>
            <p>Connected successfully. You can close this window.</p>
          </body>
        </html>
      `,
        { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    } catch (err) {
      return new NextResponse(
        `<html><body><p>OAuth connection error: ${
          err instanceof Error ? err.message : 'failed'
        }</p></body></html>`,
        {
          status: 500,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }
      );
    }
  });
}
