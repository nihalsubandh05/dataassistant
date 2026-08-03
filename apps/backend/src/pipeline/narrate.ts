import { RunnableSequence } from '@langchain/core/runnables';
import { estimateChatCost, toLangChainMessages, type ChatMessage, type TokenUsage } from '@dataassistant/llm';
import { config } from '../config.js';
import { chatModel } from '../services/llm.js';

export interface NarrateOutput {
  text: string;
  usage: TokenUsage;
  model: string;
  startTime: Date;
  endTime: Date;
}

/**
 * Narrate the (sanitised) rows via a streamed LCEL chain: build messages →
 * ChatOpenAI, streamed token-by-token through `onDelta`. A small temperature
 * keeps the prose natural; numbers still come only from the rows.
 */
export async function narrate(
  messages: ChatMessage[],
  onDelta: (delta: string) => void,
): Promise<NarrateOutput> {
  const chain = RunnableSequence.from([
    (msgs: ChatMessage[]) => toLangChainMessages(msgs),
    chatModel({ temperature: 0.2 }),
  ]);

  const startTime = new Date();
  const stream = await chain.stream(messages);

  let text = '';
  let meta: { input_tokens?: number; output_tokens?: number; total_tokens?: number } | undefined;
  for await (const chunk of stream) {
    const delta = typeof chunk.content === 'string' ? chunk.content : JSON.stringify(chunk.content);
    if (delta) {
      text += delta;
      onDelta(delta);
    }
    if (chunk.usage_metadata) meta = chunk.usage_metadata;
  }
  const endTime = new Date();

  const promptTokens = meta?.input_tokens ?? 0;
  const completionTokens = meta?.output_tokens ?? 0;
  const usage: TokenUsage = {
    promptTokens,
    completionTokens,
    totalTokens: meta?.total_tokens ?? promptTokens + completionTokens,
    estimatedCostUsd: estimateChatCost(config.openai.chatModel, promptTokens, completionTokens),
  };
  return { text, usage, model: config.openai.chatModel, startTime, endTime };
}
