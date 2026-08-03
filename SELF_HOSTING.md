# Self-hosting Data Assistant

Run the whole product on your own server. Nothing calls anyone else's
infrastructure — your data stays on your machine. Everything is 12-factor: all
config comes from environment variables, and no `.env` is baked into an image.

**Images** (published to GHCR):

- `ghcr.io/nihalsubandh05/dataassistant-backend`
- `ghcr.io/nihalsubandh05/dataassistant-frontend`

Tags: `latest` · `vX.Y.Z` / `X.Y` (releases) · `sha-<short>` (every build). Pin a
release for production.

The frontend's nginx proxies `/api` → the backend (`BACKEND_URL`), so the browser
sees one origin and the session cookie works.

## Quick start

Any Linux box with Docker (2 vCPU / 4 GB is plenty). No source code required.

```bash
curl -O https://raw.githubusercontent.com/nihalsubandh05/dataassistant/main/docker-compose.selfhost.yml
curl -o .env https://raw.githubusercontent.com/nihalsubandh05/dataassistant/main/.env.example

# Edit .env:
#   OPENAI_API_KEY=...          (or leave a placeholder and set a private LLM in the UI)
#   JWT_SECRET=$(openssl rand -base64 48)
#   APP_DB_PASSWORD=$(openssl rand -base64 24)
#   ADMIN_EMAIL / ADMIN_PASSWORD   (first login), or use the on-screen setup wizard

docker compose -f docker-compose.selfhost.yml up -d      # → http://<server>:8080
```

Migrations (including the `pgvector` extension) run automatically on backend
start. App data lives in the `appdb_data` volume; uploads in `uploads_data`.

## Production hardening

- **HTTPS:** put a reverse proxy (Caddy for automatic TLS, or a load balancer) in
  front, expose only 443, and set `COOKIE_SECURE=true` and `APP_PUBLIC_URL=https://…`.
- **Backups:** disk snapshots or a scheduled `pg_dump` of the `appdb` volume.
- **Bring your own managed DB / Redis:** point `APP_DATABASE_URL` / `REDIS_URL` at
  your own Postgres (with `pgvector`) / Redis and delete the `appdb` / `cache`
  services from the compose file.
- **Bring your own model / identity provider:** configure a private LLM endpoint
  and SSO from **Settings** — nothing leaves your network.

## Upgrading

```bash
IMAGE_TAG=v0.2.0 docker compose -f docker-compose.selfhost.yml pull
IMAGE_TAG=v0.2.0 docker compose -f docker-compose.selfhost.yml up -d
```
