# Deploying to GCP

Two containers on **Cloud Run** (backend + frontend), with managed data services.
Everything is 12-factor: all config comes from environment variables / Secret
Manager — no `.env` is baked into the images.

## Topology

| Component        | Local (compose)      | GCP (managed)                          |
| ---------------- | -------------------- | -------------------------------------- |
| Backend API      | `backend` container  | **Cloud Run** service (`ttsr-backend`) |
| Frontend (nginx) | `frontend` container | **Cloud Run** service (`ttsr-frontend`)|
| App DB + target  | Postgres/pgvector    | **Cloud SQL** for PostgreSQL (pgvector)|
| Catalog          | MongoDB              | **MongoDB Atlas** (no managed Mongo on GCP) |
| Cache            | Redis                | **Memorystore** for Redis              |
| Secrets          | `.env`               | **Secret Manager**                     |
| Tracing          | Langfuse Cloud       | Langfuse Cloud (or self-host)          |

The frontend's nginx proxies `/api` → the backend URL (`BACKEND_URL`), so the
browser sees one origin and the session cookie works. Set `COOKIE_SECURE=true`
in production (HTTPS).

## 0. Prerequisites

```bash
gcloud config set project YOUR_PROJECT
gcloud services enable run.googleapis.com artifactregistry.googleapis.com \
  sqladmin.googleapis.com redis.googleapis.com secretmanager.googleapis.com \
  cloudbuild.googleapis.com
gcloud artifacts repositories create ttsr --repository-format=docker --location=REGION
```

## 1. Data services

- **Cloud SQL (PostgreSQL 16)** — create an instance; enable the `vector`
  extension (`CREATE EXTENSION vector;`) in the app database. Create the two
  databases (`ragapp`, `ecommerce`) and a **read-only** role for the target DB.
  Load `infra/seed/target/*.sql` into `ecommerce`.
- **Memorystore (Redis)** — create a Basic instance; note its host:port.
- **MongoDB Atlas** — create a cluster, a read-only DB user, and load the catalog
  (`mongosh "<uri>" infra/seed/mongo/01_seed.js` against database `catalog`).
- Connect Cloud Run to Cloud SQL via the built-in connector and to Memorystore
  via a **Serverless VPC connector**.

## 2. Secrets

```bash
printf 'sk-...'        | gcloud secrets create OPENAI_API_KEY --data-file=-
printf 'a-long-random' | gcloud secrets create JWT_SECRET --data-file=-
printf 'StrongPass!'   | gcloud secrets create ADMIN_PASSWORD --data-file=-
# plus DB URLs, MONGO_DATABASE_URL, LANGFUSE_* as secrets
```

## 3. Build & push images

```bash
REGION=us-central1; PROJ=$(gcloud config get-value project)
REPO=$REGION-docker.pkg.dev/$PROJ/ttsr

gcloud builds submit --tag $REPO/backend  -f apps/backend/Dockerfile  .
gcloud builds submit --tag $REPO/frontend -f apps/frontend/Dockerfile .
```

## 4. Deploy the backend

```bash
gcloud run deploy ttsr-backend \
  --image $REPO/backend --region $REGION --allow-unauthenticated \
  --add-cloudsql-instances PROJ:REGION:INSTANCE \
  --vpc-connector YOUR_CONNECTOR \
  --set-env-vars LLM_PROVIDER=langchain,COOKIE_SECURE=true,LANGFUSE_ENABLED=true,ADMIN_EMAIL=admin@yourco.com \
  --set-env-vars REDIS_URL=redis://MEMORYSTORE_HOST:6379 \
  --set-secrets OPENAI_API_KEY=OPENAI_API_KEY:latest,JWT_SECRET=JWT_SECRET:latest,ADMIN_PASSWORD=ADMIN_PASSWORD:latest \
  --set-secrets APP_DATABASE_URL=APP_DATABASE_URL:latest,TARGET_DATABASE_URL=TARGET_DATABASE_URL:latest,MONGO_DATABASE_URL=MONGO_DATABASE_URL:latest
```

Run migrate + index once (as a Cloud Run **job**, or locally against the
instances):

```bash
# e.g. as a one-off job that runs the migrate then index scripts
gcloud run jobs create ttsr-setup --image $REPO/backend --region $REGION \
  --command sh --args -c,"npm run migrate -w apps/backend && npm run index -w apps/backend" \
  ...same --set-env-vars/--set-secrets/--add-cloudsql-instances as above...
gcloud run jobs execute ttsr-setup --region $REGION
```

## 5. Deploy the frontend

```bash
gcloud run deploy ttsr-frontend \
  --image $REPO/frontend --region $REGION --allow-unauthenticated \
  --set-env-vars BACKEND_URL=$(gcloud run services describe ttsr-backend --region $REGION --format='value(status.url)')
```

Open the frontend URL and log in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`, then
provision users from **Manage users**.

## Notes

- **Scaling / cost**: the backend is stateless (session is a JWT cookie; cache,
  rate-limit, and conversation memory live in Redis), so it scales horizontally
  on Cloud Run out of the box.
- **Re-indexing**: run the `ttsr-setup` job again after a schema change.
- **Least privilege**: the target DB connection uses a read-only role; the SQL /
  Mongo validators are the application-level boundary on top of that.
