# Backend image. Build from the REPO ROOT (needs the workspace packages):
#   docker build -f apps/backend/Dockerfile -t dataassistant-backend .
#
# Runs the Express pipeline via tsx. Reads all config from the environment
# (the platform sets PORT; the app listens on it). No .env is baked in.
FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production

# Manifests first for better layer caching. All workspace package.json files
# must be present for `npm ci` to resolve the workspace graph.
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/llm/package.json ./packages/llm/
COPY packages/db/package.json ./packages/db/
COPY apps/backend/package.json ./apps/backend/
COPY apps/frontend/package.json ./apps/frontend/
COPY eval/package.json ./eval/

RUN npm ci

# Source (tsx transpiles at runtime; packages are consumed as TS source).
COPY packages ./packages
COPY apps/backend ./apps/backend

# The platform sets PORT (default 8080); config reads it.
EXPOSE 8080
CMD ["npm", "run", "start", "--workspace", "apps/backend"]
