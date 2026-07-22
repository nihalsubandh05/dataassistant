/**
 * Provider-agnostic LLM interface. The pipeline depends only on these types,
 * so swapping OpenAI for another provider is a single-file change (add a new
 * class implementing `LLMProvider`). No provider SDK types leak past this file.
 */

export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface ChatParams {
  messages: ChatMessage[];
  /** 0 = deterministic. SQL generation uses 0; narration a touch higher. */
  temperature?: number;
  maxTokens?: number;
  /** Ask the model to emit strict JSON (used by routing/description steps). */
  json?: boolean;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface ChatResult {
  text: string;
  usage: TokenUsage;
  model: string;
}

export interface EmbedResult {
  vectors: number[][];
  usage: TokenUsage;
  model: string;
}

/** Called with each streamed text chunk during `chatStream`. */
export type OnDelta = (delta: string) => void;

export interface LLMProvider {
  readonly chatModel: string;
  readonly embeddingModel: string;
  /** Embedding vector dimension (must match the DB column). */
  readonly embeddingDimensions: number;

  /** One-shot chat completion. */
  chat(params: ChatParams): Promise<ChatResult>;

  /** Streaming chat completion; deltas are delivered via `onDelta`. */
  chatStream(params: ChatParams, onDelta: OnDelta): Promise<ChatResult>;

  /** Embed one or more texts in a single call. */
  embed(texts: string[]): Promise<EmbedResult>;
}
