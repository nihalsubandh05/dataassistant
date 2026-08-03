import type { DataSourceRow, OrgChunkCandidate } from '@dataassistant/db';
import type { ChatMessage, TokenUsage } from '@dataassistant/llm';
import { llm } from '../services/llm.js';

export type ChartTypeChoice = 'bar' | 'line' | 'area' | 'pie' | 'auto';

/** One source to draw on, with the self-contained question to ask it. */
export interface PlanStep {
  sourceId: string;
  subQuestion: string;
}

/**
 * The planner's decision: intent, how to present the final answer, and a plan of
 * which source(s) to draw on — one grounded call over chunks retrieved across ALL
 * sources. Usually one step; multiple only when the answer combines facts that
 * live in different sources (then the results are synthesised into one answer).
 */
export interface QueryPlan {
  intent: 'data' | 'chat';
  presentation: 'table' | 'text' | 'chart';
  chartType: ChartTypeChoice;
  download: 'none' | 'csv' | 'excel';
  /** One step per source. Empty for chat. */
  steps: PlanStep[];
}

export interface PlanResult {
  plan: QueryPlan;
  usage: TokenUsage | null;
  startTime: Date;
  endTime: Date;
}

const MAX_STEPS = 3;

const SYSTEM = `You are the planner of a data assistant. In ONE step you decide (a) whether a message needs data, (b) how to present the final answer, and (c) a PLAN of which source(s) to draw on. Reply with JSON only:
{"intent":"data"|"chat","presentation":"table"|"text"|"chart","chartType":"bar"|"line"|"area"|"pie"|"auto","download":"none"|"csv"|"excel","steps":[{"sourceId":"<id>","subQuestion":"<self-contained question for that source>"}]}

intent — DEFAULT TO "data". Any message asking for information a source could hold — a fact, number, record, rule, or policy detail (HR leave, products, sales, reviews, customers, etc.) — is "data", even in the middle of an unrelated conversation. It is far worse to wrongly decline a real question than to attempt one. Only choose "chat" (then set steps to []) when the message CLEARLY matches one of these exceptions:
  • greetings, thanks, acknowledgements, small talk, or meta ("what can you do", "help");
  • a question answered ENTIRELY from the previous answer already shown to the user;
  • a request to CREATE, UPDATE, DELETE, DROP, INSERT, or otherwise MODIFY data — the assistant is strictly read-only;
  • gibberish, an empty message, or something too vague to be a real question;
  • a request to dump the ENTIRE database or "show me everything" at once (not a specific summary, metric, list, or table);
  • a topic clearly OUTSIDE the domain of EVERY source (e.g. flights or weather when the sources cover HR leave and e-commerce). If ANY source's domain could plausibly cover it — e.g. a leave / probation / policy question against an HR policy source — it is "data", NOT chat.

steps — THE KEY DECISION (default hard to ONE step):
- Use EXACTLY ONE step for any single question or ask — even if OTHER sources contain related-looking data. One source answers the vast majority of questions. Picking a second source "just in case" is WRONG and pollutes the answer.
- Use MULTIPLE steps ONLY when the user's message explicitly asks for TWO OR MORE DISTINCT things that live in DIFFERENT sources — usually joined by "and"/"also" (a fact from one source AND a separate fact from another). Each step gets a self-contained sub-question for that one source.
- If a single source can fully answer, you MUST use one step. When in doubt, use one step. Never exceed ${MAX_STEPS} steps; never list the same source twice.
- Judge each source by the actual content shown, not by matching words. Every sourceId MUST be exactly one of the provided ids.

presentation: for a single source, choose table/text/chart as fits (a document answer is always "text"). For a MULTI-source answer, the system composes prose — the planner's presentation is ignored there.
chartType: only meaningful for a "chart" presentation. download: "excel"/"csv" if the user asks for a file, else "none".`;

/**
 * Plan a question over the sources: intent + presentation + the 1..N steps to run,
 * grounded in the top chunks retrieved across every source.
 */
export async function planQuery(
  message: string,
  history: Array<{ question: string }>,
  candidates: OrgChunkCandidate[],
  sources: DataSourceRow[],
): Promise<PlanResult> {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const grouped = new Map<string, OrgChunkCandidate[]>();
  for (const c of candidates) {
    const arr = grouped.get(c.sourceId) ?? [];
    if (arr.length < 4) arr.push(c);
    grouped.set(c.sourceId, arr);
  }
  const evidence = sources
    .map((s) => {
      const cs = grouped.get(s.id) ?? [];
      const lines =
        cs.map((c) => `    • ${c.label} (${c.kind}): ${c.content.replace(/\s+/g, ' ').slice(0, 160)}`).join('\n') ||
        '    (no closely matching content)';
      return `- id: "${s.id}"  ${s.name} [${s.engine}]${s.description ? ` — ${s.description}` : ''}\n${lines}`;
    })
    .join('\n');
  const historyText = history.slice(-4).map((h) => `- ${h.question}`).join('\n') || '(none)';

  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM },
    {
      role: 'user',
      content: `Recent conversation (for follow-ups):\n${historyText}\n\nConnected sources and their most relevant indexed content for this question:\n${evidence}\n\nUser message: ${message}\n\nReturn JSON:`,
    },
  ];

  const startTime = new Date();
  const res = await llm.chat({ messages, temperature: 0, json: true });
  const endTime = new Date();

  const plan: QueryPlan = {
    intent: 'data',
    presentation: 'table',
    chartType: 'auto',
    download: 'none',
    steps: [],
  };
  try {
    const p = JSON.parse(res.text) as Partial<QueryPlan> & { steps?: Array<Partial<PlanStep>> };
    if (p.intent === 'chat' || p.intent === 'data') plan.intent = p.intent;
    if (p.presentation && ['table', 'text', 'chart'].includes(p.presentation)) plan.presentation = p.presentation;
    if (p.chartType && ['bar', 'line', 'area', 'pie', 'auto'].includes(p.chartType)) plan.chartType = p.chartType;
    if (p.download && ['none', 'csv', 'excel'].includes(p.download)) plan.download = p.download;
    if (Array.isArray(p.steps)) {
      const seen = new Set<string>();
      for (const st of p.steps) {
        if (!st || typeof st.sourceId !== 'string' || !byId.has(st.sourceId) || seen.has(st.sourceId)) continue;
        seen.add(st.sourceId);
        plan.steps.push({ sourceId: st.sourceId, subQuestion: (st.subQuestion || message).trim() });
        if (plan.steps.length >= MAX_STEPS) break;
      }
    }
  } catch {
    /* fall through to fallback below */
  }

  if (plan.intent === 'chat') {
    plan.steps = [];
    return { plan, usage: res.usage, startTime, endTime };
  }

  // A data question must have at least one runnable step: fall back to the nearest
  // retrieved candidate's source (or the first source).
  if (plan.steps.length === 0) {
    const sid = candidates.find((c) => byId.has(c.sourceId))?.sourceId ?? sources[0]?.id;
    if (sid) plan.steps.push({ sourceId: sid, subQuestion: message });
  }

  // Presentation rules: multi-source answers are composed prose; a lone document
  // answer is prose too.
  if (plan.steps.length > 1) plan.presentation = 'text';
  else if (plan.steps.length === 1 && byId.get(plan.steps[0]!.sourceId)?.engine === 'documents') {
    plan.presentation = 'text';
  }

  return { plan, usage: res.usage, startTime, endTime };
}
