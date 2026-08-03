import { config } from '../config.js';
import { logger } from '../logger.js';

/**
 * Email seam. Invitations go through this interface so a real provider
 * (SendGrid / Resend / SES) can be dropped in by implementing EmailProvider and
 * assigning it to `email` below — the ONLY place to change.
 *
 * Until then, the console provider logs the invite link so the flow is fully
 * usable (share the link manually). This is the documented "missing path".
 */
export interface EmailProvider {
  sendInvitation(
    to: string,
    args: { orgName: string; inviteUrl: string; inviterEmail: string },
  ): Promise<void>;
}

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
}

/** Swap this for a real provider to enable actual invitation emails. */
export const email: EmailProvider = new ConsoleEmailProvider();

/** Build the accept-invitation URL the user clicks. */
export function inviteUrl(token: string): string {
  return `${config.auth.appUrl}/accept-invite?token=${encodeURIComponent(token)}`;
}
