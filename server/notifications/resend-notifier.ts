import { Resend } from 'resend';
import type { DatabaseSync } from 'node:sqlite';
import { newId, nowIso } from '../db/store';

export async function sendWorkspaceNotification(
  db: DatabaseSync,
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
  const pref = db
    .prepare(
      'SELECT enabled FROM notification_preferences WHERE workspace_id = ? AND notification_type = ?'
    )
    .get(params.workspaceId, params.notificationType) as { enabled: number } | undefined;

  if (pref && pref.enabled === 0) {
    return;
  }

  const owner = db
    .prepare(
      'SELECT u.email, u.full_name FROM workspaces w JOIN users u ON u.id = w.owner_user_id WHERE w.id = ?'
    )
    .get(params.workspaceId) as { email: string; full_name: string } | undefined;

  if (!owner?.email) return;

  const resendKey = process.env.RESEND_API_KEY?.trim();
  const fromEmail =
    process.env.RESEND_FROM_EMAIL?.trim() || 'Flow Studio <notifications@flowstudio.app>';

  if (!resendKey) {
    db.prepare(
      'INSERT INTO notification_deliveries (id, workspace_id, notification_type, recipient_email, subject, status, error_message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      newId(),
      params.workspaceId,
      params.notificationType,
      owner.email,
      params.subject,
      'skipped',
      'RESEND_API_KEY is not configured on the server.',
      nowIso()
    );
    return;
  }

  const resend = new Resend(resendKey);
  const brandedHtml = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 580px; margin: 0 auto; padding: 24px; background: #F5F7FB; color: #202A3B;">
      <div style="background: #ffffff; border: 1px solid #E2E8F0; border-radius: 12px; padding: 24px;">
        <div style="font-weight: 700; font-size: 16px; color: #2563EB; margin-bottom: 16px;">Flow Studio</div>
        ${params.htmlBody}
        <hr style="border: none; border-top: 1px solid #E2E8F0; margin: 20px 0;" />
        <p style="font-size: 12px; color: #64748B; margin: 0;">You received this workspace notification because "${params.notificationType}" alerts are enabled in Settings.</p>
      </div>
    </div>
  `;

  try {
    const res = await resend.emails.send({
      from: fromEmail,
      to: [owner.email],
      subject: params.subject,
      html: brandedHtml,
      text: params.textBody,
    });

    db.prepare(
      'INSERT INTO notification_deliveries (id, workspace_id, notification_type, recipient_email, subject, status, provider_message_id, error_message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      newId(),
      params.workspaceId,
      params.notificationType,
      owner.email,
      params.subject,
      res.error ? 'failed' : 'sent',
      res.data?.id || null,
      res.error?.message || null,
      nowIso()
    );
  } catch (err) {
    db.prepare(
      'INSERT INTO notification_deliveries (id, workspace_id, notification_type, recipient_email, subject, status, error_message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      newId(),
      params.workspaceId,
      params.notificationType,
      owner.email,
      params.subject,
      'failed',
      err instanceof Error ? err.message : 'Resend delivery failed',
      nowIso()
    );
  }
}
