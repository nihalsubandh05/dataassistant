# Frontend image. Build from the REPO ROOT:
#   docker build -f apps/frontend/Dockerfile -t dataassistant-frontend .
#
# Multi-stage: build the static SPA, then serve it via nginx. nginx proxies
# /api to the backend (set BACKEND_URL at runtime) so the browser sees a single
# origin and the session cookie works.
FROM node:24-alpine AS build
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/llm/package.json ./packages/llm/
COPY packages/db/package.json ./packages/db/
COPY apps/backend/package.json ./apps/backend/
COPY apps/frontend/package.json ./apps/frontend/
COPY eval/package.json ./eval/
RUN npm ci

COPY packages ./packages
COPY apps/frontend ./apps/frontend
# Same-origin: the app calls /api/*, nginx proxies to the backend.
ENV VITE_API_BASE_URL=""
RUN npm run build --workspace apps/frontend

FROM nginx:alpine
# The nginx image auto-runs envsubst on templates (only ${BACKEND_URL} is in the
# env, so nginx runtime vars like $host/$uri are preserved).
COPY apps/frontend/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/frontend/dist /usr/share/nginx/html
EXPOSE 8080
