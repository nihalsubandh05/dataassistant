-- App database bootstrap.
-- Only the pgvector extension is created here (needs superuser at init time).
-- All application tables are created by the backend migration runner
-- (apps/backend `npm run migrate`) so the schema lives in version-controlled TS.
CREATE EXTENSION IF NOT EXISTS vector;
