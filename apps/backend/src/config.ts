import { config as loadEnv } from 'dotenv';
import { z } from 'zod';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Load the repo-root .env (backend runs from apps/backend, env lives at root).
const here = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(here, '../../../.env') });

/** Known embedding dimensions per model, so the DB vector column always matches. */
const EMBEDDING_DIMENSIONS: Record<string, number> = {
  'text-embedding-3-small': 1536,
  'text-embedding-3-large': 3072,
};

const boolish = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined ? def : v.toLowerCase() === 'true' || v === '1'));

const intWithDefault = (def: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined ? def : Number.parseInt(v, 10)))
    .pipe(z.number().int().positive());

const EnvSchema = z.object({
  // OpenAI
  OPENAI_API_KEY: z.string().min(1, 'OPENAI_API_KEY is required'),
  OPENAI_MODEL: z.string().default('gpt-4o-mini'),
  OPENAI_EMBEDDING_MODEL: z.string().default('text-embedding-3-small'),
  OPENAI_BASE_URL: z.string().url().optional(),
  // Which LLM runtime to use: LangChain (default) or the direct OpenAI SDK.
  LLM_PROVIDER: z.enum(['langchain', 'openai']).default('langchain'),

  // Langfuse
  LANGFUSE_ENABLED: boolish(true),
  LANGFUSE_PUBLIC_KEY: z.string().optional(),
  LANGFUSE_SECRET_KEY: z.string().optional(),
  LANGFUSE_BASE_URL: z.string().url().default('https://cloud.langfuse.com'),

  // Databases
  APP_DATABASE_URL: z.string().min(1, 'APP_DATABASE_URL is required'),
  // Optional demo Postgres source. Leave unset for a clean install — users add
  // their own sources through the UI. Only set to seed a sample source on migrate.
  TARGET_DATABASE_URL: z.string().optional(),
  TARGET_SOURCE_ID: z.string().default('sales'),
  TARGET_SOURCE_NAME: z.string().default('Sales (Postgres)'),
  TARGET_SOURCE_CURRENCY: z.string().default('₹'),
  // Optional second (MongoDB) source — the product catalog + reviews.
  MONGO_DATABASE_URL: z.string().optional(),
  MONGO_SOURCE_ID: z.string().default('catalog'),
  MONGO_SOURCE_NAME: z.string().default('Product catalog (MongoDB)'),
  MONGO_SOURCE_CURRENCY: z.string().default('₹'),

  // Pipeline tuning
  PORT: intWithDefault(4000),
  MAX_ROW_LIMIT: intWithDefault(1000),
  STATEMENT_TIMEOUT_MS: intWithDefault(8000),
  // Reject queries whose planner-estimated cost exceeds this before executing
  // them against the target DB (protects it from pathological scans). Postgres
  // cost units; 0 disables the gate (statement_timeout still applies).
  MAX_QUERY_COST: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? 1_000_000 : Number.parseInt(v, 10)))
    .pipe(z.number().int().min(0)),
  // Cross-connector governor: caps load on ANY connected data source.
  MAX_CONCURRENT_QUERIES_PER_SOURCE: intWithDefault(4),
  MAX_QUERIES_PER_MINUTE_PER_SOURCE: intWithDefault(120),
  SELF_CORRECT_MAX_RETRIES: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? 2 : Number.parseInt(v, 10)))
    .pipe(z.number().int().min(0).max(5)),
  RETRIEVAL_TOP_K: intWithDefault(8),
  // Retrieve this many candidate chunks by vector, then rerank down to TOP_K.
  RETRIEVAL_CANDIDATES: intWithDefault(12),
  RERANK_ENABLED: boolish(true),
  // The router makes ONE grounded decision (intent + presentation + source) over
  // the nearest chunks retrieved across ALL sources. This is how many to retrieve.
  ROUTER_CANDIDATES: intWithDefault(16),
  // Sample a few example values per source at index time to improve routing
  // (which source contains an entity). Set false for stricter data minimization.
  ROUTING_VALUE_SAMPLING: boolish(true),
  CACHE_ENABLED: boolish(true),
  CACHE_TTL_SECONDS: intWithDefault(3600),
  // Redis backs the query cache, rate limiter, and LLM response cache.
  REDIS_URL: z.string().optional(),
  RATE_LIMIT_WINDOW_MS: intWithDefault(60000),
  RATE_LIMIT_MAX: intWithDefault(30),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error']).default('info'),

  // Auth (email/password login; admins invite members into an organization).
  AUTH_ENABLED: boolish(true),
  JWT_SECRET: z.string().default('dev-insecure-change-me'),
  COOKIE_SECURE: boolish(false),
  // Public self-serve signup (cloud edition). Off for self-hosted.
  SIGNUP_ENABLED: boolish(false),
  // Base URL of the app, used to build invitation links.
  APP_URL: z.string().url().default('http://localhost:5173'),
  // Seed this admin on migrate if it doesn't exist (bootstrap the first login).
  ADMIN_EMAIL: z.string().email().optional(),
  ADMIN_PASSWORD: z.string().optional(),

  // Uploaded files (CSV/Excel) are converted to SQLite databases stored here.
  UPLOAD_DIR: z.string().default('data/uploads'),
  // Cap on rows ingested from a single uploaded file (guards memory + disk).
  UPLOAD_MAX_ROWS: intWithDefault(200000),
});

function loadConfig() {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    // eslint-disable-next-line no-console
    console.error(`\nInvalid environment configuration:\n${issues}\n\nSee .env.example.\n`);
    process.exit(1);
  }
  const env = parsed.data;

  const langfuseEnabled =
    env.LANGFUSE_ENABLED && Boolean(env.LANGFUSE_PUBLIC_KEY) && Boolean(env.LANGFUSE_SECRET_KEY);

  return {
    openai: {
      apiKey: env.OPENAI_API_KEY,
      chatModel: env.OPENAI_MODEL,
      embeddingModel: env.OPENAI_EMBEDDING_MODEL,
      embeddingDimensions: EMBEDDING_DIMENSIONS[env.OPENAI_EMBEDDING_MODEL] ?? 1536,
      baseURL: env.OPENAI_BASE_URL,
      provider: env.LLM_PROVIDER,
    },
    redis: {
      url: env.REDIS_URL,
    },
    langfuse: {
      enabled: langfuseEnabled,
      publicKey: env.LANGFUSE_PUBLIC_KEY ?? '',
      secretKey: env.LANGFUSE_SECRET_KEY ?? '',
      baseUrl: env.LANGFUSE_BASE_URL,
    },
    db: {
      appUrl: env.APP_DATABASE_URL,
      targetUrl: env.TARGET_DATABASE_URL,
      initialSourceId: env.TARGET_SOURCE_ID,
      initialSourceName: env.TARGET_SOURCE_NAME,
      initialSourceCurrency: env.TARGET_SOURCE_CURRENCY,
      mongoUrl: env.MONGO_DATABASE_URL,
      mongoSourceId: env.MONGO_SOURCE_ID,
      mongoSourceName: env.MONGO_SOURCE_NAME,
      mongoSourceCurrency: env.MONGO_SOURCE_CURRENCY,
    },
    pipeline: {
      maxRowLimit: env.MAX_ROW_LIMIT,
      statementTimeoutMs: env.STATEMENT_TIMEOUT_MS,
      maxQueryCost: env.MAX_QUERY_COST,
      maxConcurrentPerSource: env.MAX_CONCURRENT_QUERIES_PER_SOURCE,
      maxPerMinutePerSource: env.MAX_QUERIES_PER_MINUTE_PER_SOURCE,
      selfCorrectMaxRetries: env.SELF_CORRECT_MAX_RETRIES,
      retrievalTopK: env.RETRIEVAL_TOP_K,
      retrievalCandidates: env.RETRIEVAL_CANDIDATES,
      rerankEnabled: env.RERANK_ENABLED,
      routerCandidates: env.ROUTER_CANDIDATES,
      valueSampling: env.ROUTING_VALUE_SAMPLING,
      cacheEnabled: env.CACHE_ENABLED,
      cacheTtlSeconds: env.CACHE_TTL_SECONDS,
    },
    server: {
      port: env.PORT,
      rateLimitWindowMs: env.RATE_LIMIT_WINDOW_MS,
      rateLimitMax: env.RATE_LIMIT_MAX,
      logLevel: env.LOG_LEVEL,
    },
    auth: {
      enabled: env.AUTH_ENABLED,
      jwtSecret: env.JWT_SECRET,
      cookieSecure: env.COOKIE_SECURE,
      signupEnabled: env.SIGNUP_ENABLED,
      appUrl: env.APP_URL,
      adminEmail: env.ADMIN_EMAIL,
      adminPassword: env.ADMIN_PASSWORD,
    },
    uploads: {
      // Resolve relative to the repo root (backend runs from apps/backend).
      dir: path.isAbsolute(env.UPLOAD_DIR)
        ? env.UPLOAD_DIR
        : path.resolve(here, '../../../', env.UPLOAD_DIR),
      maxRows: env.UPLOAD_MAX_ROWS,
    },
  };
}

export type AppConfig = ReturnType<typeof loadConfig>;

/** Singleton config, validated once at process start. */
export const config: AppConfig = loadConfig();

/** Log level is needed by the logger before the rest of config is used. */
export const LOG_LEVEL = config.server.logLevel;
