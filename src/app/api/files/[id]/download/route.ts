import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { fail, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { getFile } from '@/server/files/storage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const { id } = await params;
      const file = await db.get<{ storage_path: string; file_name: string; mime_type: string }>(
        'SELECT * FROM workspace_files WHERE id = ? AND workspace_id = ?',
        id,
        auth.workspaceId
      );
      if (!file) return fail(404, 'File not found.');

      const buffer = await getFile(file.storage_path);
      if (!buffer) return fail(404, 'File content missing.');

      return new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': file.mime_type,
          'Content-Disposition': `attachment; filename="${file.file_name}"`,
        },
      });
    })
  );
}
