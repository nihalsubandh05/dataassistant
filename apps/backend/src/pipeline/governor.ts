import { config } from '../config.js';
import type { EngineExecResult } from '../engines/types.js';
import { logger } from '../logger.js';

/**
 * QueryGovernor — a connector-agnostic guard around every query execution.
 *
 * Whatever the source (Postgres, Mongo, SQLite, or a future connector), the
 * governor enforces the same protections so we never overload a user's database:
 *
 *   - Per-source CONCURRENCY cap: at most N queries run at once against a source;
 *     the rest queue briefly and fail fast if a slot doesn't free up.
 *   - Per-source RATE cap: at most M queries per minute against a source.
 *   - A DEADLINE around execution (a backstop on top of engine-native timeouts).
 *   - A RESULT-SIZE cap: results are truncated to maxRowLimit even if a connector
 *     forgets to LIMIT, so the app never processes an unbounded result.
 *
 * Cost-based rejection of deep scans is engine-specific (it needs the planner)
 * and stays a connector capability (`Engine.estimateCost`) enforced upstream;
 * the governor is the universal floor every connector gets for free.
 */

export type GovernorErrorKind = 'busy' | 'rate' | 'timeout';

export class GovernorError extends Error {
  constructor(
    message: string,
    readonly kind: GovernorErrorKind,
  ) {
    super(message);
    this.name = 'GovernorError';
  }
}

/** FIFO counting semaphore with a bounded wait for a free slot. */
class Semaphore {
  private active = 0;
  private readonly queue: Array<{ resolve: () => void; timer: ReturnType<typeof setTimeout> }> = [];

  constructor(
    private readonly max: number,
    private readonly queueTimeoutMs: number,
  ) {}

  acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.queue.findIndex((w) => w.timer === timer);
        if (i >= 0) this.queue.splice(i, 1);
        reject(
          new GovernorError(
            'The data source is busy handling other queries. Please try again in a moment.',
            'busy',
          ),
        );
      }, this.queueTimeoutMs);
      this.queue.push({ resolve, timer });
    });
  }

  release(): void {
    const next = this.queue.shift();
    if (next) {
      clearTimeout(next.timer);
      next.resolve(); // hand this slot to the next waiter (active count unchanged)
    } else {
      this.active--;
    }
  }
}

/** Sliding 60s window rate limiter. */
class RateWindow {
  private readonly hits: number[] = [];
  constructor(private readonly maxPerMinute: number) {}

  hit(): void {
    const now = Date.now();
    const cutoff = now - 60_000;
    while (this.hits.length > 0 && this.hits[0]! < cutoff) this.hits.shift();
    if (this.hits.length >= this.maxPerMinute) {
      throw new GovernorError(
        'This data source is receiving too many queries right now. Please slow down and try again shortly.',
        'rate',
      );
    }
    this.hits.push(now);
  }
}

class QueryGovernor {
  private readonly sems = new Map<string, Semaphore>();
  private readonly rates = new Map<string, RateWindow>();

  private get maxConcurrent(): number {
    return config.pipeline.maxConcurrentPerSource;
  }
  private get maxPerMinute(): number {
    return config.pipeline.maxPerMinutePerSource;
  }
  private get queueTimeoutMs(): number {
    return 10_000;
  }
  private get deadlineMs(): number {
    // Slightly above the engine-native timeout so the DB cancels first normally.
    return config.pipeline.statementTimeoutMs + 5_000;
  }

  private sem(sourceId: string): Semaphore {
    let s = this.sems.get(sourceId);
    if (!s) {
      s = new Semaphore(this.maxConcurrent, this.queueTimeoutMs);
      this.sems.set(sourceId, s);
    }
    return s;
  }
  private rate(sourceId: string): RateWindow {
    let r = this.rates.get(sourceId);
    if (!r) {
      r = new RateWindow(this.maxPerMinute);
      this.rates.set(sourceId, r);
    }
    return r;
  }

  /**
   * Run a connector's execute() under the universal guards. Throws GovernorError
   * on overload (busy/rate) or deadline; the pipeline maps that to a friendly
   * message and does NOT self-correct (it's a load issue, not a query issue).
   */
  async run(sourceId: string, execute: () => Promise<EngineExecResult>): Promise<EngineExecResult> {
    this.rate(sourceId).hit();
    const sem = this.sem(sourceId);
    await sem.acquire();
    const started = Date.now();
    try {
      const result = await this.withDeadline(execute());
      const cap = config.pipeline.maxRowLimit;
      if (result.rows.length > cap) {
        result.rows = result.rows.slice(0, cap);
        result.rowCount = result.rows.length;
      }
      return result;
    } finally {
      sem.release();
      logger.debug({ sourceId, ms: Date.now() - started }, 'guarded execute');
    }
  }

  private withDeadline(p: Promise<EngineExecResult>): Promise<EngineExecResult> {
    return new Promise<EngineExecResult>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new GovernorError('The query took too long and was stopped.', 'timeout')),
        this.deadlineMs,
      );
      p.then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        },
      );
    });
  }
}

export const governor = new QueryGovernor();
