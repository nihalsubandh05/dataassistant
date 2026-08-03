# Data Assistant

Ask business questions in plain English. The app retrieves the relevant database
schema (RAG), generates a query, **validates it as a hard security boundary**,
runs it read-only, and returns the answer with a chart and a natural-language
summary.

> The numbers always come from the database — the LLM writes the query and
> narrates the results, it never invents figures.

## Features

- **Connect anything** — a plugin connector framework with a catalog (Postgres,
  MongoDB, SQLite, and more). Admins connect a source in a few clicks; adding a
  new connector is a thin driver, not a rewrite.
- **Upload a file** — drop a CSV, TSV, or Excel file and query it in plain
  English, no database required. Files are parsed into an embedded SQLite store
  and treated like any other source.
- **Natural-language → SQL / MongoDB**, with streamed progress (routing →
  retrieval → generating → validating → running → summarising).
- **Multi-source + cross-source federation** — routes to the right store, or
  splits a question across stores and joins the results.
- **Per-source descriptions** — admins add context ("what this data is, how to
  use it") that guides routing, query generation, and narration.
- **Multi-tenant** — organizations with role-based membership (owner / admin /
  member), org-scoped data isolation, and email-style invitations.
- **Safety first** — every generated query passes a read-only validation gate
  (allowlisted tables/collections, enforced row limit, blocked write/DDL/JS ops)
  on top of a read-only role and statement timeout. Uploaded files are treated
  as untrusted (parameterized inserts, sanitized identifiers, resource caps).
- **RAG done right** — only schema *descriptions* are embedded (never business
  data); retrieve wide, then rerank to the most relevant tables.
- **Conversational memory** — follow-up questions ("…and just the top 3?").
- **In-app admin** — a role-gated Settings area to manage data sources and
  members; first-run setup wizard and (cloud) self-serve signup.
- **Observability** — full request tracing (per-stage spans, tokens, cost).
- **Query cache, LLM cache, and rate limiting** via Redis.

## Tech stack

- **Frontend:** React + Vite + TypeScript, Recharts, Server-Sent Events
- **Backend:** Node ≥ 22 + Express + TypeScript, LangChain (LCEL) → OpenAI
- **Data:** PostgreSQL + **pgvector**, MongoDB, embedded **SQLite** (`node:sqlite`,
  backs file uploads), **Redis**
- **Infra:** Docker Compose, npm workspaces monorepo; deploys self-hosted or to
  managed cloud (Cloud Run + Cloud SQL)

## Run it (self-hosted)

The fastest way to a real, running instance — pgvector + Redis + the app, no
sample data. Prereqs: Docker and an OpenAI API key.

```bash
cp .env.example .env        # set OPENAI_API_KEY, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
docker compose up --build -d
# open http://localhost:8080
```

Migrations run automatically on first boot. On first visit you'll either land on
the **setup wizard** (if no `ADMIN_*` is set) or can sign in with your
`ADMIN_EMAIL` / `ADMIN_PASSWORD`. Then **Settings → Data sources** to upload a
file or connect a database — the app ships with no data of its own.

### Local development

Prereqs: Node ≥ 22 (for the built-in `node:sqlite`), Docker, an OpenAI key.

```bash
npm install
cp .env.example .env
npm run infra:up            # start Postgres, MongoDB, Redis (Docker)
npm run migrate             # create app tables + seed the admin login
npm run dev                 # backend :4000 + frontend :5173
```

Open **http://localhost:5173**. To explore with the bundled sample e-commerce
data instead, set `TARGET_DATABASE_URL` / `MONGO_DATABASE_URL` (see
`.env.example`), run `npm run migrate && npm run index`, or use
`docker compose -f docker-compose.app.yml up`.

## Editions

One codebase, two ways to run it:

- **Self-hosted (open source)** — everything in this repo. `docker compose up`,
  bring your own Postgres/Redis/OpenAI, own your data end to end.
- **Managed cloud** — the same app run as a service (self-serve signup, managed
  data services). Enable public signup with `SIGNUP_ENABLED=true`; deploy to
  managed infrastructure per [DEPLOY.md](./DEPLOY.md).

## Connectors

Sources are plugins behind a small interface — a registry + metadata (the
connection form) + a factory. A new SQL source is a thin driver that reuses the
shared generation prompt and the read-only validation gate, not a rewrite. The
built-in catalog (Postgres, MongoDB, SQLite, file upload, …) lives in
`apps/backend/src/engines/builtin.ts`; file uploads are parsed into an embedded
SQLite database and registered like any other source.

## Repository layout

```
apps/frontend    chat UI
apps/backend     the RAG → query pipeline (routing, validation, execution, federation)
packages/        shared types, LLM interface, DB access + vector store
infra/           Docker Compose + database seed scripts
eval/            golden-question accuracy harness
```

Deployment (GCP Cloud Run + managed data services): see [DEPLOY.md](./DEPLOY.md).

## Notes

- The sample data is synthetic. Configuration is documented in
  [`.env.example`](./.env.example); secrets go in a git-ignored `.env`.
- The passwords in `docker-compose` / `.env.example` are **local-dev defaults** —
  set strong values (via secrets) before deploying anywhere.
