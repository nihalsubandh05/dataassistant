// Guards the HTTP hardening in server.ts so it can't silently regress. Static
// (reads the source) — runs with plain tsx, no server/DB. Mirrors the approach of
// routes/tenancy-guards.test.mts.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const server = readFileSync(resolve(here, 'server.ts'), 'utf8');

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string) => {
  if (ok) {
    pass++;
    console.log(`  ✓ ${label}`);
  } else {
    fail++;
    console.log(`  ✗ ${label}`);
  }
};

check(/app\.set\(\s*["']trust proxy["']/.test(server), 'trust proxy is set (correct client IP behind the proxy)');
check(/app\.disable\(\s*["']x-powered-by["']/.test(server), 'x-powered-by is disabled');
check(/\bhelmet\(/.test(server), 'helmet security headers are applied');
check(!/origin:\s*true/.test(server), 'CORS is not the wildcard origin:true');
check(/allowedOrigins/.test(server), 'CORS uses an origin allowlist');

// The sensitive auth endpoints must be throttled.
for (const path of ['/api/auth/login', '/api/auth/signup', '/api/auth/resend-verification']) {
  const re = new RegExp(`app\\.use\\(\\s*["']${path}["']\\s*,\\s*authRateLimiter`);
  check(re.test(server), `${path} is rate limited`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
