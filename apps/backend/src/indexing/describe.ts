import type { TokenUsage } from '@dataassistant/llm';
import { buildTableDescriptionMessages } from '../pipeline/prompts.js';
import { llm } from '../services/llm.js';

export interface EntityDescription {
  content: string;
  usage: TokenUsage;
  model: string;
}

/**
 * Generate a concise natural-language description of a table/collection for
 * embedding, from its structured shape (`describeInput`). Only schema shape is
 * used — never the business data.
 */
export async function describeEntity(
  name: string,
  describeInput: string,
): Promise<EntityDescription> {
  const messages = buildTableDescriptionMessages(describeInput);
  const res = await llm.chat({ messages, temperature: 0 });
  const content = `${name}. ${res.text.trim()}`;
  return { content, usage: res.usage, model: res.model };
}
