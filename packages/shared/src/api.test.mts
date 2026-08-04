// Input-normalization guard: request schemas trim whitespace at the boundary,
// but secrets (passwords, keys, client secrets) are preserved verbatim. Runs with
// plain tsx, no deps.
import {
  CreateSourceRequestSchema,
  LoginRequestSchema,
  UpdateSsoConfigRequestSchema,
  UpdateUserAttributesRequestSchema,
} from './api.js';

let pass = 0;
let fail = 0;
const eq = (got: unknown, want: unknown, label: string) => {
  if (JSON.stringify(got) === JSON.stringify(want)) {
    pass++;
    console.log(`  ✓ ${label}`);
  } else {
    fail++;
    console.log(`  ✗ ${label} — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
};

// Emails/identifiers are trimmed…
const login = LoginRequestSchema.parse({ email: '  user@ex.com  ', password: '  pw with spaces  ' });
eq(login.email, 'user@ex.com', 'email is trimmed');
// …but passwords are NOT (a space may be significant).
eq(login.password, '  pw with spaces  ', 'password is preserved verbatim');

// Connection config: host trimmed (the bug that started this), password preserved.
const src = CreateSourceRequestSchema.parse({
  connectorId: 'postgres',
  name: '  Prod DB  ',
  config: { host: ' 10.160.0.3 ', port: '5432', password: ' ro_pass ' },
});
eq(src.name, 'Prod DB', 'source name is trimmed');
eq(src.config.host, '10.160.0.3', 'config host is trimmed (the original bug)');
eq(src.config.password, ' ro_pass ', 'config password is preserved verbatim');

// SSO: domain/clientId trimmed, clientSecret preserved.
const sso = UpdateSsoConfigRequestSchema.parse({ domain: '  acme.com  ', clientSecret: '  sh h  ' });
eq(sso.domain, 'acme.com', 'sso domain is trimmed');
eq(sso.clientSecret, '  sh h  ', 'sso clientSecret is preserved verbatim');

// Row-security attributes: keys and values trimmed.
const attrs = UpdateUserAttributesRequestSchema.parse({ attributes: { '  region  ': '  East  ' } });
eq(attrs.attributes, { region: 'East' }, 'attribute key + value trimmed');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
