import type { TokenUsage } from '@ttsr/llm';
import type { MemoryTurn } from '../services/memory.js';
import { llm } from '../services/llm.js';

export interface CondenseResult {
  /** A fully self-contained question (references resolved from history). */
  standalone: string;
  rewritten: boolean;
  usage: TokenUsage | null;
  startTime: Date;
  endTime: Date;
}

/**
 * Rewrite a possibly-elliptical follow-up ("...and for last year?", "top 10
 * instead") into a standalone question using the conversation history. The rest
 * of the pipeline (routing, retrieval, generation) then works on a self-contained
 * question. No history → the question is returned unchanged.
 */
export async function condenseQuestion(
  history: MemoryTurn[],
  question: string,
): Promise<CondenseResult> {
  const startTime = new Date();
  if (history.length === 0) {
    return { standalone: question, rewritten: false, usage: null, startTime, endTime: startTime };
  }

  const convo = history.map((t, i) => `Q${i + 1}: ${t.question}\nA${i + 1}: ${t.summary}`).join('\n');
  const res = await llm.chat({
    messages: [
      {
        role: 'system',
        content: `Rewrite a follow-up question into a fully standalone question using the conversation history. Resolve pronouns and references such as "those", "that region", "instead", "same but for X". Resolve "that"/"those"/"it" to the MOST RECENT answer they could refer to — default to the immediately preceding turn unless the wording clearly points to an earlier one. Keep relative time expressions RELATIVE: never convert "today", "last month", "this year", "last quarter", "last week", or "last year" into a specific date, month, or year — leave them as the relative phrase. If the question is already standalone, return it unchanged. Output ONLY the rewritten question — no preamble, no quotes.`,
      },
      {
        role: 'user',
        content: `Conversation so far:\n${convo}\n\nFollow-up question: ${question}\n\nStandalone question:`,
      },
    ],
    temperature: 0,
  });

  const standalone = res.text.trim() || question;
  return {
    standalone,
    rewritten: standalone.toLowerCase() !== question.trim().toLowerCase(),
    usage: res.usage,
    startTime,
    endTime: new Date(),
  };
}
