import cookieParser from "cookie-parser";
import cors from "cors";
import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { rateLimit, type Store } from "express-rate-limit";
import pinoHttp from "pino-http";
import { RedisStore } from "rate-limit-redis";
import { config } from "./config.js";
import { shutdownEngines } from "./engines/index.js";
import { logger } from "./logger.js";
import { requireAuth } from "./middleware/auth.js";
import { observability } from "./observability/langfuse.js";
import { askRouter } from "./routes/ask.js";
import { auditRouter } from "./routes/audit.js";
import { authRouter } from "./routes/auth.js";
import { connectorsRouter } from "./routes/connectors.js";
import { conversationsRouter } from "./routes/conversations.js";
import { dashboardsRouter } from "./routes/dashboards.js";
import { evalsRouter } from "./routes/evals.js";
import { llmRouter } from "./routes/llm.js";
import { exportRouter } from "./routes/export.js";
import { healthRouter } from "./routes/health.js";
import { sourcesRouter } from "./routes/sources.js";
import { redis, redisShutdown } from "./services/redis.js";
import { sources } from "./services/sources.js";

// Last-resort safety net: a stray async error (a Redis reconnect rejection, a
// background task, etc.) must never take the whole server down. Log loudly and
// keep serving — the alternative is one dependency blip killing every in-flight
// request. (Genuine bugs still surface in the logs.)
process.on("unhandledRejection", (reason) => {
  logger.error(
    { err: reason instanceof Error ? reason.stack ?? reason.message : reason },
    "unhandled promise rejection — process kept alive",
  );
});
process.on("uncaughtException", (err) => {
  logger.error({ err: err.stack ?? err.message }, "uncaught exception — process kept alive");
});

const app = express();

app.use(cors({ origin: true, credentials: true }));
app.use(cookieParser());
app.use(express.json({ limit: "256kb" }));
app.use(
  pinoHttp({
    logger,
    autoLogging: { ignore: (req) => req.url === "/api/health" },
  }),
);

// Rate-limit the expensive endpoint (LLM + DB per request). Backed by Redis so
// limits are shared across backend instances; falls back to in-memory if Redis
// is not configured.
const redisClient = redis;
const rateLimitStore: Store | undefined = redisClient
  ? new RedisStore({
      prefix: "rl:",
      // ioredis: forward the raw command to the shared client.
      sendCommand: ((...args: string[]) =>
        redisClient.call(args[0]!, ...args.slice(1))) as never,
    })
  : undefined;

const askRateLimiter = rateLimit({
  windowMs: config.server.rateLimitWindowMs,
  limit: config.server.rateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests, please slow down." },
  ...(rateLimitStore ? { store: rateLimitStore } : {}),
});

// Fail-open: if the Redis-backed store errors (e.g. Redis is down), allow the
// request through rather than 500-ing it. Per-source load is still protected by
// the QueryGovernor, so this only relaxes the coarse HTTP rate limit.
app.use("/api/ask", (req: Request, res: Response, next: NextFunction) => {
  askRateLimiter(req, res, (err?: unknown) => {
    if (err) {
      logger.warn({ err }, "rate limiter store error — allowing request");
      return next();
    }
    next();
  });
});

// Public: health + auth (login/logout). Protected: sources + ask.
app.use("/api", healthRouter);
app.use("/api", authRouter);
app.use("/api/ask", requireAuth);
app.use("/api/sources", requireAuth);
app.use("/api/connectors", requireAuth);
app.use("/api/conversations", requireAuth);
app.use("/api/audit", requireAuth);
app.use("/api/export", requireAuth);
app.use("/api/evals", requireAuth);
app.use("/api/dashboards", requireAuth);
app.use("/api/llm", requireAuth);
app.use("/api", conversationsRouter);
app.use("/api", dashboardsRouter);
app.use("/api", llmRouter);
app.use("/api", auditRouter);
app.use("/api", evalsRouter);
app.use("/api", exportRouter);
app.use("/api", sourcesRouter);
app.use("/api", connectorsRouter);
app.use("/api", askRouter);

// Centralised error handler (four args => Express treats it as error middleware).
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  logger.error({ err }, "unhandled route error");
  if (res.headersSent) return;
  res
    .status(500)
    .json({ error: err instanceof Error ? err.message : "Internal error" });
});

const server = app.listen(config.server.port, () => {
  logger.info(
    { port: config.server.port, chatModel: config.openai.chatModel },
    "backend listening",
  );
});

// Fail with a clear message (not an unhandled crash) if the port is taken.
server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    logger.error(
      `Port ${config.server.port} is already in use — another backend is running. ` +
        `Stop it (\`lsof -ti:${config.server.port} | xargs kill\`) or set PORT to a free port.`,
    );
    process.exit(1);
  }
  logger.error({ err }, "server error");
  process.exit(1);
});

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, "shutting down");
  server.close();
  await observability.flush();
  await shutdownEngines();
  await sources.shutdown();
  await redisShutdown();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
