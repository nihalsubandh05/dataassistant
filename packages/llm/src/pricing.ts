import type { TokenUsage } from './types.js';

/**
 * USD price per 1M tokens. Used to estimate cost for the Langfuse traces.
 * Keep this in one place so the cost story is honest and easy to update.
 * Unknown models fall back to zero cost (and a console warning), never a crash.
 */
interface ModelPrice {
  inputPer1M: number;
  outputPer1M: number;
}

const CHAT_PRICES: Record<string, ModelPrice> = {
  'gpt-4o-mini': { inputPer1M: 0.15, outputPer1M: 0.6 },
  'gpt-4o': { inputPer1M: 2.5, outputPer1M: 10 },
  'gpt-4.1-mini': { inputPer1M: 0.4, outputPer1M: 1.6 },
  'gpt-4.1': { inputPer1M: 2.0, outputPer1M: 8.0 },
};

// Embedding models are priced on input tokens only.
const EMBEDDING_PRICES: Record<string, number> = {
  'text-embedding-3-small': 0.02,
  'text-embedding-3-large': 0.13,
};

let warnedModels = new Set<string>();
function warnOnce(model: string): void {
  if (!warnedModels.has(model)) {
    warnedModels.add(model);
    console.warn(`[llm/pricing] No price table entry for "${model}"; cost reported as 0.`);
  }
}

export function estimateChatCost(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number {
  const price = CHAT_PRICES[model];
  if (!price) {
    warnOnce(model);
    return 0;
  }
  return (
    (promptTokens / 1_000_000) * price.inputPer1M +
    (completionTokens / 1_000_000) * price.outputPer1M
  );
}

export function estimateEmbeddingCost(model: string, tokens: number): number {
  const per1M = EMBEDDING_PRICES[model];
  if (per1M === undefined) {
    warnOnce(model);
    return 0;
  }
  return (tokens / 1_000_000) * per1M;
}

/** Sum a list of usage records into one (for per-request roll-ups). */
export function sumUsage(parts: TokenUsage[]): TokenUsage {
  return parts.reduce<TokenUsage>(
    (acc, u) => ({
      promptTokens: acc.promptTokens + u.promptTokens,
      completionTokens: acc.completionTokens + u.completionTokens,
      totalTokens: acc.totalTokens + u.totalTokens,
      estimatedCostUsd: acc.estimatedCostUsd + u.estimatedCostUsd,
    }),
    { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCostUsd: 0 },
  );
}

export const EMPTY_USAGE: TokenUsage = {
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  estimatedCostUsd: 0,
};
