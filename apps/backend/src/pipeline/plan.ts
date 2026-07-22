import type { LLMProvider, TokenUsage } from '@ttsr/llm';
import { z } from 'zod';

/**
 * Query planner. Given a question and ALL registered sources, the LLM decides
 * the minimal set of sources needed and how to combine them:
 *
 *  - one step  → single-source (the engine does all the work)
 *  - N steps   → federation: each step returns the shared join key + fields,
 *                the app joins on that key, then optionally groups/aggregates.
 *
 * This scales to any number of sources — the planner picks the subset, and the
 * join folds across however many steps it returns.
 */

const StepSchema = z.object({
  sourceId: z.string(),
  /** A focused sub-question answerable by this one source. */
  subQuestion: z.string(),
  /** Output columns this step must return (must include the join key). */
  outputColumns: z.array(z.string()).min(1),
});

const MeasureSchema = z.object({
  op: z.enum(['sum', 'avg', 'count', 'min', 'max']),
  /** Column (from the joined rows) to aggregate. */
  column: z.string(),
  /** Output name for the aggregate. */
  as: z.string(),
});

export const PlanSchema = z.object({
  /** 1 = single source; >1 = federated across sources. */
  steps: z.array(StepSchema).min(1).max(5),
  /** Field to join steps on (required when steps > 1), e.g. "sku". */
  joinKey: z.string().optional(),
  /** Post-join grouping dimension(s). */
  groupBy: z.array(z.string()).optional(),
  /** Post-join aggregates. */
  measures: z.array(MeasureSchema).optional(),
  orderBy: z.object({ column: z.string(), descending: z.boolean() }).optional(),
  limit: z.number().int().positive().optional(),
});
export type Plan = z.infer<typeof PlanSchema>;
export type PlanStep = z.infer<typeof StepSchema>;
export type PlanMeasure = z.infer<typeof MeasureSchema>;

export interface PlannerSource {
  id: string;
  name: string;
  engine: string;
  description: string;
}

export interface PlanResult {
  plan: Plan;
  usage: TokenUsage;
  startTime: Date;
  endTime: Date;
}

function buildPlanningMessages(question: string, sources: PlannerSource[]) {
  const list = sources
    .map((s) => `- id: "${s.id}" (${s.name}, ${s.engine}): ${s.description}`)
    .join('\n');
  return [
    {
      role: 'system' as const,
      content: `You are a query planner for a data assistant with multiple data sources. Decide the MINIMAL set of sources needed to answer a question, and how to combine them.

Return STRICT JSON:
{
  "steps": [ { "sourceId": "<id>", "subQuestion": "<question answerable by that ONE source>", "outputColumns": ["<col>", ...] } ],
  "joinKey": "<field>",            // required only when there is more than one step
  "groupBy": ["<col>", ...],       // optional post-join grouping
  "measures": [ { "op": "sum|avg|count|min|max", "column": "<joined col>", "as": "<name>" } ],
  "orderBy": { "column": "<name>", "descending": true },
  "limit": <number>
}

Rules:
- Attribute every concept/field in the question to the source whose "fields available" list actually contains it. A field that appears in only one source can ONLY be answered by that source. For example, if "brand" or "rating" exists only in the catalog source, a question about brands MUST use that source — never substitute a different field (like a product name) from another source.
- If ONE source can answer the whole question, return exactly one step (no joinKey/groupBy/measures needed) — the source's engine will do the aggregation itself.
- Use MULTIPLE steps only when the answer needs fields that live in DIFFERENT sources (a measure in one source, a dimension in another).
- The cross-source join key is "sku". EVERY step's outputColumns MUST include "sku" exactly (aliased as "sku"), and joinKey must be "sku". Do NOT use an internal id (like product_id) as the join key — it does not exist in the other source. If a source stores the measure against an internal id (e.g. sales stores revenue in order_items keyed by product_id), the sub-question MUST join within that source to produce "sku" (order_items → products → sku).
- CRITICAL — each step must return ONE row per "sku", with any arithmetic already computed INSIDE its sub-question. A measure column must be a single pre-computed numeric column that the step outputs; measures may ONLY reference a single output column name, NEVER an expression like "a * b". The app then joins on "sku" and re-aggregates the measures by groupBy.
- groupBy and measures[].column must be names that appear in the steps' outputColumns.

Worked example — "top 5 brands by revenue" (revenue is in the sales source, brand in the catalog source):
{
  "steps": [
    { "sourceId": "sales",   "subQuestion": "total revenue (sum of quantity * unit_price) per product sku", "outputColumns": ["sku", "revenue"] },
    { "sourceId": "catalog", "subQuestion": "the brand of each product by sku",                              "outputColumns": ["sku", "brand"] }
  ],
  "joinKey": "sku",
  "groupBy": ["brand"],
  "measures": [ { "op": "sum", "column": "revenue", "as": "total_revenue" } ],
  "orderBy": { "column": "total_revenue", "descending": true },
  "limit": 5
}

Choose the fewest sources and columns necessary. Output only the JSON.`,
    },
    {
      role: 'user' as const,
      content: `Question: ${question}\n\nAvailable sources:\n${list}\n\nReturn the plan JSON:`,
    },
  ];
}

/** Produce a validated plan, or throw so the caller can fall back to routing. */
export async function runPlanner(
  llm: LLMProvider,
  question: string,
  sources: PlannerSource[],
): Promise<PlanResult> {
  const startTime = new Date();
  const res = await llm.chat({ messages: buildPlanningMessages(question, sources), temperature: 0, json: true });
  const endTime = new Date();
  const parsed = PlanSchema.parse(JSON.parse(res.text));
  return { plan: parsed, usage: res.usage, startTime, endTime };
}
