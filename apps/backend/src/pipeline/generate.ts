import { RunnableSequence } from '@langchain/core/runnables';
import { estimateChatCost, toLangChainMessages, type ChatMessage, type TokenUsage } from '@dataassistant/llm';
import { config } from '../config.js';
import { chatModel } from '../services/llm.js';

export interface GenerateOutput {
  /** The model's raw query text (SQL or a Mongo JSON agg spec). The engine's
   *  validator normalises/cleans it before execution. */
  query: string;
  usage: TokenUsage;
  model: string;
  startTime: Date;
  endTime: Date;
}

function usageFrom(meta: { input_tokens?: number; output_tokens?: number; total_tokens?: number } | undefined): TokenUsage {
  const promptTokens = meta?.input_tokens ?? 0;
  const completionTokens = meta?.output_tokens ?? 0;
  return {
    promptTokens,
    completionTokens,
    totalTokens: meta?.total_tokens ?? promptTokens + completionTokens,
    estimatedCostUsd: estimateChatCost(config.openai.chatModel, promptTokens, completionTokens),
  };
}

/**
 * Generate a query via an LCEL chain: build LangChain messages → ChatOpenAI.
 * Deterministic (temperature 0). Trust is established later by the engine's
 * validation gate.
 */
export async function generateQuery(messages: ChatMessage[]): Promise<GenerateOutput> {
  const chain = RunnableSequence.from([
    (msgs: ChatMessage[]) => toLangChainMessages(msgs),
    chatModel({ temperature: 0, seed: 7 }),
  ]);

  const startTime = new Date();
  const res = await chain.invoke(messages);
  const endTime = new Date();

  const text = typeof res.content === 'string' ? res.content : JSON.stringify(res.content);
  return { query: text.trim(), usage: usageFrom(res.usage_metadata), model: config.openai.chatModel, startTime, endTime };
}
