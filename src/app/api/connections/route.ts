import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { withAuth, fail, json } from '@/server/http';
import { withUser } from '@/server/db';
import type { DbRow } from '@/server/db';
import { getProviderConfigurationStatus } from '@/server/db/supabase-client';
import { newId, nowIso, writeAuditLog } from '@/server/db/store';
import { encryptCredentialPayload, maskSecret } from '@/server/security/crypto';
import { testConnectionCredentials } from '@/server/connectors/adapters';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Read the JSON request body; an empty body parses as `{}` (Express parity). */
async function readJsonBody<T>(request: NextRequest): Promise<T | null> {
  try {
    const raw = await request.text();
    if (!raw.trim()) return {} as T;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

const createConnectionSchema = z.object({
  provider: z.string().min(1),
  connection_name: z.string().min(1).max(100),
  credentials: z.record(z.string(), z.unknown()),
  testOnSave: z.boolean().optional(),
});

export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const rows = await db.all<DbRow>(
        'SELECT id, workspace_id, provider, connection_name, encryption_version, connection_status, masked_hint, last_tested_at, last_error, created_at, updated_at FROM connections WHERE workspace_id = ? ORDER BY updated_at DESC',
        auth.workspaceId
      );
      return json({ connections: rows, providers: getProviderConfigurationStatus() });
    })
  );
}

export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const rawBody = await readJsonBody<unknown>(request);
      if (rawBody === null) return fail(400, 'Invalid request body.');
      const parsed = createConnectionSchema.safeParse(rawBody);
      if (!parsed.success) return fail(400, 'Invalid connection payload.');

      const creds = parsed.data.credentials;
      const secretSample = String(
        creds.apiKey ||
          creds.token ||
          creds.botToken ||
          creds.webhookUrl ||
          creds.accessToken ||
          creds.password ||
          ''
      );
      const maskedHint = secretSample
        ? maskSecret(secretSample)
        : String(creds.url || creds.username || 'Configured');
      const encrypted = encryptCredentialPayload(creds);

      let status: 'connected' | 'configuration_required' | 'error' = 'configuration_required';
      let lastError: string | null = null;
      let testedAt: string | null = null;

      if (parsed.data.testOnSave !== false) {
        const testRes = await testConnectionCredentials(parsed.data.provider, creds);
        status = testRes.status;
        lastError = testRes.ok ? null : testRes.message;
        testedAt = nowIso();
      }

      const id = newId();
      const now = nowIso();
      await db.run(
        `INSERT INTO connections (id, workspace_id, provider, connection_name, encrypted_credentials, encryption_version, connection_status, masked_hint, last_tested_at, last_error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
        id,
        auth.workspaceId,
        parsed.data.provider,
        parsed.data.connection_name.trim(),
        encrypted,
        status,
        maskedHint,
        testedAt,
        lastError,
        now,
        now
      );

      await writeAuditLog(db, auth.workspaceId, auth.userId, 'connection.created', 'connection', id, {
        provider: parsed.data.provider,
      });

      return json(
        {
          connection: {
            id,
            provider: parsed.data.provider,
            connection_name: parsed.data.connection_name.trim(),
            connection_status: status,
            masked_hint: maskedHint,
            last_tested_at: testedAt,
            last_error: lastError,
          },
        },
        201
      );
    })
  );
}
