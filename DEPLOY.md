# Deploying Data Assistant

The same images run two ways — **self-hosted** (a company runs it on their own
server; their data never leaves it) and **managed cloud** (we run it on GCP).
GitHub Actions builds the images once and both paths consume them. Everything is
12-factor: all config comes from environment variables / Secret Manager — no
`.env` is ever baked into an image.

**Images** (published by `.github/workflows/publish.yml` on merge to `main` and
on `vX.Y.Z` tags):

- `ghcr.io/nihalsubandh05/dataassistant-backend`
- `ghcr.io/nihalsubandh05/dataassistant-frontend`

Tags: `latest` (main) · `vX.Y.Z` / `X.Y` (releases) · `sha-<short>` (every build).

The frontend's nginx proxies `/api` → the backend (`BACKEND_URL`), so the browser
sees one origin and the session cookie works. Set `COOKIE_SECURE=true` over HTTPS.

---

## 1. Self-hosting (their own server)

Everything runs as containers on one machine; no data leaves it. Needs only a
Linux box with Docker (2 vCPU / 4 GB is plenty — no source code required).

```bash
curl -O https://raw.githubusercontent.com/nihalsubandh05/dataassistant/main/docker-compose.selfhost.yml
curl -o .env https://raw.githubusercontent.com/nihalsubandh05/dataassistant/main/.env.example

# Edit .env:
#   OPENAI_API_KEY=...          (or leave a placeholder and set a BYO-LLM in the UI)
#   JWT_SECRET=$(openssl rand -base64 48)
#   APP_DB_PASSWORD=$(openssl rand -base64 24)
#   ADMIN_EMAIL / ADMIN_PASSWORD   (first login), or use the on-screen setup wizard

docker compose -f docker-compose.selfhost.yml up -d      # → http://<server>:8080
```

Migrations (incl. the `pgvector` extension) run automatically on backend start.
Data lives in the `appdb_data` volume; uploads in `uploads_data`.

**Production hardening**

- **HTTPS:** a reverse proxy (Caddy for auto-TLS, or a cloud LB) in front; expose
  only 443; set `COOKIE_SECURE=true` and `APP_PUBLIC_URL=https://…`.
- **Backups:** disk snapshots or scheduled `pg_dump` of the `appdb` volume.
- **Bring your own managed DB/Redis:** point `APP_DATABASE_URL` / `REDIS_URL` at
  your own Postgres (with `pgvector`) / Redis and delete the `appdb` / `cache`
  services from the compose.
- **Bring your own model / IdP:** configure a private LLM and SSO from **Settings**
  — nothing leaves the network.

---

## 2. Managed cloud (GCP — Cloud Run)

Serverless app tier + managed data services. One-time setup below; deploys are
then automated by GitHub Actions.

```
Browser ─HTTPS→ Cloud Run: frontend ─/api→ Cloud Run: backend (internal)
                                              ├─ Cloud SQL (Postgres + pgvector)
                                              └─ Memorystore (Redis)
Secret Manager → secrets  ·  Artifact Registry ← cloud images  ·  GitHub Actions → deploy (keyless WIF)
```

> Self-host images live in **GHCR** (public, so anyone can pull). The **cloud**
> deploy builds + pushes to **Artifact Registry** (Cloud Run pulls from there) —
> the CD workflow handles that once you wire it up (below).

### One-time GCP setup

```bash
export PROJECT=your-project REGION=us-central1
gcloud config set project $PROJECT
gcloud services enable run.googleapis.com sqladmin.googleapis.com \
  redis.googleapis.com secretmanager.googleapis.com \
  artifactregistry.googleapis.com vpcaccess.googleapis.com iamcredentials.googleapis.com

gcloud artifacts repositories create app --repository-format=docker --location=$REGION

# Cloud SQL + DB + user  (then, once, as an admin in the DB: CREATE EXTENSION IF NOT EXISTS vector;)
gcloud sql instances create appdb --database-version=POSTGRES_16 --tier=db-g1-small --region=$REGION
gcloud sql databases create ragapp --instance=appdb
gcloud sql users create raguser --instance=appdb --password='CHANGE_ME'

# Memorystore (Redis) + a Serverless VPC connector so Cloud Run can reach both
gcloud redis instances create cache --size=1 --region=$REGION --tier=basic
gcloud compute networks vpc-access connectors create da --region=$REGION --range=10.8.0.0/28

# Secrets
printf 'sk-...'         | gcloud secrets create OPENAI_API_KEY --data-file=-
openssl rand -base64 48 | gcloud secrets create JWT_SECRET --data-file=-
```

### Keyless GitHub → GCP (Workload Identity Federation)

Create a deployer service account bound to this repo so Actions deploys with **no
JSON key** (see GCP's WIF guide for the exact `--attribute-condition` + binding):

```bash
gcloud iam service-accounts create gh-deployer
# grant: roles/run.admin, roles/iam.serviceAccountUser, roles/artifactregistry.writer,
#        (runtime SA) roles/cloudsql.client, roles/secretmanager.secretAccessor
gcloud iam workload-identity-pools create github --location=global
gcloud iam workload-identity-pools providers create-oidc github-provider \
  --location=global --workload-identity-pool=github \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping=google.subject=assertion.sub,attribute.repository=assertion.repository \
  --attribute-condition="assertion.repository=='nihalsubandh05/dataassistant'"
```

Then set repo secrets/vars: `GCP_PROJECT`, `GCP_REGION`, `WIF_PROVIDER`, `DEPLOY_SA`.
The CD workflow (`.github/workflows/deploy-gcp.yml`, added once you confirm you
want the cloud path) will: build & push to Artifact Registry → run `npm run
migrate` as a one-off Cloud Run **job** → `gcloud run deploy` backend then
frontend (with `BACKEND_URL`) → check `/api/health`.

### Cloud runtime settings

- `COOKIE_SECURE=true`, `APP_PUBLIC_URL=https://<frontend-url>`
- backend: internal ingress, `--min-instances=1` (warm for SSE + DB pool),
  `--add-cloudsql-instances`, `--vpc-connector da`
- frontend: public, `BACKEND_URL=https://<backend-url>`

---

## Choosing a tag

- **Self-hosters:** pin a release (`IMAGE_TAG=v0.1.0`) and upgrade deliberately.
- **Cloud:** deploy the exact `sha-<short>` the pipeline just built.
