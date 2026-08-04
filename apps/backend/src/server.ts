import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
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
import { schedulesRouter } from "./routes/schedules.js";
import { sourcesRouter } from "./routes/sources.js";
import { usageRouter } from "./routes/usage.js";
import { runDueSchedules } from "./services/scheduleRunner.js";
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

// Behind Cloud Run's proxy: trust forwarded headers so req.ip / req.protocol and
// the rate limiter key on the real client rather than the proxy (without this the
// one limiter that existed bucketed every client together). Tune the hop count to
// the live X-Forwarded-For chain; Cloud Armor at the LB is the stronger DoS gate.
app.set("trust proxy", true);
app.disable("x-powered-by");

// Baseline security headers on API responses (HSTS, nosniff, frameguard,
// referrer-policy, …). CSP is left to the SPA layer (nginx) since the API only
// returns JSON, which CSP doesn't govern.
app.use(helmet({ contentSecurityPolicy: false }));

// CORS: only the app's own origin(s) may make credentialed calls — not any site.
// Same-origin / server-to-server requests (no Origin header) are always allowed.
const allowedOrigins = [config.auth.appUrl, config.auth.publicUrl].filter(
  (o): o is string => Boolean(o),
);
app.use(
  cors({
    origin(origin, cb) {
      if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
      cb(null, false); // disallowed: no CORS headers set, browser blocks it
    },
    credentials: true,
  }),
);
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
// A separate Redis-backed store per limiter (distinct key prefixes) so limits are
// shared across backend instances; undefined falls back to in-memory.
function makeStore(prefix: string): Store | undefined {
  return redisClient
    ? new RedisStore({
        prefix,
        // ioredis: forward the raw command to the shared client.
        sendCommand: ((...args: string[]) =>
          redisClient.call(args[0]!, ...args.slice(1))) as never,
      })
    : undefined;
}

// We intentionally set `trust proxy` for Cloud Run, so silence the limiter's
// permissive-trust-proxy guard (it would otherwise throw on the first request).
const limiterValidate = { trustProxy: false as const };

const askStore = makeStore("rl:ask:");
const askRateLimiter = rateLimit({
  windowMs: config.server.rateLimitWindowMs,
  limit: config.server.rateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests, please slow down." },
  validate: limiterValidate,
  ...(askStore ? { store: askStore } : {}),
});

// Sensitive auth endpoints (login / signup / verification resend / invite accept /
// SSO start) — stricter, so password brute-force, mass signups, and verification
// email-bombing (Resend cost) are throttled. These previously had NO limit.
const authStore = makeStore("rl:auth:");
const authRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts, please try again in a minute." },
  validate: limiterValidate,
  ...(authStore ? { store: authStore } : {}),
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
// Throttle the sensitive (unauthenticated, side-effecting) auth endpoints before
// the router handles them.
app.use("/api/auth/login", authRateLimiter);
app.use("/api/auth/signup", authRateLimiter);
app.use("/api/auth/resend-verification", authRateLimiter);
app.use("/api/auth/accept-invite", authRateLimiter);
app.use("/api/auth/sso/start", authRateLimiter);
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
app.use("/api/usage", requireAuth);
app.use("/api/schedules", requireAuth); // NB: /api/internal/schedules/run is secret-guarded, not session-guarded
app.use("/api", conversationsRouter);
app.use("/api", dashboardsRouter);
app.use("/api", llmRouter);
app.use("/api", auditRouter);
app.use("/api", evalsRouter);
app.use("/api", exportRouter);
app.use("/api", sourcesRouter);
app.use("/api", connectorsRouter);
app.use("/api", usageRouter);
app.use("/api", schedulesRouter);
app.use("/api", askRouter);

// Centralised error handler (four args => Express treats it as error middleware).
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  logger.error({ err }, "unhandled route error");
  if (res.headersSent) return;
  // Respect a client-error status set by upstream middleware (e.g. body-parser's
  // 413 Payload Too Large) instead of masking everything as a 500.
  const status = (err as { status?: number; statusCode?: number })?.status ??
    (err as { statusCode?: number })?.statusCode;
  if (typeof status === "number" && status >= 400 && status < 500) {
    res.status(status).json({ error: err instanceof Error ? err.message : "Request error" });
    return;
  }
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

// Self-host / always-on: tick the scheduler in-process every minute. On managed
// Cloud Run this stays off (the CPU freezes between requests) — there, Cloud
// Scheduler hits POST /api/internal/schedules/run instead.
if (config.scheduler.inProcess) {
  logger.info("in-process scheduler enabled (every 60s)");
  setInterval(() => {
    void runDueSchedules().catch((err) => logger.warn({ err }, "scheduled run tick failed"));
  }, 60_000);
}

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
