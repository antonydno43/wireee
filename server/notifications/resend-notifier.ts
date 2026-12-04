import { Resend } from 'resend';
import type { DatabaseSync } from 'node:sqlite';
import type { DbClient, DbRow } from '../db/types';
import { dbBool } from '../db/types';
import { newId, nowIso } from '../db/store';

/**
 * Resend email delivery + in-app notification center writes (F07).
 *
 * Ported from the sync SQLite client to the async `DbClient` contract. The
 * public functions still accept a legacy `DatabaseSync` handle so the
 * not-yet-deleted Express server (server/routes/api.ts) keeps working — the
 * handle is normalized once at the entry point.
 */

function isLegacySyncDb(db: unknown): db is DatabaseSync {
  return typeof (db as DatabaseSync | null | undefined)?.prepare === 'function';
}

/** Normalize a `DbClient | DatabaseSync` argument to the async contract. */
function asDbClient(db: DbClient | DatabaseSync): DbClient {
  if (isLegacySyncDb(db)) {
    const sync = db;
    return {
      get: <T extends DbRow = DbRow>(sql: string, ...params: unknown[]) =>
        Promise.resolve(sync.prepare(sql).get(...(params as never[])) as T | undefined),
      all: <T extends DbRow = DbRow>(sql: string, ...params: unknown[]) =>
        Promise.resolve(sync.prepare(sql).all(...(params as never[])) as T[]),
      run: async (sql: string, ...params: unknown[]) => ({
        changes: Number(sync.prepare(sql).run(...(params as never[])).changes),
      }),
    } as DbClient;
  }
  return db as DbClient;
}

/**
 * In-App Notification Center row (F07). Types used by the product:
 * execution_failed | execution_succeeded | gate_pending | member_joined |
 * connection_error | share_created | system. `link` is a hash route such as
 * `#/executions/<id>`.
 */
export async function createInAppNotification(
  db: DbClient,
  workspaceId: string,
  type: string,
  title: string,
  body: string,
  link: string
): Promise<void> {
  await db.run(
    'INSERT INTO in_app_notifications (id, workspace_id, type, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    newId(),
    workspaceId,
    type,
    title,
    body,
    link,
    nowIso()
  );
}

export async function sendWorkspaceNotification(
  db: DbClient | DatabaseSync,
  params: {
    workspaceId: string;
    notificationType:
      | 'execution_failed'
      | 'execution_succeeded'
      | 'integration_auth_expired'
      | 'usage_limit_reached'
      | 'billing_status_changed'
      | 'password_reset';
    subject: string;
    htmlBody: string;
    textBody: string;
  }
): Promise<void> {
  const client = asDbClient(db);

  const pref = await client.get<{ enabled: number | boolean }>(
    'SELECT enabled FROM notification_preferences WHERE workspace_id = ? AND notification_type = ?',
    params.workspaceId,
    params.notificationType
  );

  if (pref && !dbBool(pref.enabled)) {
    return;
  }

  const owner = await client.get<{ email: string; full_name: string }>(
    'SELECT u.email, u.full_name FROM workspaces w JOIN users u ON u.id = w.owner_user_id WHERE w.id = ?',
    params.workspaceId
  );

  if (!owner?.email) return;

  await sendTransactionalEmail({
    db: client,
    workspaceId: params.workspaceId,
    to: owner.email,
    notificationType: params.notificationType,
    subject: params.subject,
    htmlBody: params.htmlBody,
    textBody: params.textBody,
    footerNote: `You received this workspace notification because "${params.notificationType}" alerts are enabled in Settings.`,
  });
}

interface TransactionalEmailParams {
  /** Optional: when provided (with workspaceId) a notification_deliveries row records the attempt. */
  db?: DbClient | DatabaseSync;
  workspaceId?: string;
  to: string;
  notificationType: string;
  subject: string;
  htmlBody: string;
  textBody: string;
  footerNote?: string;
}

/** Shared Resend pipeline: preference-free send + delivery bookkeeping. */
async function sendTransactionalEmail(params: TransactionalEmailParams): Promise<void> {
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const fromEmail =
    process.env.RESEND_FROM_EMAIL?.trim() || 'Flow Studio <notifications@flowstudio.app>';

  const recordDelivery = async (
    status: 'sent' | 'failed' | 'skipped',
    providerMessageId: string | null,
    errorMessage: string | null
  ): Promise<void> => {
    if (!params.workspaceId) return;
    try {
      const db = params.db ? asDbClient(params.db) : null;
      if (!db) return;
      await db.run(
        'INSERT INTO notification_deliveries (id, workspace_id, notification_type, recipient_email, subject, status, provider_message_id, error_message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        newId(),
        params.workspaceId,
        params.notificationType,
        params.to,
        params.subject,
        status,
        providerMessageId,
        errorMessage,
        nowIso()
      );
    } catch {
      // Delivery bookkeeping must never break the sending path.
    }
  };

  if (!resendKey) {
    await recordDelivery('skipped', null, 'RESEND_API_KEY is not configured on the server.');
    return;
  }

  const resend = new Resend(resendKey);
  const brandedHtml = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 580px; margin: 0 auto; padding: 24px; background: #F5F7FB; color: #202A3B;">
      <div style="background: #ffffff; border: 1px solid #E2E8F0; border-radius: 12px; padding: 24px;">
        <div style="font-weight: 700; font-size: 16px; color: #2563EB; margin-bottom: 16px;">Flow Studio</div>
        ${params.htmlBody}
        ${
          params.footerNote
            ? `<hr style="border: none; border-top: 1px solid #E2E8F0; margin: 20px 0;" />
               <p style="font-size: 12px; color: #64748B; margin: 0;">${params.footerNote}</p>`
            : ''
        }
      </div>
    </div>
  `;

  try {
    const res = await resend.emails.send({
      from: fromEmail,
      to: [params.to],
      subject: params.subject,
      html: brandedHtml,
      text: params.textBody,
    });

    await recordDelivery(res.error ? 'failed' : 'sent', res.data?.id || null, res.error?.message || null);
  } catch (err) {
    await recordDelivery('failed', null, err instanceof Error ? err.message : 'Resend delivery failed');
  }
}

/** F03 — approval gate request email with public approve/reject token links. */
export async function sendGateDecisionEmail(params: {
  to: string;
  workflowName: string;
  nodeName: string;
  approveUrl: string;
  rejectUrl: string;
  note?: string;
  /** Optional delivery bookkeeping (notification_deliveries row). */
  db?: DbClient | DatabaseSync;
  workspaceId?: string;
}): Promise<void> {
  const noteHtml = params.note
    ? `<p style="margin: 16px 0; padding: 12px; background: #F8FAFC; border-left: 3px solid #2563EB; font-size: 14px;">${params.note}</p>`
    : '';

  await sendTransactionalEmail({
    db: params.db,
    workspaceId: params.workspaceId,
    to: params.to,
    notificationType: 'gate_pending',
    subject: `Flow Studio — Approval needed: ${params.workflowName}`,
    htmlBody: `
      <p style="font-size: 15px;">Workflow <strong>${escapeHtml(params.workflowName)}</strong> is paused at the
        <strong>${escapeHtml(params.nodeName)}</strong> approval gate and waiting for your decision.</p>
      ${noteHtml}
      <p style="margin: 24px 0; text-align: center;">
        <a href="${params.approveUrl}" style="display: inline-block; background: #16A34A; color: #ffffff; text-decoration: none; font-weight: 600; padding: 12px 28px; border-radius: 8px; margin: 0 8px;">Approve</a>
        <a href="${params.rejectUrl}" style="display: inline-block; background: #DC2626; color: #ffffff; text-decoration: none; font-weight: 600; padding: 12px 28px; border-radius: 8px; margin: 0 8px;">Reject</a>
      </p>
      <p style="font-size: 13px; color: #64748B;">Or copy these links:<br/>
        Approve: ${escapeHtml(params.approveUrl)}<br/>
        Reject: ${escapeHtml(params.rejectUrl)}</p>
    `,
    textBody: [
      `Workflow "${params.workflowName}" is paused at the "${params.nodeName}" approval gate and waiting for your decision.`,
      params.note ? `Note: ${params.note}` : '',
      '',
      `Approve: ${params.approveUrl}`,
      `Reject: ${params.rejectUrl}`,
    ]
      .filter(Boolean)
      .join('\n'),
  });
}

/** F02 — team member invitation email. */
export async function sendMemberInvitationEmail(params: {
  to: string;
  workspaceName: string;
  inviteUrl: string;
  /** Optional delivery bookkeeping (notification_deliveries row). */
  db?: DbClient | DatabaseSync;
  workspaceId?: string;
}): Promise<void> {
  await sendTransactionalEmail({
    db: params.db,
    workspaceId: params.workspaceId,
    to: params.to,
    notificationType: 'member_invitation',
    subject: `Flow Studio — You're invited to join ${params.workspaceName}`,
    htmlBody: `
      <p style="font-size: 15px;">You have been invited to collaborate in the
        <strong>${escapeHtml(params.workspaceName)}</strong> workspace on Flow Studio.</p>
      <p style="margin: 24px 0; text-align: center;">
        <a href="${params.inviteUrl}" style="display: inline-block; background: #2563EB; color: #ffffff; text-decoration: none; font-weight: 600; padding: 12px 28px; border-radius: 8px;">Accept Invitation</a>
      </p>
      <p style="font-size: 13px; color: #64748B;">Or copy this link: ${escapeHtml(params.inviteUrl)}</p>
    `,
    textBody: [
      `You have been invited to collaborate in the "${params.workspaceName}" workspace on Flow Studio.`,
      '',
      `Accept invitation: ${params.inviteUrl}`,
    ].join('\n'),
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
