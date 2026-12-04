import type { NextRequest } from 'next/server';
import { withAuth, fail, json } from '@/server/http';
import { withUser, dbBool } from '@/server/db';
import type { DbRow } from '@/server/db';
import { nowIso } from '@/server/db/store';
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

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const row = await db.get<DbRow>('SELECT * FROM connections WHERE id = ? AND workspace_id = ?', id, wsId);
      if (!row) return fail(404, 'Connection not found.');

      const rawBody = await readJsonBody<{
        connection_name?: string;
        credentials?: Record<string, unknown>;
        autoTestEnabled?: boolean;
        auto_test_enabled?: boolean;
      }>(request);
      if (rawBody === null) return fail(400, 'Invalid request body.');
      const body = rawBody;
      const nextName = body.connection_name?.trim() || String(row.connection_name);
      let nextEncrypted = String(row.encrypted_credentials);
      let nextHint = String(row.masked_hint);
      let nextStatus = String(row.connection_status);

      if (body.credentials && Object.keys(body.credentials).length > 0) {
        nextEncrypted = encryptCredentialPayload(body.credentials);
        const sample = String(
          body.credentials.apiKey ||
            body.credentials.token ||
            body.credentials.botToken ||
            body.credentials.webhookUrl ||
            ''
        );
        nextHint = sample ? maskSecret(sample) : nextHint;
        const t = await testConnectionCredentials(String(row.provider), body.credentials);
        nextStatus = t.status;
      }

      // F14 — opt-in periodic credential tests (dispatcher pass every ~10 min
      // records connection_test_history rows and flags after 3 failures).
      const nextAutoTest =
        body.auto_test_enabled !== undefined
          ? body.auto_test_enabled
          : body.autoTestEnabled !== undefined
            ? body.autoTestEnabled
            : dbBool(row.auto_test_enabled);

      await db.run(
        'UPDATE connections SET connection_name = ?, encrypted_credentials = ?, masked_hint = ?, connection_status = ?, auto_test_enabled = ?, updated_at = ? WHERE id = ? AND workspace_id = ?',
        nextName,
        nextEncrypted,
        nextHint,
        nextStatus,
        nextAutoTest,
        nowIso(),
        String(row.id),
        wsId
      );

      return json({ ok: true });
    })
  );
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      await db.run('DELETE FROM connections WHERE id = ? AND workspace_id = ?', id, auth.workspaceId);
      return json({ ok: true });
    })
  );
}
