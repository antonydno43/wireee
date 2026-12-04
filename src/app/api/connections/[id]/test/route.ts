import type { NextRequest } from 'next/server';
import { withAuth, fail, json } from '@/server/http';
import { withUser } from '@/server/db';
import type { DbRow } from '@/server/db';
import { nowIso } from '@/server/db/store';
import { decryptCredentialPayload } from '@/server/security/crypto';
import { testConnectionCredentials } from '@/server/connectors/adapters';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const row = await db.get<DbRow>('SELECT * FROM connections WHERE id = ? AND workspace_id = ?', id, wsId);
      if (!row) return fail(404, 'Connection not found.');

      const creds = decryptCredentialPayload(String(row.encrypted_credentials));
      const testRes = await testConnectionCredentials(String(row.provider), creds);
      const now = nowIso();

      await db.run(
        'UPDATE connections SET connection_status = ?, last_tested_at = ?, last_error = ?, updated_at = ? WHERE id = ? AND workspace_id = ?',
        testRes.status,
        now,
        testRes.ok ? null : testRes.message,
        now,
        String(row.id),
        wsId
      );

      return json(testRes);
    })
  );
}
