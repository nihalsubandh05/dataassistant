import { getOrgLlm, listDataSources, listMetrics, searchDocumentChunks, searchOrgChunks, type DataSourceRow, type MetricRow } from '@dataassistant/db';
import { sumUsage, type TokenUsage } from '@dataassistant/llm';
import {
  QueryResultSchema,
  type ColumnMeta,
  type PipelineStage,
  type QueryResult,
  type Row,
  type Timings,
} from '@dataassistant/shared';
import { config } from '../config.js';
import { getEngine, type Engine } from '../engines/index.js';
import { logger } from '../logger.js';
import { observability, type TraceHandle } from '../observability/langfuse.js';
import { getCachedResult, setCachedResult } from '../services/cache.js';
import { llm, useOrgLlm } from '../services/llm.js';
import { appendTurn, getHistory } from '../services/memory.js';
import { appPool } from '../services/sources.js';
import { questionHash } from '../util/hash.js';
import { answerChat } from './chat.js';
import { planQuery, type ChartTypeChoice } from './decide.js';
import { suggestChart } from './chart.js';
import { generateChartSpec } from './visualize.js';
import { condenseQuestion } from './condense.js';
import { generateQuery } from './generate.js';
import { governor, GovernorError } from './governor.js';
import { narrate } from './narrate.js';
import { buildDocumentAnswerMessages, buildNarrationMessages, buildSynthesisMessages } from './prompts.js';
import { rerankChunks } from './rerank.js';
import { retrieveSchema } from './retrieve.js';
import { applyRowSecurity, RowSecurityError } from './rowSecurity.js';
import { sanitizeRowsForNarration } from './sanitize.js';
import { PipelineError, type Emit } from './types.js';

export interface RunPipelineOptions {
  question: string;
  /** Organization whose data sources may be used (tenant isolation). */
  orgId: string;
  forcedSourceId?: string;
  sessionId?: string;
  /** True for a non-admin member — applies each source's governed access scope. */
  restricted?: boolean;
  /** The member's row-security attributes (e.g. {region:'East'}), for row-level policies. */
  userAttributes?: Record<string, string>;
  /** Skip the query cache (accuracy runs must exercise fresh generation). */
  bypassCache?: boolean;
  emit: Emit;
}

interface SourceExecResult {
  rows: Row[];
  columns: ColumnMeta[];
  display: string;
  attempts: number;
}

const SQL_ENGINES = new Set(['postgres', 'sqlite']);

/**
 * Enforce a source's row-level security policy on a validated query for a
 * restricted member: rewrite it so every governed table is filtered to the
 * member's attribute. Only for SQL engines; a policy denial fails fast as a
 * validation-stage error (audited as blocked). Returns the query unchanged when
 * there's nothing to enforce.
 */
function enforceRowSecurity(
  source: DataSourceRow,
  engine: Engine,
  query: string,
  opts: RunPipelineOptions,
): string {
  const rules = source.accessScope?.rowRules;
  if (!opts.restricted || !rules?.length || !SQL_ENGINES.has(engine.kind)) return query;
  try {
    return applyRowSecurity(query, rules, opts.userAttributes ?? {});
  } catch (err) {
    if (err instanceof RowSecurityError) throw new PipelineError(err.message, 'validation');
    throw err;
  }
}

/** Render admin-defined metrics as authoritative definitions for the generator. */
function formatMetrics(metrics: MetricRow[]): string {
  if (metrics.length === 0) return '';
  const lines = metrics
    .map((m) => `- ${m.name}${m.description ? ` — ${m.description}` : ''}: ${m.definition}`)
    .join('\n');
  return `Defined metrics (authoritative). When the question refers to any of these by name or meaning, compute it EXACTLY as defined — the same tables, joins, and filters — and never improvise a different formula:\n${lines}`;
}

export async function runPipeline(opts: RunPipelineOptions): Promise<QueryResult> {
  const { question, forcedSourceId, emit } = opts;

  const trace = observability.startTrace({
    name: 'ask',
    input: { question, forcedSourceId: forcedSourceId ?? null },
    ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
    metadata: { chatModel: llm.chatModel, embeddingModel: llm.embeddingModel },
  });

  const timings: Timings = {};
  const usageParts: TokenUsage[] = [];

  // Bring-your-own-LLM: if this org configured a chat model, route chat to it for
  // the rest of this request (embeddings stay on the instance model). Reset each
  // request so a prior override never leaks in.
  const orgLlm = await getOrgLlm(appPool, opts.orgId).catch(() => null);
  useOrgLlm(
    orgLlm?.enabled && orgLlm.apiKey && orgLlm.chatModel
      ? { apiKey: orgLlm.apiKey, chatModel: orgLlm.chatModel, ...(orgLlm.baseUrl ? { baseURL: orgLlm.baseUrl } : {}) }
      : undefined,
  );

  async function stage<T>(
    name: PipelineStage,
    fn: (span: ReturnType<TraceHandle['span']>) => Promise<{ value: T; detail?: string; output?: unknown }>,
  ): Promise<T> {
    emit({ type: 'stage', stage: name, status: 'start' });
    const span = trace.span(name);
    const started = Date.now();
    try {
      const { value, detail, output } = await fn(span);
      timings[name] = (timings[name] ?? 0) + (Date.now() - started);
      span.end({ ...(output !== undefined ? { output } : {}) });
      emit({ type: 'stage', stage: name, status: 'end', ...(detail ? { detail } : {}) });
      return value;
    } catch (err) {
      timings[name] = (timings[name] ?? 0) + (Date.now() - started);
      span.end({ error: (err as Error).message });
      emit({ type: 'stage', stage: name, status: 'end', detail: 'error' });
      throw err;
    }
  }

  /**
   * Run retrieve → generate → validate → execute (with self-correction) for the
   * routed source.
   */
  async function executeForSource(
    source: DataSourceRow,
    engine: Engine,
    subQuestion: string,
    precomputedEmbedding: number[] | undefined,
    requiredColumns?: string[],
  ): Promise<SourceExecResult> {
    let embedding = precomputedEmbedding;
    if (!embedding) {
      const e = await llm.embed([subQuestion]);
      usageParts.push(e.usage);
      embedding = e.vectors[0];
      if (!embedding) throw new PipelineError('Failed to embed sub-question.', 'retrieval');
    }

    const chunks = await stage('retrieval', async () => {
      // Retrieve wide (candidates) by vector similarity...
      const candidates = await retrieveSchema(
        appPool,
        source.id,
        embedding!,
        config.pipeline.retrievalCandidates,
      );
      // ...then rerank down to top-k with an LLM reranker (if enabled + needed).
      let finalChunks = candidates.slice(0, config.pipeline.retrievalTopK);
      let reranked = false;
      if (config.pipeline.rerankEnabled && candidates.length > config.pipeline.retrievalTopK) {
        const rr = await rerankChunks(subQuestion, candidates, config.pipeline.retrievalTopK);
        finalChunks = rr.chunks;
        reranked = rr.usage !== null;
        if (rr.usage) {
          usageParts.push(rr.usage);
          trace.recordGeneration({
            name: `rerank:${source.id}`,
            model: llm.chatModel,
            input: { candidates: candidates.map((c) => c.tableName) },
            output: { ranked: finalChunks.map((c) => c.tableName) },
            usage: rr.usage,
            startTime: rr.startTime,
            endTime: rr.endTime,
          });
        }
      }
      const word = engine.entityNoun;
      const detail = reranked
        ? `${source.name}: reranked ${candidates.length}→${finalChunks.length} ${word}s`
        : `${source.name}: ${finalChunks.length} ${word}${finalChunks.length === 1 ? '' : 's'}`;
      return {
        value: finalChunks,
        detail,
        output: { reranked, chunks: finalChunks.map((c) => ({ entity: c.tableName, distance: Number(c.distance.toFixed(4)) })) },
      };
    });
    if (chunks.length === 0) {
      throw new PipelineError(`Source "${source.id}" has no indexed schema. Run re-index.`, 'retrieval');
    }

    const baseContext = engine.formatSchemaContext(chunks);
    const notes = source.instructions
      ? `Administrator notes about this data source (use for interpretation, not as SQL):\n${source.instructions}`
      : '';
    const metrics = await listMetrics(appPool, source.id);
    const schemaContext = [notes, formatMetrics(metrics), baseContext].filter(Boolean).join('\n\n');
    // Governed access scope: for a non-admin member, narrow the table allowlist
    // and collect denied columns from the source's published scope. Enforced in
    // the validator, before any query executes.
    let allowlist = await engine.getAllowlist();
    let deniedColumns: Set<string> | undefined;
    if (opts.restricted && source.accessScope) {
      const scope = source.accessScope;
      if (scope.tables && scope.tables.length > 0) {
        const allowed = new Set(scope.tables.map((t) => t.toLowerCase()));
        allowlist = new Set([...allowlist].filter((t) => allowed.has(t)));
      }
      if (scope.deniedColumns && scope.deniedColumns.length > 0) {
        deniedColumns = new Set(scope.deniedColumns.map((c) => c.toLowerCase()));
      }
    }
    const maxRetries = config.pipeline.selfCorrectMaxRetries;
    const askText = requiredColumns
      ? `${subQuestion}\n\nReturn exactly these output columns, aliased exactly as: ${requiredColumns.join(', ')}.`
      : subQuestion;

    let modelQuery = '';
    let lastError = '';
    let attempt = 0;

    for (attempt = 1; attempt <= maxRetries + 1; attempt++) {
      const isRetry = attempt > 1;
      const genStage: PipelineStage = isRetry ? 'correction' : 'generation';

      modelQuery = await stage(genStage, async () => {
        const messages = isRetry
          ? engine.buildCorrectionMessages(askText, schemaContext, modelQuery, lastError, config.pipeline.maxRowLimit)
          : engine.buildGenerationMessages(askText, schemaContext, config.pipeline.maxRowLimit);
        const gen = await generateQuery(messages);
        usageParts.push(gen.usage);
        trace.recordGeneration({
          name: `${genStage}-query:${source.id}`,
          model: gen.model,
          input: messages,
          output: gen.query,
          usage: gen.usage,
          startTime: gen.startTime,
          endTime: gen.endTime,
          metadata: { attempt, engine: engine.kind, source: source.id },
        });
        emit({ type: 'sql', sql: gen.query, attempt });
        return { value: gen.query, output: { query: gen.query, attempt } };
      });

      const validation = await stage('validation', async () => {
        const v = engine.validate(modelQuery, allowlist, config.pipeline.maxRowLimit, deniedColumns);
        return {
          value: v,
          detail: v.ok ? (v.cappedApplied ? 'passed (capped)' : 'passed') : 'rejected',
          output: v.ok ? { executedQuery: v.display, referenced: v.referenced } : { rejected: v.reason },
        };
      });
      if (!validation.ok) {
        // An access-scope denial is a governance decision, not a fixable query
        // error — fail fast and clearly instead of self-correcting around it.
        if (validation.code === 'scope') {
          throw new PipelineError(validation.reason, 'validation');
        }
        lastError = `Query rejected by the safety validator: ${validation.reason}`;
        if (attempt <= maxRetries) continue;
        throw new PipelineError(validation.reason, 'validation');
      }

      // Pre-execution cost gate: ask the planner what this query would cost
      // (EXPLAIN, no execution) and refuse pathological plans before they touch
      // the target DB — steering self-correction toward a cheaper query.
      if (config.pipeline.maxQueryCost > 0 && engine.estimateCost) {
        const est = await engine.estimateCost(validation.query);
        if (est && est.totalCost > config.pipeline.maxQueryCost) {
          lastError =
            `This query is estimated to be too expensive (planner cost ${Math.round(est.totalCost).toLocaleString()} exceeds the budget of ${config.pipeline.maxQueryCost.toLocaleString()}). ` +
            'Rewrite it to be cheaper: filter on a primary/foreign key or indexed column, avoid scanning large tables, avoid leading-wildcard LIKE, and aggregate instead of returning many rows.';
          logger.warn({ sourceId: source.id, totalCost: est.totalCost, planRows: est.planRows }, 'query rejected: too expensive');
          if (attempt <= maxRetries) continue;
          throw new PipelineError(
            'The query needed to answer this would be too expensive to run on this data source. Try asking something more specific.',
            'validation',
          );
        }
      }

      // Row-level security: for a member, rewrite the validated query so every
      // governed table is filtered to their attribute (fail-closed). SQL engines
      // only. A denial is a governance decision — thrown here, outside the
      // self-correct loop, so it fails fast instead of triggering a retry.
      const executable = enforceRowSecurity(source, engine, validation.query, opts);

      try {
        const result = await stage('execution', async () => {
          // Every connector's execution goes through the governor: per-source
          // concurrency + rate caps, a deadline, and a result-size backstop.
          const r = await governor.run(source.id, () => engine.execute(executable));
          return { value: r, detail: `${source.name}: ${r.rowCount} rows`, output: { rowCount: r.rowCount } };
        });
        return { rows: result.rows, columns: result.columns, display: validation.display, attempts: attempt };
      } catch (err) {
        // Overload/deadline is a load issue, not a bad query — don't self-correct.
        if (err instanceof GovernorError) {
          throw new PipelineError(err.message, 'execution');
        }
        lastError = (err as Error).message;
        if (attempt <= maxRetries) continue;
        throw new PipelineError(`Query failed after ${attempt} attempts: ${lastError}`, 'execution');
      }
    }
    throw new PipelineError('Query could not be executed.', 'execution');
  }

  /**
   * Run ONE plan step against its source and return its result as text, ready to
   * feed the multi-source synthesiser. Structured sources return rows; document
   * sources return the relevant passages.
   */
  async function runStep(
    source: DataSourceRow,
    subQuestion: string,
  ): Promise<{ source: DataSourceRow; content: string; display: string }> {
    if (source.engine === 'documents') {
      const emb = await llm.embed([subQuestion]);
      usageParts.push(emb.usage);
      const vec = emb.vectors[0] ?? [];
      const passages = vec.length
        ? await searchDocumentChunks(appPool, source.id, vec, config.pipeline.retrievalTopK)
        : [];
      const content = passages.length
        ? passages.map((p, i) => `[Passage ${i + 1}]\n${p.content}`).join('\n\n')
        : '(no matching passages found)';
      return { source, content, display: `${passages.length} passages` };
    }
    const engine = getEngine(source);
    const exec = await executeForSource(source, engine, subQuestion, undefined);
    const { rows: sanitized, truncated } = sanitizeRowsForNarration(exec.rows);
    const content = exec.rows.length
      ? `columns: ${exec.columns.map((c) => c.name).join(', ')}\nrows${truncated ? ` (first ${sanitized.length} of ${exec.rows.length})` : ''}: ${JSON.stringify(sanitized)}`
      : '(no rows returned)';
    return { source, content, display: exec.display };
  }

  try {
    // ---- FRONT: plan the query over the sources -----------------------------
    // Condense → embed → retrieve across ALL sources → ONE grounded planner call
    // decides intent, presentation, and which source(s) to draw on (1..N steps).
    const history = await getHistory(opts.sessionId);
    const allSources = await listDataSources(appPool, opts.orgId);
    // Per-source visibility: a non-admin member never sees, routes to, or queries
    // an 'admins'-only source. Enforced here (source list) and on the candidates.
    const orgSources = opts.restricted ? allSources.filter((s) => s.visibility !== 'admins') : allSources;
    const visibleSourceIds = new Set(orgSources.map((s) => s.id));
    let isChat: boolean;
    let presentation: 'table' | 'text' | 'chart';
    let download: 'none' | 'csv' | 'excel';
    let requestedChartType: ChartTypeChoice;
    let standalone = question;
    let embedding: number[] = [];
    let plannedSteps: Array<{ source: DataSourceRow; subQuestion: string }> = [];

    if (orgSources.length === 0) {
      // Nothing is connected — there's nothing to query, so answer conversationally.
      isChat = true;
      presentation = 'text';
      download = 'none';
      requestedChartType = 'auto';
    } else {
      const decision = await stage('routing', async () => {
        const condensed = await condenseQuestion(history, question);
        standalone = condensed.standalone;
        if (condensed.usage) {
          usageParts.push(condensed.usage);
          trace.recordGeneration({ name: 'condense-question', model: llm.chatModel, input: { question }, output: standalone, usage: condensed.usage, startTime: condensed.startTime, endTime: condensed.endTime });
        }
        const embStart = new Date();
        const emb = await llm.embed([standalone]);
        embedding = emb.vectors[0] ?? [];
        usageParts.push(emb.usage);
        trace.recordGeneration({ name: 'embed-question', model: emb.model, input: standalone, output: { dimensions: embedding.length }, usage: emb.usage, startTime: embStart, endTime: new Date() });
        if (embedding.length === 0) throw new PipelineError('Failed to embed the question.', 'routing');
        const allCandidates = await searchOrgChunks(appPool, opts.orgId, embedding, config.pipeline.routerCandidates);
        const candidates = opts.restricted
          ? allCandidates.filter((c) => visibleSourceIds.has(c.sourceId))
          : allCandidates;
        const planned = await planQuery(standalone, history, candidates, orgSources);
        if (planned.usage) {
          usageParts.push(planned.usage);
          trace.recordGeneration({ name: 'plan-query', model: llm.chatModel, input: { question: standalone, candidates: candidates.length }, output: planned.plan, usage: planned.usage, startTime: planned.startTime, endTime: planned.endTime });
        }
        const steps = planned.plan.steps
          .map((st) => ({ source: orgSources.find((s) => s.id === st.sourceId), subQuestion: st.subQuestion }))
          .filter((x): x is { source: DataSourceRow; subQuestion: string } => Boolean(x.source));
        return {
          value: { plan: planned.plan, steps },
          detail: planned.plan.intent === 'chat' ? 'chat' : steps.map((x) => x.source.name).join(' + ') || 'unknown',
          output: { intent: planned.plan.intent, steps: steps.map((x) => x.source.id) },
        };
      });
      const plan = decision.plan;
      if (forcedSourceId) {
        // Caller pinned a source (evals, or "ask this source"): honour it as a
        // single step, but keep the decided presentation/download.
        const forced = orgSources.find((s) => s.id === forcedSourceId);
        if (!forced) throw new PipelineError(`Unknown data source: "${forcedSourceId}"`, 'routing');
        isChat = false;
        plannedSteps = [{ source: forced, subQuestion: standalone }];
        presentation = forced.engine === 'documents' ? 'text' : plan.intent === 'data' ? plan.presentation : 'table';
        download = plan.download;
        requestedChartType = plan.chartType;
      } else {
        isChat = plan.intent === 'chat';
        presentation = isChat ? 'text' : plan.presentation;
        download = isChat ? 'none' : plan.download;
        requestedChartType = plan.chartType;
        if (!isChat) plannedSteps = decision.steps;
      }
    }
    const chartRequested = presentation === 'chart';
    // Narration is table-style for both table and chart answers (a chart is shown).
    const narrationPresentation = presentation === 'text' ? 'text' : 'table';
    const multiSource = plannedSteps.length > 1;
    emit({ type: 'mode', kind: isChat ? 'chat' : 'data', presentation, download });
    if (plannedSteps.length > 0) {
      emit({
        type: 'route',
        sourceId: plannedSteps.map((x) => x.source.id).join('+'),
        sourceName: plannedSteps.map((x) => x.source.name).join(' + '),
        engine: multiSource ? 'multi' : plannedSteps[0]!.source.engine,
      });
    }

    // ---- CHAT: answer conversationally, no SQL ----------------------------
    if (isChat) {
      const chatOut = await answerChat(question, history, orgSources, (delta) =>
        emit({ type: 'narration', delta }),
      );
      usageParts.push(chatOut.usage);
      trace.recordGeneration({
        name: 'chat-reply',
        model: chatOut.model,
        input: question,
        output: chatOut.text,
        usage: chatOut.usage,
        startTime: chatOut.startTime,
        endTime: chatOut.endTime,
      });
      const usage = sumUsage(usageParts);
      const result: QueryResult = {
        question,
        kind: 'chat',
        presentation: 'text',
        download: 'none',
        sourceId: '',
        sourceName: '',
        engine: '',
        currency: '',
        sql: '',
        columns: [],
        rows: [],
        rowCount: 0,
        summary: chatOut.text,
        chart: null,
        chartRequested: false,
        cached: false,
        attempts: 1,
        timings,
        usage,
        traceId: trace.id,
        traceUrl: trace.url,
      };
      emit({ type: 'result', result });
      await appendTurn(opts.sessionId, { question, summary: chatOut.text, sourceId: '' });
      trace.end({ kind: 'chat', costUsd: usage.estimatedCostUsd });
      logger.info({ kind: 'chat' }, 'answered conversationally');
      return result;
    }

    // The planner above selected the source(s) for a data question.
    if (plannedSteps.length === 0) {
      throw new PipelineError('No data source could be selected for this question.', 'routing');
    }
    const primary = plannedSteps[0]!.source;
    const cacheSourceKey = multiSource ? plannedSteps.map((x) => x.source.id).join('+') : primary.id;
    // Cache + retrieval key on the standalone (resolved) question.
    const cacheKey = questionHash(cacheSourceKey, standalone);

    // ---- CACHE ------------------------------------------------------------
    // Skip the cache for scope-restricted (member) requests so a member can
    // never be served an unrestricted user's cached result. (The cache is keyed
    // on source+question, not on the caller's access scope.)
    if (config.pipeline.cacheEnabled && !opts.restricted && !opts.bypassCache) {
      const cached = await getCachedResult(cacheSourceKey, cacheKey);
      if (cached) {
        const parsed = QueryResultSchema.safeParse(cached);
        if (parsed.success) {
          // Report THIS request's real incremental cost (condense + embed + plan
          // that ran before the cache lookup), not the cached original cost — else
          // every re-ask is billed the full cost against the org's daily cost cap.
          const result: QueryResult = { ...parsed.data, kind: 'data', presentation, download, chartRequested, cached: true, usage: sumUsage(usageParts), traceId: trace.id, traceUrl: trace.url };
          emit({ type: 'rows', columns: result.columns, rows: result.rows, rowCount: result.rowCount, chart: result.chart, chartRequested: result.chartRequested });
          emit({ type: 'narration', delta: result.summary });
          emit({ type: 'result', result });
          await appendTurn(opts.sessionId, {
            question,
            summary: result.summary,
            sourceId: result.sourceId,
            columns: result.columns.map((c) => c.name),
            rows: result.rows,
          });
          trace.end({ cached: true, rowCount: result.rowCount });
          logger.info({ cacheSourceKey }, 'cache hit');
          return result;
        }
      }
    }

    // ---- MULTI-SOURCE (synthesis over several sources) --------------------
    if (multiSource) {
      const outcomes: Array<{ source: DataSourceRow; content: string; display: string }> = [];
      for (const step of plannedSteps) outcomes.push(await runStep(step.source, step.subQuestion));

      const summary = await stage('narration', async () => {
        const messages = buildSynthesisMessages(
          standalone,
          outcomes.map((o) => ({ sourceName: o.source.name, engine: o.source.engine, content: o.content })),
        );
        const out = await narrate(messages, (delta) => emit({ type: 'narration', delta }));
        usageParts.push(out.usage);
        trace.recordGeneration({ name: 'synthesis', model: out.model, input: messages, output: out.text, usage: out.usage, startTime: out.startTime, endTime: out.endTime });
        return { value: out.text, output: { summary: out.text } };
      });

      const usage = sumUsage(usageParts);
      const result: QueryResult = {
        question,
        kind: 'data',
        presentation: 'text',
        download: 'none',
        sourceId: cacheSourceKey,
        sourceName: plannedSteps.map((x) => x.source.name).join(' + '),
        engine: 'multi',
        currency: primary.currency,
        sql: JSON.stringify(outcomes.map((o) => ({ source: o.source.id, query: o.display })), null, 2),
        columns: [],
        rows: [],
        rowCount: 0,
        summary,
        chart: null,
        chartRequested: false,
        cached: false,
        attempts: 1,
        timings,
        usage,
        traceId: trace.id,
        traceUrl: trace.url,
      };
      emit({ type: 'rows', columns: [], rows: [], rowCount: 0, chart: null, chartRequested: false });
      emit({ type: 'result', result });
      await appendTurn(opts.sessionId, { question, summary, sourceId: result.sourceId, columns: [], rows: [] });
      if (config.pipeline.cacheEnabled && !opts.restricted && !opts.bypassCache) {
        await setCachedResult(cacheSourceKey, cacheKey, result, config.pipeline.cacheTtlSeconds).catch((err) =>
          logger.warn({ err }, 'failed to write multi-source cache'),
        );
      }
      trace.end({ multiSource: true, sources: plannedSteps.length, costUsd: usage.estimatedCostUsd });
      logger.info({ sources: plannedSteps.map((x) => x.source.id), costUsd: usage.estimatedCostUsd }, 'multi-source answered');
      return result;
    }

    // ---- DOCUMENT Q&A (retrieval over passages, not a query) --------------
    if (primary.engine === 'documents') {
      const passages = await stage('retrieval', async () => {
        const found = await searchDocumentChunks(appPool, primary.id, embedding, config.pipeline.retrievalTopK);
        if (found.length === 0) {
          throw new PipelineError('This document has no indexed text. Try re-uploading it.', 'retrieval');
        }
        return { value: found, detail: `${found.length} passages`, output: { passages: found.length } };
      });
      const answer = await stage('narration', async () => {
        const messages = buildDocumentAnswerMessages(standalone, passages);
        const out = await narrate(messages, (delta) => emit({ type: 'narration', delta }));
        usageParts.push(out.usage);
        trace.recordGeneration({
          name: 'document-answer',
          model: out.model,
          input: messages,
          output: out.text,
          usage: out.usage,
          startTime: out.startTime,
          endTime: out.endTime,
        });
        return { value: out.text, output: { summary: out.text } };
      });

      const usage = sumUsage(usageParts);
      const provenance = passages
        .map((p, i) => `[Passage ${i + 1}${p.page ? `, page ${p.page}` : ''}]\n${p.content}`)
        .join('\n\n');
      const result: QueryResult = {
        question,
        kind: 'data',
        presentation: 'text',
        download: 'none',
        sourceId: primary.id,
        sourceName: primary.name,
        engine: primary.engine,
        currency: primary.currency,
        sql: provenance,
        columns: [],
        rows: [],
        rowCount: 0,
        summary: answer,
        chart: null,
        chartRequested: false,
        cached: false,
        attempts: 1,
        timings,
        usage,
        traceId: trace.id,
        traceUrl: trace.url,
      };
      emit({ type: 'rows', columns: [], rows: [], rowCount: 0, chart: null, chartRequested: false });
      emit({ type: 'result', result });
      await appendTurn(opts.sessionId, { question, summary: answer, sourceId: primary.id, columns: [], rows: [] });
      if (config.pipeline.cacheEnabled && !opts.restricted && !opts.bypassCache) {
        await setCachedResult(cacheSourceKey, cacheKey, result, config.pipeline.cacheTtlSeconds).catch((err) =>
          logger.warn({ err }, 'failed to write document answer cache'),
        );
      }
      trace.end({ document: true, passages: passages.length, costUsd: usage.estimatedCostUsd });
      logger.info({ sourceId: primary.id, passages: passages.length }, 'document answered');
      return result;
    }

    // ---- EXECUTE ---------------------------------------------------------
    const engine = getEngine(primary);
    const exec = await executeForSource(primary, engine, standalone, embedding);
    const rows: Row[] = exec.rows;
    const columns: ColumnMeta[] = exec.columns;
    const displayQuery: string = exec.display;

    // ---- Rows + chart ----------------------------------------------------
    const rowCount = rows.length;
    let chart = suggestChart(columns, rows);
    // Honor an explicitly requested chart type (else keep the heuristic pick).
    if (chartRequested && chart && chart.type !== 'none' && requestedChartType !== 'auto') {
      chart = { ...chart, type: requestedChartType };
    }
    emit({ type: 'rows', columns, rows, rowCount, chart, chartRequested });

    // ---- NARRATE ---------------------------------------------------------
    const summary = await stage('narration', async () => {
      const { rows: sanitized, truncated } = sanitizeRowsForNarration(rows);
      const messages = buildNarrationMessages(standalone, displayQuery, sanitized, rowCount, truncated, primary.instructions, narrationPresentation, primary.currency);
      const out = await narrate(messages, (delta) => emit({ type: 'narration', delta }));
      usageParts.push(out.usage);
      trace.recordGeneration({
        name: 'narration',
        model: out.model,
        input: messages,
        output: out.text,
        usage: out.usage,
        startTime: out.startTime,
        endTime: out.endTime,
      });
      return { value: out.text, output: { summary: out.text } };
    });

    // ---- VISUALIZE: an LLM-generated Vega-Lite spec for any chart type -----
    // Runs only when a chart was asked for; the spec is declarative JSON (no code
    // executed) and carries no data — the rows are injected at render time.
    let vegaSpec: string | null = null;
    if (chartRequested && rows.length > 0) {
      const viz = await generateChartSpec(standalone, columns, rows);
      vegaSpec = viz.spec;
      if (viz.usage) {
        usageParts.push(viz.usage);
        trace.recordGeneration({
          name: 'visualize',
          model: llm.chatModel,
          input: { question: standalone, columns: columns.map((c) => c.name) },
          output: viz.spec,
          usage: viz.usage,
          startTime: viz.startTime,
          endTime: viz.endTime,
        });
      }
    }

    const usage = sumUsage(usageParts);
    const result: QueryResult = {
      question,
      kind: 'data',
      presentation,
      download,
      sourceId: primary.id,
      sourceName: primary.name,
      engine: primary.engine,
      currency: primary.currency,
      sql: displayQuery,
      columns,
      rows,
      rowCount,
      summary,
      chart,
      vegaSpec,
      chartRequested,
      cached: false,
      attempts: 1,
      timings,
      usage,
      traceId: trace.id,
      traceUrl: trace.url,
    };

    // Only cache unrestricted, non-eval results (see the cache-read note above).
    if (config.pipeline.cacheEnabled && !opts.restricted && !opts.bypassCache) {
      await setCachedResult(cacheSourceKey, cacheKey, result, config.pipeline.cacheTtlSeconds).catch((err) =>
        logger.warn({ err }, 'failed to write query cache'),
      );
    }

    // Record this turn in conversation memory (drives follow-up resolution and
    // lets follow-ups reference the actual result).
    await appendTurn(opts.sessionId, {
      question,
      summary,
      sourceId: result.sourceId,
      columns: columns.map((c) => c.name),
      rows,
    });

    emit({ type: 'result', result });
    trace.end({ rowCount, costUsd: usage.estimatedCostUsd });
    logger.info({ sourceId: primary.id, rowCount, costUsd: usage.estimatedCostUsd }, 'question answered');
    return result;
  } catch (err) {
    const stageTag = err instanceof PipelineError ? err.stage : undefined;
    const message = err instanceof Error ? err.message : 'Unknown error';
    emit({ type: 'error', message, ...(stageTag ? { stage: stageTag } : {}) });
    trace.end({ error: message });
    logger.error({ err }, 'pipeline failed');
    throw err;
  } finally {
    await observability.flush();
  }

}
