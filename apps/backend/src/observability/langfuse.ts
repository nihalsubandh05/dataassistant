import { Langfuse } from 'langfuse';
import type { TokenUsage } from '@dataassistant/llm';
import { config } from '../config.js';
import { logger } from '../logger.js';

/**
 * Observability abstraction over Langfuse. Every question produces one trace
 * with a span per pipeline stage and a generation per LLM call (tokens, cost,
 * latency, and the generated SQL captured at each step).
 *
 * When Langfuse is disabled or unconfigured, a no-op implementation is used so
 * the pipeline code path is identical — tracing is a first-class but optional
 * layer.
 */

export interface SpanHandle {
  /** Attach output/metadata and close the span (captures latency). */
  end(data?: { output?: unknown; metadata?: Record<string, unknown>; error?: string }): void;
}

export interface GenerationRecord {
  name: string;
  model: string;
  input: unknown;
  output: unknown;
  usage: TokenUsage;
  startTime: Date;
  endTime: Date;
  metadata?: Record<string, unknown>;
}

export interface TraceHandle {
  readonly id: string | null;
  readonly url: string | null;
  /** Open a stage span; call `.end()` when the stage completes. */
  span(name: string, input?: unknown): SpanHandle;
  /** Record a completed LLM call as a Langfuse generation. */
  recordGeneration(record: GenerationRecord): void;
  /** Finalise the trace with its output. */
  end(output?: unknown): void;
}

export interface Observability {
  readonly enabled: boolean;
  startTrace(opts: {
    name: string;
    input?: unknown;
    sessionId?: string;
    metadata?: Record<string, unknown>;
  }): TraceHandle;
  flush(): Promise<void>;
}

// ---------------------------------------------------------------------------
//  No-op implementation (Langfuse disabled)
// ---------------------------------------------------------------------------

const noopSpan: SpanHandle = { end() {} };

const noopTrace: TraceHandle = {
  id: null,
  url: null,
  span: () => noopSpan,
  recordGeneration() {},
  end() {},
};

const noopObservability: Observability = {
  enabled: false,
  startTrace: () => noopTrace,
  flush: async () => {},
};

// ---------------------------------------------------------------------------
//  Langfuse-backed implementation
// ---------------------------------------------------------------------------

function usageToLangfuse(usage: TokenUsage) {
  return {
    input: usage.promptTokens,
    output: usage.completionTokens,
    total: usage.totalTokens,
    unit: 'TOKENS' as const,
  };
}

function createLangfuseObservability(): Observability {
  const client = new Langfuse({
    publicKey: config.langfuse.publicKey,
    secretKey: config.langfuse.secretKey,
    baseUrl: config.langfuse.baseUrl,
  });

  return {
    enabled: true,
    startTrace(opts) {
      const trace = client.trace({
        name: opts.name,
        ...(opts.input !== undefined ? { input: opts.input } : {}),
        ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
        ...(opts.metadata ? { metadata: opts.metadata } : {}),
      });

      let url: string | null = null;
      try {
        url = trace.getTraceUrl();
      } catch {
        url = null;
      }

      return {
        id: trace.id,
        url,
        span(name, input) {
          const span = trace.span({
            name,
            ...(input !== undefined ? { input } : {}),
          });
          return {
            end(data) {
              span.end({
                ...(data?.output !== undefined ? { output: data.output } : {}),
                ...(data?.metadata ? { metadata: data.metadata } : {}),
                ...(data?.error ? { level: 'ERROR', statusMessage: data.error } : {}),
              });
            },
          };
        },
        recordGeneration(record) {
          trace.generation({
            name: record.name,
            model: record.model,
            input: record.input,
            output: record.output,
            startTime: record.startTime,
            endTime: record.endTime,
            usage: usageToLangfuse(record.usage),
            metadata: {
              estimatedCostUsd: record.usage.estimatedCostUsd,
              ...(record.metadata ?? {}),
            },
          });
        },
        end(output) {
          trace.update({ ...(output !== undefined ? { output } : {}) });
        },
      };
    },
    async flush() {
      try {
        await client.flushAsync();
      } catch (err) {
        logger.warn({ err }, 'Langfuse flush failed');
      }
    },
  };
}

export const observability: Observability = config.langfuse.enabled
  ? createLangfuseObservability()
  : noopObservability;

if (config.langfuse.enabled) {
  logger.info({ baseUrl: config.langfuse.baseUrl }, 'Langfuse tracing enabled');
} else {
  logger.info('Langfuse tracing disabled (no-op tracer)');
}
