import type { TokenUsage } from '@dataassistant/llm';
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
        content: `You rewrite a message into a standalone question ONLY when it cannot be understood on its own. Otherwise return it COMPLETELY UNCHANGED.

Return the message UNCHANGED (do not add any context from earlier turns) if it is:
- a greeting, thanks, acknowledgement, or small talk ("hi", "thanks", "ok", "cool", "that's all");
- a command or statement not asking to look something up ("delete all orders", "reset", "stop");
- already a complete, self-contained question — EVEN IF the conversation was about a different topic. A new topic is NOT a follow-up (e.g. after questions about products, "how many reviews do we have?" is standalone — return it unchanged).

Rewrite ONLY when the message truly depends on earlier turns to be understood:
- a pronoun/demonstrative referring to a prior result: "that", "those", "it", "the same";
- an ellipsis/continuation: "and for last year?", "just the top 3", "by region instead", "what about X?".
When you do rewrite:
- Resolve the reference to the turn the user points at. If they NAME the topic ("go back to revenue", "the revenue total"), use THAT topic — otherwise the most recent relevant turn.
- When the reference points at a prior RESULT SET ("those", "them", "just those", "the same ones", "of these"), carry forward ALL constraints from that turn — time ranges, regions, categories, channels, statuses, and any other filters — into the standalone question. (e.g. after "orders in the last 90 days", "what's the revenue for just those?" → "total revenue for orders in the last 90 days".)
- Keep relative time expressions RELATIVE — never convert "today / last month / this year / last quarter / last week / last year" into a specific date, month, or year.
- Do not add filters, entities, or context the user did not imply — but a reference to a prior result set (above) DOES imply carrying that turn's filters.

Output ONLY the resulting question — no preamble, no quotes.`,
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
