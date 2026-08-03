# GCP setup — step by step (one time)

This is the one-time setup so GitHub Actions can deploy to Cloud Run. Do it once.
After this, every merge to `main` deploys automatically.

You can run the `gcloud` commands from **Cloud Shell** (easiest — click the
`>_` icon top-right of the GCP Console; gcloud is preinstalled and already logged
in) or from your laptop after `gcloud auth login`. Each step also lists where it
lives in the Console if you prefer clicking.

Set these once at the top of your shell (change the values):

```bash
export PROJECT=your-project-id
export REGION=us-central1
gcloud config set project $PROJECT
export PROJECT_NUMBER=$(gcloud projects describe $PROJECT --format='value(projectNumber)')
```

---

## 1. Enable the APIs

**Console:** Navigation menu (☰) → **APIs & Services → Enabled APIs & services →
+ Enable APIs and services**, and enable each below. Or one command:

```bash
gcloud services enable \
  run.googleapis.com sqladmin.googleapis.com redis.googleapis.com \
  secretmanager.googleapis.com artifactregistry.googleapis.com \
  vpcaccess.googleapis.com iamcredentials.googleapis.com sts.googleapis.com
```

## 2. Artifact Registry (holds the Docker images)

**Console:** ☰ → **Artifact Registry → Repositories → + Create repository**.
Name `app`, Format **Docker**, Region = your `$REGION`. Create.

```bash
gcloud artifacts repositories create app \
  --repository-format=docker --location=$REGION
```

## 3. Cloud SQL — Postgres + pgvector

**Console:** ☰ → **SQL → Create instance → PostgreSQL**. Choose PostgreSQL 16,
an instance ID `appdb`, set a password for the `postgres` user, pick your region,
and a small tier (e.g. Enterprise, shared-core `db-g1-small`) to start. Create
(takes a few minutes).

```bash
gcloud sql instances create appdb \
  --database-version=POSTGRES_16 --tier=db-g1-small --region=$REGION
gcloud sql databases create ragapp --instance=appdb
gcloud sql users create raguser --instance=appdb --password='CHOOSE_A_STRONG_PW'
```

**Enable pgvector (once):** Console → SQL → `appdb` → **Cloud SQL Studio**, log in
to database `ragapp` as user `postgres`, and run:

```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

Note the instance **connection name** (Console → SQL → appdb → Overview, looks
like `your-project:us-central1:appdb`) — you'll need it below.

```bash
export CLOUDSQL=$(gcloud sql instances describe appdb --format='value(connectionName)')
```

## 4. Memorystore — Redis

**Console:** ☰ → **Memorystore → Redis → Create instance**. ID `cache`, Basic
tier, 1 GB, your region. Create, then note its **IP address**.

```bash
gcloud redis instances create cache --size=1 --region=$REGION --tier=basic
export REDIS_IP=$(gcloud redis instances describe cache --region=$REGION --format='value(host)')
```

## 5. Serverless VPC connector (lets Cloud Run reach Cloud SQL private IP / Redis)

**Console:** ☰ → **VPC network → Serverless VPC access → Create connector**.
Name `da`, your region, network `default`, IP range `10.8.0.0/28`. Create.

```bash
gcloud compute networks vpc-access connectors create da \
  --region=$REGION --range=10.8.0.0/28
```

## 6. Secret Manager (app secrets — never in the repo)

**Console:** ☰ → **Security → Secret Manager → + Create secret** for each. Or:

```bash
# your OpenAI key (or a placeholder if every org will BYO-LLM)
printf 'sk-REPLACE_ME' | gcloud secrets create OPENAI_API_KEY --data-file=-

# a long random session-signing secret
openssl rand -base64 48 | gcloud secrets create JWT_SECRET --data-file=-

# the DB connection string (Cloud SQL socket form — note the leading @/ and ?host=)
printf 'postgres://raguser:CHOOSE_A_STRONG_PW@/ragapp?host=/cloudsql/%s' "$CLOUDSQL" \
  | gcloud secrets create APP_DATABASE_URL --data-file=-
```

## 7. Service accounts (identity the deploy runs as)

Create a **deployer** service account and grant it what it needs:

```bash
gcloud iam service-accounts create gh-deployer --display-name="GitHub deployer"
export DEPLOY_SA=gh-deployer@$PROJECT.iam.gserviceaccount.com

for ROLE in roles/run.admin roles/artifactregistry.writer \
            roles/iam.serviceAccountUser roles/cloudsql.client \
            roles/secretmanager.secretAccessor; do
  gcloud projects add-iam-policy-binding $PROJECT \
    --member="serviceAccount:$DEPLOY_SA" --role="$ROLE" --condition=None
done
```

(The Cloud Run services run as the project's default compute service account,
which also needs `roles/cloudsql.client` and `roles/secretmanager.secretAccessor`
— grant those to `$PROJECT_NUMBER-compute@developer.gserviceaccount.com` the same way.)

## 8. Workload Identity Federation (keyless GitHub → GCP)

This lets GitHub Actions impersonate `gh-deployer` with **no JSON key** — GitHub
proves its identity with a short-lived token instead.

```bash
# a pool + an OIDC provider that trusts GitHub, restricted to YOUR repo
gcloud iam workload-identity-pools create github --location=global --display-name="GitHub"

gcloud iam workload-identity-pools providers create-oidc github-provider \
  --location=global --workload-identity-pool=github \
  --display-name="GitHub provider" \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
  --attribute-condition="assertion.repository=='nihalsubandh05/dataassistant'"

# allow that repo to impersonate the deployer SA
gcloud iam service-accounts add-iam-policy-binding $DEPLOY_SA \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/attribute.repository/nihalsubandh05/dataassistant"

# the full provider resource id — you'll paste this into GitHub
echo "WIF_PROVIDER = projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/providers/github-provider"
echo "DEPLOY_SA    = $DEPLOY_SA"
echo "CLOUDSQL     = $CLOUDSQL"
echo "REDIS_URL    = redis://$REDIS_IP:6379"
```

## 9. Tell GitHub about it

In the repo on GitHub: **Settings → Secrets and variables → Actions**.

**Variables** tab → New variable, add:

| Name | Value |
|---|---|
| `GCP_PROJECT` | your project id |
| `GCP_REGION` | `us-central1` (your region) |
| `AR_REPO` | `app` |
| `CLOUDSQL_INSTANCE` | the `CLOUDSQL` value (`proj:region:appdb`) |
| `VPC_CONNECTOR` | `da` |
| `REDIS_URL` | `redis://<REDIS_IP>:6379` |

**Secrets** tab → New secret, add:

| Name | Value |
|---|---|
| `WIF_PROVIDER` | the `projects/.../providers/github-provider` string |
| `DEPLOY_SA` | `gh-deployer@<project>.iam.gserviceaccount.com` |

## 10. Deploy

The workflow (`.github/workflows/deploy-gcp.yml`) self-skips until `GCP_PROJECT`
is set, so nothing ran before now. To ship:

- **Merge to `main`** (it runs automatically), or
- **Actions tab → Deploy to GCP → Run workflow**.

It builds the images → pushes to Artifact Registry → runs migrations → deploys
backend then frontend → checks `/api/health`. The run log prints the **frontend
URL** at the end.

## 11. First login

Open the frontend URL. Use the on-screen **setup wizard** to create the first
admin, or set `ADMIN_EMAIL`/`ADMIN_PASSWORD` (add them as Secret Manager secrets
and `--set-secrets` in the backend deploy step) to seed one automatically.

---

### Troubleshooting

- **`redirect_uri_mismatch` on SSO:** the workflow sets `APP_PUBLIC_URL` to the
  frontend URL automatically after the first deploy; make sure your IdP's
  redirect URI is `<frontend-url>/api/auth/sso/callback`.
- **DB connection errors:** confirm the backend has `--set-cloudsql-instances`
  and the `APP_DATABASE_URL` uses the `?host=/cloudsql/<connection-name>` form.
- **Permission denied during deploy:** re-check the roles in step 7 on both the
  deployer SA and the runtime (compute) SA.
