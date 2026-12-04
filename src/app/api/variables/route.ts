import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser, dbBool } from '@/server/db';
import { newId, nowIso, writeAuditLog } from '@/server/db/store';
import { encryptCredentialPayload, maskSecret } from '@/server/security/crypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** F05 — name pattern enforced by both zod and the database CHECK. */
const VARIABLE_NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,49}$/;

const createSchema = z.object({
  name: z.string().regex(VARIABLE_NAME_PATTERN, 'Variable name must be UPPERCASE (A-Z, digits, _), starting with a letter.'),
  value: z.string().min(1).max(10000),
  isSecret: z.boolean().optional(),
});

/** GET /api/variables — list workspace variables (values never leave the server). */
export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const rows = await db.all<{
        id: string;
        name: string;
        masked_hint: string;
        is_secret: number | boolean;
        created_at: string;
        updated_at: string;
      }>(
        'SELECT id, name, masked_hint, is_secret, created_at, updated_at FROM workspace_variables WHERE workspace_id = ? ORDER BY name ASC',
        auth.workspaceId
      );

      return json({
        variables: rows.map((r) => ({
          id: r.id,
          name: r.name,
          masked_hint: r.masked_hint,
          is_secret: dbBool(r.is_secret),
          created_at: r.created_at,
          updated_at: r.updated_at,
        })),
      });
    })
  );
}

/** POST /api/variables — create a variable (value stored AES-GCM encrypted). */
export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const body = await parseJsonBody<unknown>(request);
      const parsed = createSchema.safeParse(body ?? {});
      if (!parsed.success) {
        return fail(400, parsed.error.issues[0]?.message || 'Invalid variable payload.');
      }

      const existing = await db.get<{ id: string }>(
        'SELECT id FROM workspace_variables WHERE workspace_id = ? AND name = ?',
        auth.workspaceId,
        parsed.data.name
      );
      if (existing) {
        return fail(409, 'A variable with this name already exists.');
      }

      const now = nowIso();
      const id = newId();
      await db.run(
        `INSERT INTO workspace_variables (id, workspace_id, name, encrypted_value, masked_hint, is_secret, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        auth.workspaceId,
        parsed.data.name,
        encryptCredentialPayload({ value: parsed.data.value }),
        maskSecret(parsed.data.value),
        parsed.data.isSecret === true,
        now,
        now
      );

      await writeAuditLog(db, auth.workspaceId, auth.userId, 'variable.created', 'workspace_variable', id, {
        name: parsed.data.name,
      });

      return json(
        {
          variable: {
            id,
            name: parsed.data.name,
            masked_hint: maskSecret(parsed.data.value),
            is_secret: parsed.data.isSecret === true,
            created_at: now,
            updated_at: now,
          },
        },
        201
      );
    })
  );
}
