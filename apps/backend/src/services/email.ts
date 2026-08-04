import { config } from '../config.js';
import { logger } from '../logger.js';

/**
 * Email seam. Transactional email (invitations, verification) goes through this
 * interface so the delivery mechanism is swappable in one place.
 *
 *  - ResendEmailProvider — real delivery via Resend's HTTPS API. Used whenever
 *    RESEND_API_KEY is set. Google Cloud blocks outbound SMTP, so an HTTPS email
 *    API (not raw SMTP) is required on Cloud Run.
 *  - ConsoleEmailProvider — logs the link instead of sending. The fallback for
 *    local dev and self-hosting without an email provider configured.
 */
export interface EmailProvider {
  sendInvitation(
    to: string,
    args: { orgName: string; inviteUrl: string; inviterEmail: string },
  ): Promise<void>;
  sendVerification(to: string, args: { verifyUrl: string }): Promise<void>;
  /** Deliver a pre-rendered report/digest (scheduled dashboard email). */
  sendReport(to: string, args: { subject: string; html: string }): Promise<void>;
}

// ---------------------------------------------------------------------------
//  Console provider (no email configured)
// ---------------------------------------------------------------------------

class ConsoleEmailProvider implements EmailProvider {
  async sendInvitation(
    to: string,
    { orgName, inviteUrl }: { orgName: string; inviteUrl: string; inviterEmail: string },
  ): Promise<void> {
    logger.warn(
      { to, orgName, inviteUrl },
      `[email:not-configured] Invitation for ${to} to join "${orgName}". ` +
        `No email provider is set — share this link manually: ${inviteUrl}`,
    );
  }

  async sendVerification(to: string, { verifyUrl }: { verifyUrl: string }): Promise<void> {
    logger.warn(
      { to, verifyUrl },
      `[email:not-configured] Verify link for ${to} — no email provider is set. ` +
        `Open this link to verify: ${verifyUrl}`,
    );
  }

  async sendReport(to: string, { subject }: { subject: string; html: string }): Promise<void> {
    logger.warn({ to, subject }, `[email:not-configured] Report "${subject}" for ${to} not sent (no email provider).`);
  }
}

// ---------------------------------------------------------------------------
//  Resend provider (HTTPS API)
// ---------------------------------------------------------------------------

class ResendEmailProvider implements EmailProvider {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
  ) {}

  private async deliver(to: string, subject: string, html: string): Promise<void> {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: this.from, to, subject, html }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      logger.error({ to, status: res.status, detail }, 'Resend email delivery failed');
      throw new Error(`Email delivery failed (${res.status})`);
    }
  }

  async sendInvitation(
    to: string,
    { orgName, inviteUrl, inviterEmail }: { orgName: string; inviteUrl: string; inviterEmail: string },
  ): Promise<void> {
    await this.deliver(
      to,
      `You're invited to ${orgName} on Data Assistant`,
      emailShell(
        `Join ${escapeHtml(orgName)}`,
        `${inviterEmail ? `${escapeHtml(inviterEmail)} invited you` : "You've been invited"} to the ` +
          `<strong>${escapeHtml(orgName)}</strong> workspace on Data Assistant.`,
        'Accept invitation',
        inviteUrl,
      ),
    );
  }

  async sendVerification(to: string, { verifyUrl }: { verifyUrl: string }): Promise<void> {
    await this.deliver(
      to,
      'Verify your email — Data Assistant',
      emailShell(
        'Verify your email',
        'Confirm this email address to activate your Data Assistant workspace.',
        'Verify email',
        verifyUrl,
      ),
    );
  }

  async sendReport(to: string, { subject, html }: { subject: string; html: string }): Promise<void> {
    await this.deliver(to, subject, html);
  }
}

// ---------------------------------------------------------------------------
//  Shared HTML
// ---------------------------------------------------------------------------

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );
}

/** A minimal, inline-styled email body (email clients ignore <style>/external CSS). */
function emailShell(heading: string, body: string, cta: string, url: string): string {
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#1a1a1a">
  <h1 style="font-size:20px;margin:0 0 12px">${escapeHtml(heading)}</h1>
  <p style="font-size:14px;line-height:1.6;color:#444;margin:0 0 24px">${body}</p>
  <a href="${escapeHtml(url)}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-size:14px;font-weight:600">${escapeHtml(cta)}</a>
  <p style="font-size:12px;color:#888;margin:24px 0 0">If the button doesn't work, paste this link into your browser:<br>${escapeHtml(url)}</p>
</div>`;
}

// ---------------------------------------------------------------------------

export const email: EmailProvider = config.email.resendApiKey
  ? new ResendEmailProvider(config.email.resendApiKey, config.email.from)
  : new ConsoleEmailProvider();

/**
 * Whether the app can actually deliver email. Signup email-verification is only
 * enforced when this is true — otherwise a self-hosted install with signup on but
 * no email provider would lock new users out (the verify link only hits the logs).
 */
export const emailDeliveryEnabled = Boolean(config.email.resendApiKey);

logger.info(
  { provider: config.email.resendApiKey ? 'resend' : 'console' },
  'email provider initialized',
);

/** Build the accept-invitation URL the user clicks. */
export function inviteUrl(token: string): string {
  return `${config.auth.appUrl}/accept-invite?token=${encodeURIComponent(token)}`;
}

/** Build the email-verification URL the user clicks. */
export function verifyUrl(token: string): string {
  return `${config.auth.appUrl}/api/auth/verify?token=${encodeURIComponent(token)}`;
}
