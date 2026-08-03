import type { ColumnMeta, Row } from '@dataassistant/shared';
import type { TokenUsage } from '@dataassistant/llm';
import { llm } from '../services/llm.js';
import { buildChartSpecMessages } from './prompts.js';

export interface VisualizeResult {
  /** Vega-Lite spec as a JSON string, WITHOUT data (rows injected at render), or null. */
  spec: string | null;
  usage: TokenUsage | null;
  startTime: Date;
  endTime: Date;
}

/**
 * Generate a Vega-Lite chart spec for the result rows via the LLM. The spec is a
 * declarative JSON document — no code is ever executed — and is sanitised so it
 * can only ever visualise the provided rows (any external data reference is
 * stripped). Returns null on any problem; the caller falls back to the table.
 */
export async function generateChartSpec(
  question: string,
  columns: ColumnMeta[],
  rows: Row[],
): Promise<VisualizeResult> {
  const startTime = new Date();
  if (rows.length === 0 || columns.length === 0) {
    return { spec: null, usage: null, startTime, endTime: startTime };
  }
  const res = await llm.chat({
    messages: buildChartSpecMessages(question, columns, rows.slice(0, 12)),
    temperature: 0,
    json: true,
  });
  return { spec: sanitizeSpec(res.text), usage: res.usage, startTime, endTime: new Date() };
}

function sanitizeSpec(text: string): string | null {
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const spec = obj as Record<string, unknown>;
  // Must describe a chart (single mark or a composite view).
  if (!spec.mark && !spec.layer && !spec.facet && !spec.hconcat && !spec.vconcat && !spec.concat && !spec.repeat) {
    return null;
  }
  // Defense in depth: remove ANY data reference the model added, at every level.
  // We inject the result rows as inline data ourselves at render time, so the
  // chart can never load or point at anything else (no external URLs).
  stripData(spec);
  const json = JSON.stringify(spec);
  return json.length <= 20000 ? json : null;
}

function stripData(node: unknown): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) stripData(item);
    return;
  }
  const rec = node as Record<string, unknown>;
  delete rec.data;
  for (const key of Object.keys(rec)) stripData(rec[key]);
}
