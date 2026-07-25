import type { DataSourceRow } from '@ttsr/db';
import type { ChatMessage } from '@ttsr/llm';
import { narrate, type NarrateOutput } from './narrate.js';

/**
 * Answer a conversational (non-data) message. No SQL — just a friendly reply
 * that knows what sources are connected and can guide the user. It must never
 * invent data or figures about the user's records; real questions go through
 * the query pipeline.
 */
export async function answerChat(
  message: string,
  history: Array<{ question: string; summary?: string }>,
  sources: DataSourceRow[],
  onDelta: (delta: string) => void,
): Promise<NarrateOutput> {
  const sourceList = sources.length
    ? sources.map((s) => `- ${s.name}${s.description ? `: ${s.description}` : ''}`).join('\n')
    : '(no data sources are connected yet)';

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: `You are Data Assistant — a friendly assistant that answers questions about the user's connected data in plain English.

Be concise, warm, and helpful. Guidelines:
- If asked what you can do or for help: explain that you answer questions about their connected data in plain English, and suggest 2–3 concrete example questions grounded in the sources below.
- If no data sources are connected, say so plainly and suggest an admin connect one in Settings.
- Never invent data, numbers, names, or facts about their records. You are chatting and guiding here — actual data questions are answered by querying the sources, not by you.
- Keep replies short (1–4 sentences) unless the user asks for more.

Connected data sources:
${sourceList}`,
    },
    ...history.slice(-4).flatMap((h): ChatMessage[] =>
      h.summary
        ? [
            { role: 'user', content: h.question },
            { role: 'assistant', content: h.summary },
          ]
        : [{ role: 'user', content: h.question }],
    ),
    { role: 'user', content: message },
  ];

  return narrate(messages, onDelta);
}
