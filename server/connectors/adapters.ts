import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';
import { assertSafeOutboundUrl } from '../security/ssrf';
import { decryptCredentialPayload, encryptCredentialPayload } from '../security/crypto';
import type { DatabaseSync } from 'node:sqlite';
import { nowIso } from '../db/store';

export class ConfigurationRequiredError extends Error {
  public code = 'CONFIGURATION_REQUIRED';
  constructor(message: string) {
    super(message);
    this.name = 'ConfigurationRequiredError';
  }
}

export function loadConnectionCredentials(
  db: DatabaseSync,
  workspaceId: string,
  credentialId: string | undefined
): { id: string; provider: string; creds: Record<string, unknown> } | null {
  if (!credentialId) return null;
  const row = db
    .prepare(
      'SELECT id, provider, encrypted_credentials FROM connections WHERE id = ? AND workspace_id = ?'
    )
    .get(credentialId, workspaceId) as
    | { id: string; provider: string; encrypted_credentials: string }
    | undefined;
  if (!row) {
    throw new Error(`Connection "${credentialId}" was not found in this workspace.`);
  }
  return {
    id: row.id,
    provider: row.provider,
    creds: decryptCredentialPayload(row.encrypted_credentials),
  };
}

async function refreshOAuthTokenIfNeeded(
  db: DatabaseSync,
  connectionId: string,
  workspaceId: string,
  provider: 'google' | 'microsoft',
  creds: Record<string, unknown>
): Promise<string> {
  const accessToken = String(creds.accessToken || '');
  const expiresAt = creds.expiresAt ? Date.parse(String(creds.expiresAt)) : 0;
  const refreshToken = creds.refreshToken ? String(creds.refreshToken) : '';

  if (accessToken && (!expiresAt || expiresAt > Date.now() + 60_000)) {
    return accessToken;
  }
  if (!refreshToken) {
    if (accessToken) return accessToken;
    throw new ConfigurationRequiredError(
      `${provider === 'google' ? 'Google' : 'Microsoft'} OAuth access token is missing or expired. Please reconnect.`
    );
  }

  let tokenUrl = '';
  const body = new URLSearchParams();
  if (provider === 'google') {
    const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      throw new ConfigurationRequiredError('Google OAuth client credentials are not configured on the server.');
    }
    tokenUrl = 'https://oauth2.googleapis.com/token';
    body.set('client_id', clientId);
    body.set('client_secret', clientSecret);
    body.set('refresh_token', refreshToken);
    body.set('grant_type', 'refresh_token');
  } else {
    const clientId = process.env.MICROSOFT_CLIENT_ID?.trim();
    const clientSecret = process.env.MICROSOFT_CLIENT_SECRET?.trim();
    const tenant = process.env.MICROSOFT_TENANT_ID?.trim() || 'common';
    if (!clientId || !clientSecret) {
      throw new ConfigurationRequiredError('Microsoft OAuth client credentials are not configured on the server.');
    }
    tokenUrl = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`;
    body.set('client_id', clientId);
    body.set('client_secret', clientSecret);
    body.set('refresh_token', refreshToken);
    body.set('grant_type', 'refresh_token');
  }

  const resp = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const data = (await resp.json()) as Record<string, unknown>;
  if (!resp.ok || !data.access_token) {
    db.prepare(
      'UPDATE connections SET connection_status = ?, last_error = ?, updated_at = ? WHERE id = ? AND workspace_id = ?'
    ).run('expired', 'OAuth token refresh failed', nowIso(), connectionId, workspaceId);
    throw new Error(`Failed to refresh ${provider} OAuth token.`);
  }

  const updatedCreds = {
    ...creds,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || refreshToken,
    expiresAt: new Date(Date.now() + Number(data.expires_in || 3600) * 1000).toISOString(),
  };
  db.prepare(
    'UPDATE connections SET encrypted_credentials = ?, connection_status = ?, last_error = NULL, updated_at = ? WHERE id = ? AND workspace_id = ?'
  ).run(encryptCredentialPayload(updatedCreds), 'connected', nowIso(), connectionId, workspaceId);

  return String(data.access_token);
}

export async function testConnectionCredentials(
  provider: string,
  creds: Record<string, unknown>
): Promise<{ ok: boolean; status: 'connected' | 'configuration_required' | 'error'; message: string }> {
  try {
    switch (provider) {
      case 'http_bearer':
      case 'http_api_key':
      case 'http_basic': {
        const hasVal = Boolean(creds.token || creds.apiKey || (creds.username && creds.password));
        return hasVal
          ? { ok: true, status: 'connected', message: 'HTTP credential payload verified and encrypted.' }
          : { ok: false, status: 'configuration_required', message: 'Credential secret is missing.' };
      }
      case 'resend': {
        const apiKey = String(creds.apiKey || process.env.RESEND_API_KEY || '').trim();
        if (!apiKey) {
          return { ok: false, status: 'configuration_required', message: 'Resend API key is not configured.' };
        }
        const resp = await fetch('https://api.resend.com/domains', {
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        if (!resp.ok) {
          return { ok: false, status: 'error', message: `Resend rejected key (HTTP ${resp.status}).` };
        }
        return { ok: true, status: 'connected', message: 'Resend API connection verified.' };
      }
      case 'supabase': {
        const url = String(creds.url || '').trim();
        const apiKey = String(creds.apiKey || '').trim();
        if (!url || !apiKey) {
          return { ok: false, status: 'configuration_required', message: 'Supabase URL and API key are required.' };
        }
        await assertSafeOutboundUrl(url);
        const resp = await fetch(`${url.replace(/\/$/, '')}/rest/v1/`, {
          headers: { apikey: apiKey, Authorization: `Bearer ${apiKey}` },
        });
        if (!resp.ok && resp.status !== 404) {
          return { ok: false, status: 'error', message: `Supabase REST endpoint returned HTTP ${resp.status}.` };
        }
        return { ok: true, status: 'connected', message: 'Customer Supabase REST endpoint reachable.' };
      }
      case 'slack': {
        const webhookUrl = String(creds.webhookUrl || '').trim();
        const botToken = String(creds.botToken || '').trim();
        if (botToken) {
          const resp = await fetch('https://slack.com/api/auth.test', {
            method: 'POST',
            headers: { Authorization: `Bearer ${botToken}` },
          });
          const data = (await resp.json()) as { ok?: boolean; error?: string; team?: string };
          return data.ok
            ? { ok: true, status: 'connected', message: `Connected to Slack workspace "${data.team || 'Slack'}".` }
            : { ok: false, status: 'error', message: `Slack auth failed: ${data.error || 'unknown error'}` };
        }
        if (webhookUrl) {
          await assertSafeOutboundUrl(webhookUrl);
          return { ok: true, status: 'connected', message: 'Slack webhook URL validated (SSRF-checked).' };
        }
        return { ok: false, status: 'configuration_required', message: 'Provide a Slack Bot Token or Webhook URL.' };
      }
      case 'discord': {
        const webhookUrl = String(creds.webhookUrl || '').trim();
        if (!webhookUrl) {
          return { ok: false, status: 'configuration_required', message: 'Discord webhook URL is required.' };
        }
        const safeUrl = await assertSafeOutboundUrl(webhookUrl);
        if (!safeUrl.hostname.includes('discord.com') && !safeUrl.hostname.includes('discordapp.com')) {
          return { ok: false, status: 'error', message: 'URL must be a valid discord.com webhook endpoint.' };
        }
        const resp = await fetch(safeUrl.toString(), { method: 'GET' });
        return resp.ok
          ? { ok: true, status: 'connected', message: 'Discord webhook verified.' }
          : { ok: false, status: 'error', message: `Discord webhook check returned HTTP ${resp.status}.` };
      }
      case 'google': {
        const token = String(creds.accessToken || '').trim();
        if (!token) {
          return { ok: false, status: 'configuration_required', message: 'Connect via Google OAuth2 to authorize.' };
        }
        const resp = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
          headers: { Authorization: `Bearer ${token}` },
        });
        return resp.ok
          ? { ok: true, status: 'connected', message: 'Google OAuth2 session active.' }
          : { ok: false, status: 'error', message: `Google token validation failed (HTTP ${resp.status}).` };
      }
      case 'microsoft': {
        const token = String(creds.accessToken || '').trim();
        if (!token) {
          return { ok: false, status: 'configuration_required', message: 'Connect via Microsoft OAuth2 to authorize.' };
        }
        const resp = await fetch('https://graph.microsoft.com/v1.0/me', {
          headers: { Authorization: `Bearer ${token}` },
        });
        return resp.ok
          ? { ok: true, status: 'connected', message: 'Microsoft Graph OAuth2 session active.' }
          : { ok: false, status: 'error', message: `Microsoft Graph returned HTTP ${resp.status}.` };
      }
      default:
        return { ok: false, status: 'configuration_required', message: `Unknown provider "${provider}".` };
    }
  } catch (err) {
    return {
      ok: false,
      status: 'error',
      message: err instanceof Error ? err.message : 'Connection test failed.',
    };
  }
}

export async function executeResendNode(
  db: DatabaseSync,
  workspaceId: string,
  config: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const loaded = loadConnectionCredentials(
    db,
    workspaceId,
    config.credentialId ? String(config.credentialId) : undefined
  );
  const apiKey = String(loaded?.creds.apiKey || process.env.RESEND_API_KEY || '').trim();
  if (!apiKey) {
    throw new ConfigurationRequiredError(
      'Resend API key is missing. Configure RESEND_API_KEY or attach a Resend connection.'
    );
  }
  const fromEmail =
    String(loaded?.creds.fromEmail || process.env.RESEND_FROM_EMAIL || '').trim() ||
    'Flow Studio <onboarding@resend.dev>';

  const to = String(config.to || '').trim();
  const subject = String(config.subject || '').trim();
  const body = String(config.body || '');
  const format = String(config.format || 'html');
  if (!to || !subject) {
    throw new Error('Resend Email requires both "to" and "subject".');
  }

  const resend = new Resend(apiKey);
  const result = await resend.emails.send(
    format === 'text'
      ? {
          from: fromEmail,
          to: [to],
          subject,
          text: body,
          ...(config.replyTo ? { replyTo: String(config.replyTo) } : {}),
        }
      : {
          from: fromEmail,
          to: [to],
          subject,
          html: body,
          ...(config.replyTo ? { replyTo: String(config.replyTo) } : {}),
        }
  );

  if (result.error) {
    throw new Error(`Resend API error: ${result.error.message}`);
  }

  return {
    messageId: result.data?.id || null,
    status: 'sent',
    to,
    subject,
  };
}

export async function executeSupabaseNode(
  db: DatabaseSync,
  workspaceId: string,
  config: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const loaded = loadConnectionCredentials(
    db,
    workspaceId,
    config.credentialId ? String(config.credentialId) : undefined
  );
  if (!loaded) {
    throw new ConfigurationRequiredError('Select a customer Supabase connection first.');
  }
  const url = String(loaded.creds.url || '').trim();
  const apiKey = String(loaded.creds.apiKey || '').trim();
  if (!url || !apiKey) {
    throw new ConfigurationRequiredError('Customer Supabase URL and API key are required.');
  }
  await assertSafeOutboundUrl(url);

  const table = String(config.table || '').trim();
  if (!table) throw new Error('Supabase table name is required.');

  const client = createClient(url, apiKey, { auth: { persistSession: false } });
  const op = String(config.operation || 'select');
  const filters =
    config.filters && typeof config.filters === 'object'
      ? (config.filters as Record<string, unknown>)
      : {};
  const payload =
    config.payload && typeof config.payload === 'object'
      ? (config.payload as Record<string, unknown>)
      : {};
  const limit = Math.min(Number(config.limit || 50), 500);

  if (op === 'select') {
    let query = client.from(table).select(String(config.columns || '*')).limit(limit);
    for (const [k, v] of Object.entries(filters)) {
      query = query.eq(k, v);
    }
    const { data, error } = await query;
    if (error) throw new Error(`Supabase select error: ${error.message}`);
    return { data, count: Array.isArray(data) ? data.length : 0 };
  }
  if (op === 'insert') {
    const { data, error } = await client.from(table).insert(payload).select();
    if (error) throw new Error(`Supabase insert error: ${error.message}`);
    return { data, count: Array.isArray(data) ? data.length : 0 };
  }
  if (op === 'upsert') {
    const { data, error } = await client.from(table).upsert(payload).select();
    if (error) throw new Error(`Supabase upsert error: ${error.message}`);
    return { data, count: Array.isArray(data) ? data.length : 0 };
  }
  if (op === 'update') {
    let query = client.from(table).update(payload);
    for (const [k, v] of Object.entries(filters)) {
      query = query.eq(k, v);
    }
    const { data, error } = await query.select();
    if (error) throw new Error(`Supabase update error: ${error.message}`);
    return { data, count: Array.isArray(data) ? data.length : 0 };
  }
  if (op === 'delete') {
    let query = client.from(table).delete();
    for (const [k, v] of Object.entries(filters)) {
      query = query.eq(k, v);
    }
    const { data, error } = await query.select();
    if (error) throw new Error(`Supabase delete error: ${error.message}`);
    return { data, count: Array.isArray(data) ? data.length : 0 };
  }
  throw new Error(`Unsupported Supabase operation "${op}".`);
}

export async function executeSlackNode(
  db: DatabaseSync,
  workspaceId: string,
  config: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const loaded = loadConnectionCredentials(
    db,
    workspaceId,
    config.credentialId ? String(config.credentialId) : undefined
  );
  if (!loaded) throw new ConfigurationRequiredError('Select a Slack connection first.');

  const text = String(config.text || '').trim();
  if (!text) throw new Error('Slack message text is required.');

  const botToken = String(loaded.creds.botToken || '').trim();
  const webhookUrl = String(loaded.creds.webhookUrl || '').trim();

  if (botToken) {
    const channel = String(config.channel || '#general').trim();
    const resp = await fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${botToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ channel, text }),
    });
    const data = (await resp.json()) as { ok?: boolean; error?: string; ts?: string; channel?: string };
    if (!data.ok) throw new Error(`Slack API error: ${data.error || 'unknown error'}`);
    return { ok: true, channel: data.channel || channel, ts: data.ts };
  }

  if (webhookUrl) {
    const safeUrl = await assertSafeOutboundUrl(webhookUrl);
    const resp = await fetch(safeUrl.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!resp.ok) throw new Error(`Slack webhook failed (HTTP ${resp.status}).`);
    return { ok: true, deliveredVia: 'webhook' };
  }

  throw new ConfigurationRequiredError('Slack connection is missing a Bot Token or Webhook URL.');
}

export async function executeDiscordNode(
  db: DatabaseSync,
  workspaceId: string,
  config: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const loaded = loadConnectionCredentials(
    db,
    workspaceId,
    config.credentialId ? String(config.credentialId) : undefined
  );
  if (!loaded) throw new ConfigurationRequiredError('Select a Discord connection first.');
  const webhookUrl = String(loaded.creds.webhookUrl || '').trim();
  if (!webhookUrl) throw new ConfigurationRequiredError('Discord webhook URL is missing.');

  const safeUrl = await assertSafeOutboundUrl(webhookUrl);
  const resp = await fetch(safeUrl.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      content: String(config.content || ''),
      username: config.username ? String(config.username) : 'Flow Studio',
    }),
  });
  if (!resp.ok) {
    throw new Error(`Discord webhook failed (HTTP ${resp.status}).`);
  }
  return { delivered: true, status: resp.status };
}

export async function executeGoogleNode(
  db: DatabaseSync,
  workspaceId: string,
  nodeType: 'google_sheets' | 'gmail_action',
  config: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const loaded = loadConnectionCredentials(
    db,
    workspaceId,
    config.credentialId ? String(config.credentialId) : undefined
  );
  if (!loaded) throw new ConfigurationRequiredError('Select a Google OAuth connection first.');

  const accessToken = await refreshOAuthTokenIfNeeded(
    db,
    loaded.id,
    workspaceId,
    'google',
    loaded.creds
  );

  if (nodeType === 'google_sheets') {
    const spreadsheetId = String(config.spreadsheetId || '').trim();
    const range = String(config.range || 'Sheet1!A1:D50').trim();
    if (!spreadsheetId) throw new Error('Spreadsheet ID is required.');
    const op = String(config.operation || 'read_rows');

    if (op === 'read_rows' || op === 'search_rows') {
      const resp = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      const data = (await resp.json()) as Record<string, unknown>;
      if (!resp.ok) throw new Error(`Google Sheets error: ${JSON.stringify(data)}`);
      return data;
    }

    const values = Array.isArray(config.values) ? config.values : [config.values];
    const rowArray = Array.isArray(values[0]) ? values : [values];

    if (op === 'append_row') {
      const resp = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ values: rowArray }),
        }
      );
      const data = (await resp.json()) as Record<string, unknown>;
      if (!resp.ok) throw new Error(`Google Sheets append error: ${JSON.stringify(data)}`);
      return data;
    }

    const resp = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ values: rowArray }),
      }
    );
    const data = (await resp.json()) as Record<string, unknown>;
    if (!resp.ok) throw new Error(`Google Sheets update error: ${JSON.stringify(data)}`);
    return data;
  }

  // Gmail
  const op = String(config.operation || 'send_email');
  if (op === 'send_email') {
    const to = String(config.to || '').trim();
    const subject = String(config.subject || '').trim();
    const body = String(config.body || '');
    const rawEmail = [`To: ${to}`, `Subject: ${subject}`, 'Content-Type: text/plain; charset="UTF-8"', '', body].join('\r\n');
    const encoded = Buffer.from(rawEmail).toString('base64url');
    const resp = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ raw: encoded }),
    });
    const data = (await resp.json()) as Record<string, unknown>;
    if (!resp.ok) throw new Error(`Gmail send error: ${JSON.stringify(data)}`);
    return data;
  }

  if (op === 'search_messages') {
    const q = String(config.query || '').trim();
    const resp = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(q)}&maxResults=10`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    const data = (await resp.json()) as Record<string, unknown>;
    if (!resp.ok) throw new Error(`Gmail search error: ${JSON.stringify(data)}`);
    return data;
  }

  const msgId = String(config.query || '').trim();
  const resp = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(msgId)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const data = (await resp.json()) as Record<string, unknown>;
  if (!resp.ok) throw new Error(`Gmail read error: ${JSON.stringify(data)}`);
  return data;
}

export async function executeMicrosoftNode(
  db: DatabaseSync,
  workspaceId: string,
  nodeType: 'microsoft_outlook' | 'microsoft_excel' | 'microsoft_sharepoint',
  config: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const loaded = loadConnectionCredentials(
    db,
    workspaceId,
    config.credentialId ? String(config.credentialId) : undefined
  );
  if (!loaded) throw new ConfigurationRequiredError('Select a Microsoft 365 OAuth connection first.');

  const accessToken = await refreshOAuthTokenIfNeeded(
    db,
    loaded.id,
    workspaceId,
    'microsoft',
    loaded.creds
  );

  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };

  if (nodeType === 'microsoft_outlook') {
    const op = String(config.operation || 'send_email');
    if (op === 'send_email') {
      const resp = await fetch('https://graph.microsoft.com/v1.0/me/sendMail', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          message: {
            subject: String(config.subject || ''),
            body: { contentType: 'HTML', content: String(config.body || '') },
            toRecipients: [{ emailAddress: { address: String(config.to || '') } }],
          },
        }),
      });
      if (!resp.ok) {
        const err = await resp.text();
        throw new Error(`Outlook sendMail error: ${err}`);
      }
      return { sent: true, to: config.to };
    }
    const q = config.query ? `&$search="${encodeURIComponent(String(config.query))}"` : '';
    const resp = await fetch(
      `https://graph.microsoft.com/v1.0/me/messages?$top=10${q}`,
      { headers }
    );
    const data = (await resp.json()) as Record<string, unknown>;
    if (!resp.ok) throw new Error(`Outlook Graph error: ${JSON.stringify(data)}`);
    return data;
  }

  if (nodeType === 'microsoft_excel') {
    const op = String(config.operation || 'get_table_rows');
    const itemId = String(config.driveItemId || '').trim();
    const tableName = String(config.tableName || '').trim();
    if (op === 'list_workbooks') {
      const resp = await fetch(
        `https://graph.microsoft.com/v1.0/me/drive/root/search(q='.xlsx')`,
        { headers }
      );
      return (await resp.json()) as Record<string, unknown>;
    }
    if (op === 'list_worksheets') {
      const resp = await fetch(
        `https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(itemId)}/workbook/worksheets`,
        { headers }
      );
      return (await resp.json()) as Record<string, unknown>;
    }
    if (op === 'list_tables') {
      const resp = await fetch(
        `https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(itemId)}/workbook/tables`,
        { headers }
      );
      return (await resp.json()) as Record<string, unknown>;
    }
    if (op === 'add_table_row') {
      const values = Array.isArray(config.rowValues) ? config.rowValues : [config.rowValues];
      const resp = await fetch(
        `https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(itemId)}/workbook/tables/${encodeURIComponent(tableName)}/rows/add`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ values: Array.isArray(values[0]) ? values : [values] }),
        }
      );
      return (await resp.json()) as Record<string, unknown>;
    }
    const resp = await fetch(
      `https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(itemId)}/workbook/tables/${encodeURIComponent(tableName)}/rows`,
      { headers }
    );
    return (await resp.json()) as Record<string, unknown>;
  }

  // SharePoint
  const op = String(config.operation || 'get_list_items');
  const siteId = String(config.siteId || '').trim();
  const listId = String(config.listId || '').trim();
  if (op === 'list_sites') {
    const resp = await fetch('https://graph.microsoft.com/v1.0/sites?search=*', { headers });
    return (await resp.json()) as Record<string, unknown>;
  }
  if (op === 'list_lists') {
    const resp = await fetch(
      `https://graph.microsoft.com/v1.0/sites/${encodeURIComponent(siteId)}/lists`,
      { headers }
    );
    return (await resp.json()) as Record<string, unknown>;
  }
  if (op === 'create_list_item') {
    const resp = await fetch(
      `https://graph.microsoft.com/v1.0/sites/${encodeURIComponent(siteId)}/lists/${encodeURIComponent(listId)}/items`,
      { method: 'POST', headers, body: JSON.stringify({ fields: config.fields || {} }) }
    );
    return (await resp.json()) as Record<string, unknown>;
  }
  if (op === 'update_list_item') {
    const itemId = String(config.itemId || '').trim();
    const resp = await fetch(
      `https://graph.microsoft.com/v1.0/sites/${encodeURIComponent(siteId)}/lists/${encodeURIComponent(listId)}/items/${encodeURIComponent(itemId)}/fields`,
      { method: 'PATCH', headers, body: JSON.stringify(config.fields || {}) }
    );
    return (await resp.json()) as Record<string, unknown>;
  }
  const resp = await fetch(
    `https://graph.microsoft.com/v1.0/sites/${encodeURIComponent(siteId)}/lists/${encodeURIComponent(listId)}/items?expand=fields`,
    { headers }
  );
  return (await resp.json()) as Record<string, unknown>;
}
