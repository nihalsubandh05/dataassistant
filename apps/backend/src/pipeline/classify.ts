import type { DataSourceRow } from '@ttsr/db';
import type { ChatMessage, TokenUsage } from '@ttsr/llm';
import { llm } from '../services/llm.js';

export interface Classification {
  /** 'data' → query a source; 'chat' → answer conversationally. */
  intent: 'data' | 'chat';
  /** For data answers: 'table' of rows vs a 'text' explanation. */
  presentation: 'table' | 'text';
}

export interface ClassifyResult {
  classification: Classification;
  usage: TokenUsage | null;
  startTime: Date;
  endTime: Date;
}

/**
 * Decide how to answer a message BEFORE running the SQL pipeline: is it a data
 * question at all, and if so should the answer be a table or a written
 * explanation? Keeps the assistant conversational instead of turning every
 * message into SQL.
 */
export async function classifyMessage(
  message: string,
  history: Array<{ question: string }>,
  sources: DataSourceRow[],
): Promise<ClassifyResult> {
  // With no sources connected, nothing can be queried — always chat.
  if (sources.length === 0) {
    const now = new Date();
    return { classification: { intent: 'chat', presentation: 'text' }, usage: null, startTime: now, endTime: now };
  }

  const sourceList = sources
    .map((s) => `- ${s.name}${s.description ? `: ${s.description}` : ''}`)
    .join('\n');
  const historyText = history.slice(-4).map((h) => `- ${h.question}`).join('\n') || '(none)';

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: `You route a user's message to a data assistant. Reply with JSON only:
{"intent":"data"|"chat","presentation":"table"|"text"}

intent:
- "data" — answering requires querying the connected data sources below (facts, numbers, records, lookups).
- "chat" — conversational: greetings, thanks, small talk, "what can you do", help, or anything not answerable from the data.

presentation (only used when intent is "data"):
- "table" — the user wants a list, ranking, breakdown, comparison, trend, or many records ("top 5", "list", "by region", "compare", "per month", "how many").
- "text" — the user wants details about ONE specific item or a short explanatory answer ("tell me about X", "details on order 123", "what's the status of…", "describe…").

Recent conversation (for follow-ups):
${historyText}

Connected data sources:
${sourceList}`,
    },
    { role: 'user', content: message },
  ];

  const startTime = new Date();
  const res = await llm.chat({ messages, temperature: 0, json: true });
  const endTime = new Date();

  let intent: Classification['intent'] = 'data';
  let presentation: Classification['presentation'] = 'table';
  try {
    const parsed = JSON.parse(res.text) as Partial<Classification>;
    if (parsed.intent === 'chat' || parsed.intent === 'data') intent = parsed.intent;
    if (parsed.presentation === 'table' || parsed.presentation === 'text') presentation = parsed.presentation;
  } catch {
    // Fall back to a data/table answer on unparseable output.
  }
  return { classification: { intent, presentation }, usage: res.usage, startTime, endTime };
}
