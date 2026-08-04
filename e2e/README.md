# e2e — end-to-end tests & security probe

Runs against a **deployed** instance (live or staging). Nothing is spun up
locally — you point it at a URL.

```bash
cd e2e
npm install
npx playwright install chromium      # one-time browser download

export BASE_URL=https://frontend-hfkugjasma-el.a.run.app

npm run probe        # live security/abuse probe (fetch-only, no browser needed)
npm test             # Playwright browser flows
npm run report       # open the last Playwright HTML report
```

## What's here

| File | What it does |
|---|---|
| `security-probe.mts` | Read-only, **bounded** security probe: auth boundaries (401s), HTTP security headers, CORS, and rate-limit posture (`/api/ask`, login). Safe to run against prod. |
| `tests/smoke.spec.ts` | App loads, health is up, no horizontal overflow. |
| `tests/onboarding.spec.ts` | Sign-in / setup card, bad-credential handling, SSO button. |
| `tests/authenticated.spec.ts` | Signed-in flows (skip without creds): login, Members, ask-with-no-source, and a data round-trip scaffold. |

### Environment variables

| Var | Used by | Notes |
|---|---|---|
| `BASE_URL` | all | The deployed URL. |
| `TEST_EMAIL`, `TEST_PASSWORD` | authenticated flows | An existing member on that instance. Tests skip without them. |
| `TEST_PG_URL` | data round-trip | A read-only Postgres source to add + query (see below). |

> **Cost note:** the ask/data flows call OpenAI (real money) and the probe sends a
> bounded burst to `/api/ask`. Both are capped small on purpose. Don't loop them.

---

## Hosting the sample test databases

The app connects to data sources over the public internet, and Cloud Run has
public egress by default — so a free managed Postgres + Mongo work perfectly and
need **no** VPC wiring. The sample datasets live in this repo at
`testdata/sample-db/` (a synthetic e-commerce Postgres DB and a Mongo catalog).

### Postgres → Neon (free, recommended)

1. Create a free project at **neon.tech** → copy the connection string
   (`postgres://…@ep-xxx.region.aws.neon.tech/…?sslmode=require`).
2. Create the DB and load the sample schema + data + read-only role:
   ```bash
   export NEON_ADMIN='postgres://<user>:<pass>@ep-xxx.../neondb?sslmode=require'
   psql "$NEON_ADMIN" -c 'CREATE DATABASE ecommerce;'
   export NEON_ECOM="${NEON_ADMIN/neondb/ecommerce}"
   psql "$NEON_ECOM" -f ../testdata/sample-db/target/01_schema.sql \
                     -f ../testdata/sample-db/target/02_data.sql \
                     -f ../testdata/sample-db/target/03_readonly_role.sql
   ```
   Step 3 creates `ro_user` / `ro_pass` — a **read-only** role, so the app (and
   any test) can only SELECT. That's the connection you give the app.
3. In the app: **Settings → Data sources → add Postgres** with
   `postgres://ro_user:ro_pass@ep-xxx.region.aws.neon.tech/ecommerce?sslmode=require`.
   Index it, then ask questions.

*(Supabase or a Cloud SQL database work the same way; Neon is the least setup.)*

### Mongo → MongoDB Atlas (free M0)

1. Create a free **M0** cluster at **mongodb.com/atlas**.
2. **Network Access → Add IP → `0.0.0.0/0`** (fine for a throwaway DB of sample
   data; lock it down later with Cloud NAT + a static egress IP if you want).
3. **Database Access →** add a user (e.g. `root` / a strong password).
4. Load the sample catalog:
   ```bash
   mongosh "mongodb+srv://root:<pass>@<cluster>.mongodb.net/catalog" \
     --file ../testdata/sample-db/mongo/01_seed.js
   ```
5. In the app: **add a MongoDB source** with
   `mongodb+srv://root:<pass>@<cluster>.mongodb.net/catalog`.

### Wire it into the tests

```bash
export TEST_EMAIL=you@yourorg.com
export TEST_PASSWORD='…'
export TEST_PG_URL='postgres://ro_user:ro_pass@ep-xxx.../ecommerce?sslmode=require'
npm test
```

> Security reminder: these hosts hold only **synthetic** sample data. Never point
> the test suite at a database with real customer data.
