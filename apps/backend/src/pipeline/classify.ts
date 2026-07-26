import type { DataSourceRow } from '@ttsr/db';
import type { ChatMessage, TokenUsage } from '@ttsr/llm';
import { llm } from '../services/llm.js';

export type ChartTypeChoice = 'bar' | 'line' | 'area' | 'pie' | 'auto';

export interface Classification {
  /** 'data' → query a source; 'chat' → answer conversationally. */
  intent: 'data' | 'chat';
  /** How to present a data answer: table, prose text, or a chart. */
  presentation: 'table' | 'text' | 'chart';
  /** When presentation is 'chart', the chart type to use ('auto' = system picks). */
  chartType: ChartTypeChoice;
  /** A file the user asked to download the result as. */
  download: 'none' | 'csv' | 'excel';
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
    return {
      classification: { intent: 'chat', presentation: 'text', chartType: 'auto', download: 'none' },
      usage: null,
      startTime: now,
      endTime: now,
    };
  }

  const sourceList = sources
    .map((s) => `- ${s.name}${s.description ? `: ${s.description}` : ''}`)
    .join('\n');
  const historyText = history.slice(-4).map((h) => `- ${h.question}`).join('\n') || '(none)';

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: `You route a user's message to a data assistant. Reply with JSON only:
{"intent":"data"|"chat","presentation":"table"|"text"|"chart","chartType":"bar"|"line"|"area"|"pie"|"auto","download":"none"|"csv"|"excel"}

intent:
- "data" — answering requires querying the connected data sources below (facts, numbers, records, lookups NOT already shown).
- "chat" — conversational: greetings, thanks, small talk, "what can you do", help; OR a question that explains, justifies, or reasons about the result JUST given ("why is X higher than Y", "how is X ranked 4th", "explain that", "what does this mean") — that is answered from the previous answer's data, not a new query.

presentation (only used when intent is "data"):
- "chart" — the user asks for a chart / graph / plot / visualization / "visualize" / "show me a … chart", OR a visual is clearly the best way to answer a comparison/trend/breakdown they asked to "show".
- "text" — the user wants details about ONE specific item or a short explanatory answer ("tell me about X", "details on order 123", "describe…").
- "table" — otherwise (lists, rankings, breakdowns, "how many", raw records).

chartType (only meaningful when presentation is "chart"):
- "bar" — comparisons/rankings across categories ("top 5 by revenue", "sales by region").
- "line" or "area" — trends over time ("monthly revenue", "over the last year").
- "pie" — parts of a whole with few categories ("share by category").
- "auto" — a chart is wanted but the best type isn't specified; let the system choose.
- If the user names a type explicitly ("bar chart", "line graph", "pie chart"), use it. Otherwise "auto".

download:
- "excel" — the user asks for Excel / xlsx / a spreadsheet ("give me excel", "as an excel file").
- "csv" — the user asks for CSV or a downloadable file/export without saying Excel.
- "none" — no file was requested.
(download and chart are independent: a user can ask for "an excel of the top 5" → presentation table + download excel.)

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
  let chartType: ChartTypeChoice = 'auto';
  let download: Classification['download'] = 'none';
  try {
    const parsed = JSON.parse(res.text) as Partial<Classification>;
    if (parsed.intent === 'chat' || parsed.intent === 'data') intent = parsed.intent;
    if (parsed.presentation && ['table', 'text', 'chart'].includes(parsed.presentation)) {
      presentation = parsed.presentation;
    }
    if (parsed.chartType && ['bar', 'line', 'area', 'pie', 'auto'].includes(parsed.chartType)) {
      chartType = parsed.chartType;
    }
    if (parsed.download && ['none', 'csv', 'excel'].includes(parsed.download)) {
      download = parsed.download;
    }
  } catch {
    // Fall back to a data/table answer on unparseable output.
  }
  return { classification: { intent, presentation, chartType, download }, usage: res.usage, startTime, endTime };
}
