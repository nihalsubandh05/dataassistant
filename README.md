# Data Assistant

Ask business questions in plain English. The app retrieves the relevant database
schema (RAG), generates a query, **validates it as a hard security boundary**,
runs it read-only, and returns the answer with a chart and a natural-language
summary.

> The numbers always come from the database — the LLM writes the query and
> narrates the results, it never invents figures.

## Features

- **Natural-language → SQL / MongoDB**, with streamed progress (routing →
  retrieval → generating → validating → running → summarising).
- **Multi-source + cross-source federation** — routes to the right store, or
  splits a question across stores and joins the results (e.g. revenue from
  Postgres joined with brand from MongoDB).
- **Safety first** — every generated query passes a read-only validation gate
  (allowlisted tables/collections, enforced row limit, blocked write/DDL/JS ops)
  on top of a read-only DB role and statement timeout.
- **RAG done right** — only schema *descriptions* are embedded (never business
  data); retrieve wide, then rerank to the most relevant tables.
- **Conversational memory** — follow-up questions ("…and just the top 3?").
- **Auth** — email/password login; an admin provisions users.
- **Observability** — full request tracing (per-stage spans, tokens, cost).
- **Query cache, LLM cache, and rate limiting** via Redis.

## Tech stack

- **Frontend:** React + Vite + TypeScript, Recharts, Server-Sent Events
- **Backend:** Node + Express + TypeScript, LangChain (LCEL) → OpenAI
- **Data:** PostgreSQL + **pgvector**, MongoDB, **Redis**
- **Infra:** Docker, npm workspaces monorepo; deploys to GCP Cloud Run

## Quick start

Prereqs: Docker, Node ≥ 20, and an OpenAI API key.

```bash
npm install
cp .env.example .env        # add your OPENAI_API_KEY (+ optional Langfuse keys)

npm run infra:up            # start Postgres, MongoDB, Redis (Docker)
npm run migrate             # create app tables + seed the admin login
npm run index               # embed the schema of each data source
npm run dev                 # backend :4000 + frontend :5173
```

Open **http://localhost:5173** and sign in with the `ADMIN_EMAIL` /
`ADMIN_PASSWORD` from your `.env`.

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
