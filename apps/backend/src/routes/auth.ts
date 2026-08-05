import {
  addMember,
  countOwners,
  countUsers,
  createInvitation,
  createOrganization,
  createUser,
  getInvitationByToken,
  getMembership,
  getOrganization,
  getOrgSso,
  getOrgSsoByDomain,
  getUserByEmail,
  getUserById,
  listMembers,
  listMembershipsForUser,
  listPendingInvitations,
  markEmailVerified,
  markInvitationAccepted,
  removeMember,
  setUserAttributes,
  updateMemberRole,
  upsertOrgSso,
  type UserRole,
} from '@dataassistant/db';
import {
  AcceptInviteRequestSchema,
  CreateUserRequestSchema,
  InviteRequestSchema,
  LoginRequestSchema,
  SignupRequestSchema,
  SsoConfigSchema,
  SsoLookupResponseSchema,
  UpdateMemberRoleRequestSchema,
  UpdateSsoConfigRequestSchema,
  UpdateUserAttributesRequestSchema,
} from '@dataassistant/shared';
import { randomBytes } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { activeOrgId, requireAdmin, requireAuth } from '../middleware/auth.js';
import { hashPassword, signShortLived, signToken, verifyPassword, verifyShortLived } from '../services/auth.js';
import { email, emailDeliveryEnabled, inviteUrl, verifyUrl } from '../services/email.js';
import { buildAuthUrl, discover, exchangeCode, pkcePair, randomToken, verifyIdToken } from '../services/oidc.js';
import { appPool } from '../services/sources.js';

export const authRouter = Router();

function setAuthCookie(res: Response, token: string): void {
  res.cookie('token', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.auth.cookieSecure,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

/** Sign in a user with a chosen active organization. */
function startSession(
  res: Response,
  user: { id: string; email: string; name: string | null },
  org: { id: string; name: string; role: UserRole },
): unknown {
  setAuthCookie(res, signToken({ userId: user.id, email: user.email, orgId: org.id, role: org.role }));
  return {
    user: { id: user.id, email: user.email, name: user.name, role: org.role, active: true },
    org: { id: org.id, name: org.name, role: org.role },
  };
}

// ---------------------------------------------------------------------- SSO
const SSO_TX_COOKIE = 'sso_tx';
const SSO_TX_PATH = '/api/auth/sso';
interface SsoTx {
  orgId: string;
  state: string;
  nonce: string;
  verifier: string;
  redirectUri: string;
}

const domainOf = (email: string): string => (email.split('@')[1] ?? '').trim().toLowerCase();

/** Send a 24h email-verification link for a freshly signed-up (unverified) user. */
async function sendVerificationEmail(user: { id: string; email: string }): Promise<void> {
  const token = signShortLived({ sub: user.id, email: user.email, purpose: 'verify_email' }, '1d');
  // Delivery is best-effort: a provider failure (e.g. Resend test-mode 403 to a
  // non-owner address) must NOT crash signup. Log and move on — the account still
  // exists and the link can be re-sent once a sending domain is verified.
  await email
    .sendVerification(user.email, { verifyUrl: verifyUrl(token) })
    .catch((err) => logger.warn({ err, email: user.email }, 'verification email delivery failed'));
}

/**
 * The public origin the browser reached us at — for the OIDC redirect URI. This
 * MUST match what's registered in the IdP, so behind a proxy set APP_PUBLIC_URL.
 * Falls back to the X-Forwarded-* headers, then the request host.
 */
function ssoBaseUrl(req: Request): string {
  if (config.auth.publicUrl) return config.auth.publicUrl.replace(/\/+$/, '');
  const proto = (((req.headers['x-forwarded-proto'] as string) || req.protocol).split(',')[0] ?? 'http').trim();
  const host = (((req.headers['x-forwarded-host'] as string) || req.get('host') || '').split(',')[0] ?? '').trim();
  return `${proto}://${host}`;
}
const ssoError = (base: string, code: string) => `${base}/?sso_error=${code}`;

// -------------------------------------------------------------- onboarding

/** GET /api/auth/setup-status — does this instance need first-run setup? */
authRouter.get('/auth/setup-status', async (_req, res, next) => {
  try {
    res.json({ needsSetup: (await countUsers(appPool)) === 0, signupEnabled: config.auth.signupEnabled });
  } catch (err) {
    next(err);
  }
});

/** POST /api/auth/setup — create the first admin + organization (self-hosted). */
authRouter.post('/auth/setup', async (req, res, next) => {
  try {
    if ((await countUsers(appPool)) > 0) {
      res.status(409).json({ error: 'Setup has already been completed.' });
      return;
    }
    const parsed = SignupRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const org = await createOrganization(appPool, { name: parsed.data.organizationName });
    const user = await createUser(appPool, {
      email: parsed.data.email,
      passwordHash: await hashPassword(parsed.data.password),
      name: parsed.data.name ?? null,
      role: 'owner',
    });
    await addMember(appPool, { orgId: org.id, userId: user.id, role: 'owner' });
    res.status(201).json(startSession(res, user, { id: org.id, name: org.name, role: 'owner' }));
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/auth/signup — public self-serve signup (cloud). Creates the org +
 * owner as UNVERIFIED and emails a verification link; the account can't log in
 * until it's verified. Returns { needsVerification } rather than a session.
 */
authRouter.post('/auth/signup', async (req, res, next) => {
  try {
    if (!config.auth.signupEnabled) {
      res.status(403).json({ error: 'Sign-up is disabled on this instance.' });
      return;
    }
    const parsed = SignupRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    // Verify by email only when the app can actually send it. With no email
    // provider (typical self-host), signup auto-verifies and logs straight in.
    const requireVerification = emailDeliveryEnabled;

    const existing = await getUserByEmail(appPool, parsed.data.email);
    if (existing) {
      // A pending (unverified) signup just gets a fresh link, not an error.
      if (!existing.emailVerified) {
        await sendVerificationEmail(existing);
        res.status(200).json({ needsVerification: true, email: existing.email });
        return;
      }
      res.status(409).json({ error: 'An account with that email already exists.' });
      return;
    }
    const org = await createOrganization(appPool, { name: parsed.data.organizationName });
    const user = await createUser(appPool, {
      email: parsed.data.email,
      passwordHash: await hashPassword(parsed.data.password),
      name: parsed.data.name ?? null,
      role: 'owner',
      emailVerified: !requireVerification,
    });
    await addMember(appPool, { orgId: org.id, userId: user.id, role: 'owner' });
    if (requireVerification) {
      await sendVerificationEmail({ id: user.id, email: user.email });
      res.status(201).json({ needsVerification: true, email: user.email });
      return;
    }
    // No email to verify against — sign in immediately.
    res.status(201).json(startSession(res, user, { id: org.id, name: org.name, role: 'owner' }));
  } catch (err) {
    next(err);
  }
});

/** POST /api/auth/resend-verification — re-send the verify link (always 200). */
authRouter.post('/auth/resend-verification', async (req, res, next) => {
  try {
    const target = String((req.body as { email?: string } | undefined)?.email ?? '');
    const user = target ? await getUserByEmail(appPool, target) : null;
    if (user && !user.emailVerified) await sendVerificationEmail(user);
    // Never reveal whether an account exists / its state.
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** GET /api/auth/verify?token= — verify an email, start the session, redirect. */
authRouter.get('/auth/verify', async (req, res) => {
  const base = ssoBaseUrl(req);
  try {
    const token = String(req.query.token ?? '');
    const payload = token
      ? verifyShortLived<{ sub: string; email: string; purpose: string }>(token)
      : null;
    if (!payload || payload.purpose !== 'verify_email') {
      res.redirect(`${base}/?verify_error=invalid`);
      return;
    }
    const user = await getUserById(appPool, payload.sub);
    if (!user) {
      res.redirect(`${base}/?verify_error=invalid`);
      return;
    }
    await markEmailVerified(appPool, user.id);
    const memberships = await listMembershipsForUser(appPool, user.id);
    const active = memberships[0];
    if (!active) {
      res.redirect(`${base}/?verify_error=no_org`);
      return;
    }
    startSession(res, { id: user.id, email: user.email, name: user.name }, {
      id: active.orgId,
      name: active.orgName,
      role: active.role,
    });
    res.redirect(`${base}/?verified=1`);
  } catch (err) {
    logger.error({ err }, 'email verification failed');
    res.redirect(`${base}/?verify_error=failed`);
  }
});

// -------------------------------------------------------------- session

authRouter.post('/auth/login', async (req, res, next) => {
  try {
    const parsed = LoginRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request' });
      return;
    }
    // If the email's org enforces SSO, password login is disabled for it.
    const enforcing = await getOrgSsoByDomain(appPool, domainOf(parsed.data.email));
    if (enforcing?.enforced) {
      res.status(403).json({ error: 'Your organization requires single sign-on. Please use “Sign in with SSO”.' });
      return;
    }
    const user = await getUserByEmail(appPool, parsed.data.email);
    const ok = user && user.active && (await verifyPassword(parsed.data.password, user.passwordHash));
    if (!ok || !user) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }
    if (!user.emailVerified) {
      res.status(403).json({
        error: 'Please verify your email — check your inbox for the verification link.',
        needsVerification: true,
      });
      return;
    }
    const memberships = await listMembershipsForUser(appPool, user.id);
    const active = memberships[0];
    if (!active) {
      res.status(403).json({ error: 'Your account is not part of any organization.' });
      return;
    }
    const session = startSession(res, user, { id: active.orgId, name: active.orgName, role: active.role });
    res.json({
      ...(session as object),
      orgs: memberships.map((m) => ({ id: m.orgId, name: m.orgName, role: m.role })),
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/auth/logout', (_req, res) => {
  res.clearCookie('token', { path: '/' });
  res.json({ ok: true });
});

authRouter.get('/auth/me', requireAuth, async (req, res, next) => {
  try {
    if (!config.auth.enabled) {
      res.json({ user: null, org: null, orgs: [], authDisabled: true });
      return;
    }
    const user = await getUserByEmail(appPool, req.auth!.email);
    if (!user || !user.active) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    const memberships = await listMembershipsForUser(appPool, user.id);
    const active = memberships.find((m) => m.orgId === req.auth!.orgId) ?? memberships[0];
    res.json({
      user: { id: user.id, email: user.email, name: user.name, role: active?.role ?? 'member', active: true },
      org: active ? { id: active.orgId, name: active.orgName, role: active.role } : null,
      orgs: memberships.map((m) => ({ id: m.orgId, name: m.orgName, role: m.role })),
    });
  } catch (err) {
    next(err);
  }
});

// -------------------------------------------------------------- members + invites

authRouter.get('/auth/members', requireAdmin, async (req, res, next) => {
  try {
    res.json({ members: await listMembers(appPool, await activeOrgId(req)) });
  } catch (err) {
    next(err);
  }
});

/** GET /api/auth/users — legacy shape used by the current admin UI. */
authRouter.get('/auth/users', requireAdmin, async (req, res, next) => {
  try {
    const members = await listMembers(appPool, await activeOrgId(req));
    res.json({
      users: members.map((m) => ({
        id: m.userId,
        email: m.email,
        name: m.name,
        role: m.role,
        active: true,
        attributes: m.attributes,
      })),
    });
  } catch (err) {
    next(err);
  }
});

/** PATCH /api/auth/users/:id/attributes — set a member's row-security attributes. */
authRouter.patch('/auth/users/:id/attributes', requireAdmin, async (req, res, next) => {
  try {
    const parsed = UpdateUserAttributesRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const attributes = await setUserAttributes(appPool, req.params.id ?? '', parsed.data.attributes);
    res.json({ attributes });
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /api/auth/members/:userId/role — change a member's role in the active org.
 * Admins manage admins/members; only an owner may promote to or demote an owner,
 * and the last remaining owner can never be demoted.
 */
authRouter.patch('/auth/members/:userId/role', requireAdmin, async (req, res, next) => {
  try {
    const parsed = UpdateMemberRoleRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const orgId = await activeOrgId(req);
    const targetId = req.params.userId ?? '';
    const actorRole = req.auth?.role;
    const newRole = parsed.data.role;

    if (targetId === req.auth?.sub) {
      res.status(400).json({ error: "You can't change your own role." });
      return;
    }
    const target = await getMembership(appPool, orgId, targetId);
    if (!target) {
      res.status(404).json({ error: 'That user is not a member of this organization.' });
      return;
    }
    // Touching an owner (either the current role or the target role) is owner-only.
    if ((target.role === 'owner' || newRole === 'owner') && actorRole !== 'owner') {
      res.status(403).json({ error: 'Only an owner can manage owners.' });
      return;
    }
    // Never leave the org without an owner.
    if (target.role === 'owner' && newRole !== 'owner' && (await countOwners(appPool, orgId)) <= 1) {
      res.status(400).json({ error: 'Cannot demote the last owner. Promote another owner first.' });
      return;
    }
    const updated = await updateMemberRole(appPool, orgId, targetId, newRole);
    res.json({ role: updated?.role ?? newRole });
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /api/auth/members/:userId — remove a member from the active org. Admins
 * remove admins/members; only an owner removes an owner; the last owner and the
 * caller themselves can't be removed here.
 */
authRouter.delete('/auth/members/:userId', requireAdmin, async (req, res, next) => {
  try {
    const orgId = await activeOrgId(req);
    const targetId = req.params.userId ?? '';
    const actorRole = req.auth?.role;

    if (targetId === req.auth?.sub) {
      res.status(400).json({ error: "You can't remove yourself." });
      return;
    }
    const target = await getMembership(appPool, orgId, targetId);
    if (!target) {
      res.status(404).json({ error: 'That user is not a member of this organization.' });
      return;
    }
    if (target.role === 'owner' && actorRole !== 'owner') {
      res.status(403).json({ error: 'Only an owner can remove an owner.' });
      return;
    }
    if (target.role === 'owner' && (await countOwners(appPool, orgId)) <= 1) {
      res.status(400).json({ error: 'Cannot remove the last owner. Promote another owner first.' });
      return;
    }
    await removeMember(appPool, orgId, targetId);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** GET /api/auth/sso/lookup?email= — does this email's domain have SSO? (public) */
authRouter.get('/auth/sso/lookup', async (req, res, next) => {
  try {
    const dom = domainOf(String(req.query.email ?? ''));
    const sso = dom ? await getOrgSsoByDomain(appPool, dom) : null;
    const available = Boolean(sso && sso.issuer && sso.clientId && sso.clientSecret);
    res.json(SsoLookupResponseSchema.parse({ available, enforced: available && Boolean(sso?.enforced) }));
  } catch (err) {
    next(err);
  }
});

/** GET /api/auth/sso/start?email= — begin the OIDC redirect to the org's IdP. */
authRouter.get('/auth/sso/start', async (req, res) => {
  const base = ssoBaseUrl(req);
  try {
    const dom = domainOf(String(req.query.email ?? ''));
    const sso = dom ? await getOrgSsoByDomain(appPool, dom) : null;
    if (!sso || !sso.issuer || !sso.clientId || !sso.clientSecret) {
      res.redirect(ssoError(base, 'not_configured'));
      return;
    }
    const meta = await discover(sso.issuer);
    const { verifier, challenge } = pkcePair();
    const state = randomToken();
    const nonce = randomToken();
    const redirectUri = `${base}/api/auth/sso/callback`;
    const tx: SsoTx = { orgId: sso.orgId, state, nonce, verifier, redirectUri };
    res.cookie(SSO_TX_COOKIE, signShortLived({ ...tx }), {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.auth.cookieSecure,
      maxAge: 10 * 60 * 1000,
      path: SSO_TX_PATH,
    });
    res.redirect(buildAuthUrl(meta, { clientId: sso.clientId, redirectUri, state, nonce, challenge }));
  } catch (err) {
    logger.error({ err }, 'sso start failed');
    res.redirect(ssoError(base, 'start_failed'));
  }
});

/** GET /api/auth/sso/callback — the IdP returns here with an authorization code. */
authRouter.get('/auth/sso/callback', async (req, res) => {
  const base = ssoBaseUrl(req);
  try {
    const code = String(req.query.code ?? '');
    const state = String(req.query.state ?? '');
    const txRaw = (req.cookies as Record<string, string> | undefined)?.[SSO_TX_COOKIE];
    const tx = txRaw ? verifyShortLived<SsoTx>(txRaw) : null;
    res.clearCookie(SSO_TX_COOKIE, { path: SSO_TX_PATH });
    if (!code || !tx || !state || state !== tx.state) {
      res.redirect(ssoError(base, 'invalid_state'));
      return;
    }
    const sso = await getOrgSso(appPool, tx.orgId);
    if (!sso || !sso.issuer || !sso.clientId || !sso.clientSecret) {
      res.redirect(ssoError(base, 'not_configured'));
      return;
    }
    const meta = await discover(sso.issuer);
    const { idToken } = await exchangeCode(meta, {
      clientId: sso.clientId,
      clientSecret: sso.clientSecret,
      code,
      redirectUri: tx.redirectUri,
      verifier: tx.verifier,
    });
    const claims = await verifyIdToken(idToken, {
      issuer: meta.issuer,
      clientId: sso.clientId,
      nonce: tx.nonce,
      jwksUri: meta.jwks_uri,
    });
    if (!claims.emailVerified) {
      res.redirect(ssoError(base, 'email_unverified'));
      return;
    }
    // The verified email must belong to this org's configured domain.
    if (sso.domain && domainOf(claims.email) !== sso.domain.toLowerCase()) {
      res.redirect(ssoError(base, 'domain_mismatch'));
      return;
    }

    // Find or just-in-time provision the user, and ensure org membership.
    const existing = await getUserByEmail(appPool, claims.email);
    const account = existing
      ? { id: existing.id, name: existing.name }
      : await createUser(appPool, {
          email: claims.email,
          passwordHash: await hashPassword(randomToken(48)),
          name: claims.name,
          role: sso.defaultRole,
        });

    const memberships = await listMembershipsForUser(appPool, account.id);
    let active = memberships.find((m) => m.orgId === sso.orgId);
    if (!active) {
      await addMember(appPool, { orgId: sso.orgId, userId: account.id, role: sso.defaultRole });
      const org = await getOrganization(appPool, sso.orgId);
      active = { orgId: sso.orgId, orgName: org?.name ?? '', role: sso.defaultRole };
    }
    startSession(res, { id: account.id, email: claims.email, name: account.name }, {
      id: active.orgId,
      name: active.orgName,
      role: active.role,
    });
    res.redirect(`${base}/`);
  } catch (err) {
    logger.error({ err }, 'sso callback failed');
    res.redirect(ssoError(base, 'callback_failed'));
  }
});

/** GET /api/auth/sso/config — the current org's SSO config (admin; no secret). */
authRouter.get('/auth/sso/config', requireAdmin, async (req, res, next) => {
  try {
    const sso = await getOrgSso(appPool, await activeOrgId(req));
    res.json(
      SsoConfigSchema.parse({
        enabled: sso?.enabled ?? false,
        enforced: sso?.enforced ?? false,
        domain: sso?.domain ?? null,
        issuer: sso?.issuer ?? null,
        clientId: sso?.clientId ?? null,
        defaultRole: sso?.defaultRole ?? 'member',
        hasSecret: Boolean(sso?.clientSecret),
      }),
    );
  } catch (err) {
    next(err);
  }
});

/** PUT /api/auth/sso/config — create/update the org's SSO config (admin). */
authRouter.put('/auth/sso/config', requireAdmin, async (req, res, next) => {
  try {
    const parsed = UpdateSsoConfigRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const d = parsed.data;
    const orgId = await activeOrgId(req);
    const current = await getOrgSso(appPool, orgId);

    const fields: Parameters<typeof upsertOrgSso>[2] = {};
    if (d.enabled !== undefined) fields.enabled = d.enabled;
    if (d.enforced !== undefined) fields.enforced = d.enforced;
    if (d.domain !== undefined) fields.domain = d.domain.trim().toLowerCase().replace(/^@/, '') || null;
    if (d.issuer !== undefined) fields.issuer = d.issuer.trim().replace(/\/+$/, '') || null;
    if (d.clientId !== undefined) fields.clientId = d.clientId.trim() || null;
    if (d.clientSecret !== undefined) fields.clientSecret = d.clientSecret === '' ? null : d.clientSecret;
    if (d.defaultRole !== undefined) fields.defaultRole = d.defaultRole;

    // Enabling requires the full set (from this update or already stored).
    if (fields.enabled === true) {
      const domain = fields.domain ?? current?.domain;
      const issuer = fields.issuer ?? current?.issuer;
      const clientId = fields.clientId ?? current?.clientId;
      const hasSecret = fields.clientSecret !== undefined ? Boolean(fields.clientSecret) : Boolean(current?.clientSecret);
      if (!domain || !issuer || !clientId || !hasSecret) {
        res.status(400).json({ error: 'To enable SSO, set the email domain, issuer URL, client ID, and client secret.' });
        return;
      }
    }

    const saved = await upsertOrgSso(appPool, orgId, fields);
    res.json(
      SsoConfigSchema.parse({
        enabled: saved.enabled,
        enforced: saved.enforced,
        domain: saved.domain,
        issuer: saved.issuer,
        clientId: saved.clientId,
        defaultRole: saved.defaultRole,
        hasSecret: Boolean(saved.clientSecret),
      }),
    );
  } catch (err) {
    next(err);
  }
});

authRouter.get('/auth/invitations', requireAdmin, async (req, res, next) => {
  try {
    const pending = await listPendingInvitations(appPool, await activeOrgId(req));
    res.json({ invitations: pending.map((i) => ({ email: i.email, role: i.role, expiresAt: i.expiresAt })) });
  } catch (err) {
    next(err);
  }
});

/** POST /api/auth/invitations — invite a member by email (the preferred flow). */
authRouter.post('/auth/invitations', requireAdmin, async (req, res, next) => {
  try {
    const parsed = InviteRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const orgId = await activeOrgId(req);
    const token = randomBytes(24).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const inv = await createInvitation(appPool, {
      orgId,
      email: parsed.data.email,
      role: parsed.data.role,
      token,
      invitedBy: req.auth?.sub ?? '0',
      expiresAt,
    });
    const org = await getOrganization(appPool, orgId);
    const url = inviteUrl(token);
    // Best-effort: a delivery failure must not fail the invite — the admin still
    // gets the copyable inviteUrl below to share manually.
    await email
      .sendInvitation(inv.email, {
        orgName: org?.name ?? 'your workspace',
        inviteUrl: url,
        inviterEmail: req.auth?.email ?? '',
      })
      .catch((err) => logger.warn({ err, to: inv.email }, 'invitation email delivery failed'));
    // inviteUrl is returned so the admin can copy it until an email provider is configured.
    res.status(201).json({ invitation: { email: inv.email, role: inv.role }, inviteUrl: url });
  } catch (err) {
    next(err);
  }
});

/** POST /api/auth/accept-invite — accept an invitation and set a password. */
authRouter.post('/auth/accept-invite', async (req, res, next) => {
  try {
    const parsed = AcceptInviteRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const inv = await getInvitationByToken(appPool, parsed.data.token);
    if (!inv || inv.status !== 'pending' || new Date(inv.expiresAt) < new Date()) {
      res.status(400).json({ error: 'This invitation is invalid or has expired.' });
      return;
    }
    let user = await getUserByEmail(appPool, inv.email);
    if (!user) {
      const created = await createUser(appPool, {
        email: inv.email,
        passwordHash: await hashPassword(parsed.data.password),
        name: parsed.data.name ?? null,
        role: inv.role,
      });
      // Accepting an invite proves control of the mailbox — treat as verified.
      user = { ...created, emailVerified: true, passwordHash: '' };
    }
    await addMember(appPool, { orgId: inv.orgId, userId: user.id, role: inv.role });
    await markInvitationAccepted(appPool, inv.id);
    const org = await getOrganization(appPool, inv.orgId);
    res.status(201).json(
      startSession(res, user, { id: inv.orgId, name: org?.name ?? 'Workspace', role: inv.role }),
    );
  } catch (err) {
    next(err);
  }
});

/** POST /api/auth/users — legacy direct member creation (invites preferred). */
authRouter.post('/auth/users', requireAdmin, async (req, res, next) => {
  try {
    const parsed = CreateUserRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const orgId = await activeOrgId(req);
    const existing = await getUserByEmail(appPool, parsed.data.email);
    const user =
      existing ??
      (await createUser(appPool, {
        email: parsed.data.email,
        passwordHash: await hashPassword(parsed.data.password),
        name: parsed.data.name ?? null,
        role: parsed.data.role,
      }));
    await addMember(appPool, { orgId, userId: user.id, role: parsed.data.role });
    res.status(201).json({ user: { id: user.id, email: user.email, name: user.name, role: parsed.data.role, active: true } });
  } catch (err) {
    next(err);
  }
});
