import type { ChartSpec, ColumnMeta, PipelineStage, QueryResult, Row } from '@dataassistant/shared';

export type StageState = 'pending' | 'active' | 'done' | 'error';

/** The primary pipeline stages shown in the stepper (correction is inlined). */
export const DISPLAY_STAGES: PipelineStage[] = [
  'routing',
  'retrieval',
  'generation',
  'validation',
  'execution',
  'narration',
];

export const STAGE_LABELS: Record<PipelineStage, string> = {
  routing: 'Routing',
  retrieval: 'Retrieval',
  generation: 'Generating SQL',
  validation: 'Validating',
  execution: 'Running',
  correction: 'Self-correcting',
  narration: 'Summarising',
};

/** One question and its evolving answer as the stream arrives. */
export interface Turn {
  id: string;
  question: string;
  /** How this message is answered: 'chat' (conversational) or 'data' (queried). */
  kind?: 'data' | 'chat';
  /** How the answer is shown: 'table', 'text' explanation, or a 'chart'. */
  presentation?: 'table' | 'text' | 'chart';
  /** A file the user asked to download the result as. */
  download?: 'none' | 'csv' | 'excel';
  sourceName?: string;
  engine?: string;
  currency?: string;
  stageStates: Partial<Record<PipelineStage, StageState>>;
  sawCorrection: boolean;
  sql?: string;
  attempt: number;
  columns?: ColumnMeta[];
  rows?: Row[];
  rowCount?: number;
  chart?: ChartSpec | null;
  /** LLM-generated Vega-Lite spec (JSON string, no data) for any chart type. */
  vegaSpec?: string | null;
  /** True if the user's question asked for a chart (drives default display). */
  chartRequested: boolean;
  summary: string;
  cached: boolean;
  result?: QueryResult;
  error?: string;
  status: 'streaming' | 'done' | 'error';
}
