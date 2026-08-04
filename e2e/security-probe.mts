/**
 * Live security & abuse probe for the Data Assistant API. Read-only and BOUNDED:
 * it verifies that defenses exist, it does not flood or cause damage. Safe to run
 * against the live deployment (their own system, authorized testing).
 *
 *   BASE_URL=https://frontend-xxxx.a.run.app npx tsx e2e/security-probe.mts
 *
 * What it checks:
 *  - health endpoint reachable
 *  - every data route rejects unauthenticated access (401)
 *  - HTTP security headers present (HSTS, nosniff, frame options, CSP, referrer)
 *  - CORS doesn't reflect an arbitrary origin with credentials
 *  - /api/ask rate limiter engages (bounded burst -> expect 429)
 *  - login is throttled (bounded burst of bad logins -> expect eventual 429)
 *  - request body size cap enforced (oversized JSON -> 413)
 *
 * signup / resend-verification are NOT flooded (they create data / send email);
 * their rate-limit posture is inferred from the login result + code.
 */

const BASE = (process.env.BASE_URL ?? 'https://frontend-hfkugjasma-el.a.run.app').replace(/\/+$/, '');

type Sev = 'HIGH' | 'MED' | 'LOW' | 'INFO' | 'PASS';
interface Finding {
  sev: Sev;
  title: string;
  detail: string;
}
const findings: Finding[] = [];
const add = (sev: Sev, title: string, detail: string) => findings.push({ sev, title, detail });

const TIMEOUT = 15000;
async function req(
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; headers: Headers; body: string }> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const res = await fetch(`${BASE}${path}`, { ...init, signal: ctrl.signal, redirect: 'manual' });
    const body = await res.text().catch(() => '');
    return { status: res.status, headers: res.headers, body };
  } finally {
    clearTimeout(t);
  }
}

// ---------------------------------------------------------------------------

async function checkHealth() {
  try {
    const { status, body } = await req('/api/health');
    if (status === 200) add('PASS', 'Health endpoint reachable', `GET /api/health -> 200 ${body.slice(0, 120)}`);
    else add('MED', 'Health endpoint unexpected status', `GET /api/health -> ${status}`);
  } catch (e) {
    add('HIGH', 'Health endpoint unreachable', `${(e as Error).message} — is BASE_URL correct / app up?`);
  }
}

async function checkAuthBoundaries() {
  // Each of these must reject an unauthenticated caller with 401.
  const guarded: Array<[string, RequestInit]> = [
    ['/api/sources', {}],
    ['/api/conversations', {}],
    ['/api/audit', {}],
    ['/api/evals', {}],
    ['/api/dashboards', {}],
    ['/api/llm/config', {}],
    ['/api/auth/members', {}],
    ['/api/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }],
  ];
  let leaked = 0;
  for (const [path, init] of guarded) {
    const { status } = await req(path, init);
    if (status === 401 || status === 429) continue; // 429 = limiter fired first, still not served
    leaked++;
    add('HIGH', 'Unauthenticated access not rejected', `${init.method ?? 'GET'} ${path} -> ${status} (expected 401)`);
  }
  if (leaked === 0) add('PASS', 'All data routes reject anonymous access', `${guarded.length} routes returned 401`);
}

async function checkSecurityHeaders() {
  const { headers } = await req('/api/health');
  const want: Array<[string, Sev, string]> = [
    ['strict-transport-security', 'MED', 'HSTS missing — no forced-HTTPS for browsers'],
    ['x-content-type-options', 'MED', 'X-Content-Type-Options: nosniff missing'],
    ['x-frame-options', 'MED', 'X-Frame-Options / frame-ancestors missing — clickjacking'],
    ['content-security-policy', 'LOW', 'No CSP on API responses'],
    ['referrer-policy', 'LOW', 'Referrer-Policy missing'],
  ];
  const missing = want.filter(([h]) => !headers.get(h));
  if (missing.length === 0) add('PASS', 'Security headers present', 'HSTS, nosniff, frame, CSP, referrer all set');
  else
    add(
      missing.some(([, s]) => s === 'MED') ? 'MED' : 'LOW',
      'Missing HTTP security headers',
      missing.map(([h, , why]) => `${h}: ${why}`).join(' | '),
    );
  // Server banner leakage
  const server = headers.get('server');
  const powered = headers.get('x-powered-by');
  if (powered) add('LOW', 'X-Powered-By exposed', `x-powered-by: ${powered} (fingerprints Express)`);
  if (server && /\d/.test(server)) add('INFO', 'Server banner exposes version', `server: ${server}`);
}

async function checkCors() {
  const evil = 'https://evil.example';
  const { headers } = await req('/api/health', { headers: { Origin: evil } });
  const allowOrigin = headers.get('access-control-allow-origin');
  const allowCreds = headers.get('access-control-allow-credentials');
  if (allowOrigin === evil && allowCreds === 'true')
    add(
      'MED',
      'CORS reflects arbitrary origin with credentials',
      `Origin ${evil} echoed back with Allow-Credentials: true — any site can make credentialed API calls. SameSite=lax cookies mitigate most CSRF, but lock CORS to the known frontend origin.`,
    );
  else add('PASS', 'CORS does not reflect arbitrary credentialed origin', `allow-origin=${allowOrigin ?? 'none'}`);
}

async function checkAskRateLimit() {
  // /api/ask is auth-gated: unauth requests 401 cheaply (no LLM cost), but the
  // limiter runs BEFORE auth, so a burst should still trip 429. Bounded at 40.
  const N = 40;
  const codes: number[] = [];
  for (let i = 0; i < N; i++) {
    const { status } = await req('/api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    codes.push(status);
  }
  const first429 = codes.indexOf(429);
  if (first429 >= 0)
    add('PASS', '/api/ask rate limiter engages', `429 first seen at request #${first429 + 1} of ${N}`);
  else
    add(
      'HIGH',
      '/api/ask NOT rate limited in practice',
      `${N} rapid requests, zero 429s (statuses: ${summarize(codes)}). Likely the proxy-IP keying bug (no 'trust proxy') or the limiter isn't reached.`,
    );
}

async function checkLoginThrottle() {
  // Bad-credential logins have no side effects. A burst should eventually 429 if
  // login is throttled. Bounded at 25.
  const N = 25;
  const codes: number[] = [];
  for (let i = 0; i < N; i++) {
    const { status } = await req('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `probe${i}@example.com`, password: 'wrong-password' }),
    });
    codes.push(status);
  }
  if (codes.includes(429)) add('PASS', 'Login is rate limited', `429 seen within ${N} attempts`);
  else
    add(
      'HIGH',
      'Login has NO rate limit (brute-force open)',
      `${N} rapid bad logins, zero 429s (statuses: ${summarize(codes)}). Password guessing is unthrottled. signup + resend-verification share this gap — resend can be abused to email-bomb via Resend (cost).`,
    );
}

async function checkBodyLimit() {
  const big = 'x'.repeat(300 * 1024); // 300KB > 256KB cap
  const { status } = await req('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'a@b.com', password: big }),
  });
  if (status === 413) add('PASS', 'Request body size cap enforced', '300KB payload -> 413');
  else add('LOW', 'Body size cap not observed', `300KB payload -> ${status} (expected 413 from 256kb limit)`);
}

function summarize(codes: number[]): string {
  const counts = new Map<number, number>();
  for (const c of codes) counts.set(c, (counts.get(c) ?? 0) + 1);
  return [...counts.entries()].map(([c, n]) => `${c}×${n}`).join(' ');
}

// ---------------------------------------------------------------------------

async function main() {
  console.log(`\nData Assistant — security probe\nTarget: ${BASE}\n${'─'.repeat(60)}`);
  await checkHealth();
  await checkAuthBoundaries();
  await checkSecurityHeaders();
  await checkCors();
  await checkAskRateLimit();
  await checkLoginThrottle();
  await checkBodyLimit();

  const order: Sev[] = ['HIGH', 'MED', 'LOW', 'INFO', 'PASS'];
  const icon: Record<Sev, string> = { HIGH: '🔴', MED: '🟠', LOW: '🟡', INFO: 'ℹ️ ', PASS: '✅' };
  findings.sort((a, b) => order.indexOf(a.sev) - order.indexOf(b.sev));
  console.log(`\nFindings\n${'─'.repeat(60)}`);
  for (const f of findings) console.log(`${icon[f.sev]} [${f.sev}] ${f.title}\n     ${f.detail}\n`);

  const high = findings.filter((f) => f.sev === 'HIGH').length;
  const med = findings.filter((f) => f.sev === 'MED').length;
  console.log(`${'─'.repeat(60)}\nSummary: ${high} high, ${med} medium, ${findings.filter((f) => f.sev === 'LOW').length} low, ${findings.filter((f) => f.sev === 'PASS').length} passed.`);
  process.exit(0);
}

void main();
