import type { PipelineStage, StreamEvent } from '@dataassistant/shared';

/** Sink for streaming pipeline events to the client (SSE). */
export type Emit = (event: StreamEvent) => void;

/** Thrown by pipeline stages to fail a request with a stage-tagged message. */
export class PipelineError extends Error {
  constructor(
    message: string,
    readonly stage: PipelineStage,
  ) {
    super(message);
    this.name = 'PipelineError';
  }
}
