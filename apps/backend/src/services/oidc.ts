import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

/**
 * A minimal, transparent OIDC authorization-code + PKCE client. We speak the
 * protocol directly (discovery → redirect → code exchange → ID-token verify) so
 * the auth path stays auditable and self-hostable, using `jose` only for the
 * security-critical JWT/JWKS verification.
 */

export interface OidcMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

const discoveryCache = new Map<string, { meta: OidcMetadata; expires: number }>();
const jwksCache = new Map<string, JWTVerifyGetKey>();

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A URL-safe random token (for state / nonce / PKCE verifier). */
export function randomToken(bytes = 32): string {
  return base64url(randomBytes(bytes));
}

/** PKCE S256 pair: keep `verifier` server-side, send `challenge` to the IdP. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomToken(32);
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

/** Fetch (and cache) an IdP's OIDC discovery document. */
export async function discover(issuer: string): Promise<OidcMetadata> {
  const key = issuer.replace(/\/+$/, '');
  const cached = discoveryCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.meta;
  const res = await fetch(`${key}/.well-known/openid-configuration`);
  if (!res.ok) throw new Error(`OIDC discovery failed for ${issuer} (HTTP ${res.status})`);
  const meta = (await res.json()) as OidcMetadata;
  if (!meta.authorization_endpoint || !meta.token_endpoint || !meta.jwks_uri) {
    throw new Error('OIDC discovery document is missing required endpoints.');
  }
  discoveryCache.set(key, { meta, expires: Date.now() + 60 * 60 * 1000 });
  return meta;
}

/** The IdP login URL to redirect the user to. */
export function buildAuthUrl(
  meta: OidcMetadata,
  opts: { clientId: string; redirectUri: string; state: string; nonce: string; challenge: string },
): string {
  const p = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state: opts.state,
    nonce: opts.nonce,
    code_challenge: opts.challenge,
    code_challenge_method: 'S256',
  });
  return `${meta.authorization_endpoint}?${p.toString()}`;
}

/** Exchange the authorization code for tokens (server-to-server). */
export async function exchangeCode(
  meta: OidcMetadata,
  opts: { clientId: string; clientSecret: string; code: string; redirectUri: string; verifier: string },
): Promise<{ idToken: string }> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: opts.code,
    redirect_uri: opts.redirectUri,
    client_id: opts.clientId,
    client_secret: opts.clientSecret,
    code_verifier: opts.verifier,
  });
  const res = await fetch(meta.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Token exchange failed (HTTP ${res.status}): ${detail.slice(0, 200)}`);
  }
  const tok = (await res.json()) as { id_token?: string };
  if (!tok.id_token) throw new Error('The identity provider did not return an id_token.');
  return { idToken: tok.id_token };
}

export interface OidcClaims {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
}

/** Verify the ID token's signature (via the IdP's JWKS), issuer, audience, and nonce. */
export async function verifyIdToken(
  idToken: string,
  opts: { issuer: string; clientId: string; nonce: string; jwksUri: string },
): Promise<OidcClaims> {
  let jwks = jwksCache.get(opts.jwksUri);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(opts.jwksUri));
    jwksCache.set(opts.jwksUri, jwks);
  }
  const { payload } = await jwtVerify(idToken, jwks, {
    issuer: opts.issuer.replace(/\/+$/, ''),
    audience: opts.clientId,
  });
  if (opts.nonce && payload.nonce !== opts.nonce) throw new Error('OIDC nonce mismatch — possible replay.');
  const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : '';
  if (!email) throw new Error('The identity provider did not return an email address.');
  return {
    sub: String(payload.sub ?? ''),
    email,
    emailVerified: payload.email_verified !== false,
    name: typeof payload.name === 'string' ? payload.name : null,
  };
}
