import {
  getSchemaChunksDetail,
  pruneSchemaChunks,
  setLastIndexed,
  setSourceDescription,
  upsertSchemaChunk,
  type DataSourceRow,
  type SchemaChunkInput,
} from '@dataassistant/db';
import { sumUsage, type TokenUsage } from '@dataassistant/llm';
import type { EngineEntity } from '../engines/types.js';
import { getEngine, invalidateEngine } from '../engines/index.js';
import { logger } from '../logger.js';
import { observability } from '../observability/langfuse.js';
import { buildSourceDescriptionMessages } from '../pipeline/prompts.js';
import { llm } from '../services/llm.js';
import { appPool } from '../services/sources.js';
import { describeEntity } from './describe.js';
import { fingerprintMetadata } from './schemaMeta.js';

export interface IndexResult {
  sourceId: string;
  /** Total chunks (tables/collections) currently indexed for this source. */
  indexedChunks: number;
  /** Incremental breakdown of what this run changed. */
  added: number;
  updated: number;
  unchanged: number;
  removed: number;
  tookMs: number;
  usage: TokenUsage;
}

/**
 * Index (or re-index) a data source's schema, engine-agnostic:
 *   introspect (engine) → describe changed entities (LLM) → embed → store vectors.
 *
 * Incremental by default: only tables whose structure changed (or are new) are
 * re-described and re-embedded; unchanged tables are left untouched, and tables
 * that disappeared are pruned. Pass { force: true } for a full re-embed. Only
 * schema metadata is embedded, never business data. Traced in Langfuse.
 */
export async function indexSource(
  source: DataSourceRow,
  opts: { force?: boolean } = {},
): Promise<IndexResult> {
  const startedAt = Date.now();
  const engine = getEngine(source);
  const trace = observability.startTrace({
    name: 'index-source',
    input: { sourceId: source.id, engine: source.engine, force: Boolean(opts.force) },
  });
  const usageParts: TokenUsage[] = [];

  try {
    // 1. Introspect the target into entities (tables or collections).
    const introspectSpan = trace.span('introspect');
    const entities = await engine.introspect();
    introspectSpan.end({ output: { entities: entities.map((e) => e.name) } });

    // 2. Diff against what's already indexed (by structural fingerprint).
    const existing = await getSchemaChunksDetail(appPool, source.id);
    const existingByName = new Map(existing.map((c) => [c.tableName, c]));
    const changed: EngineEntity[] = [];
    const unchanged: EngineEntity[] = [];
    for (const entity of entities) {
      const prev = existingByName.get(entity.name);
      const same =
        !opts.force &&
        prev != null &&
        fingerprintMetadata(prev.metadata) === fingerprintMetadata(entity.metadata);
      (same ? unchanged : changed).push(entity);
    }
    const currentNames = entities.map((e) => e.name);
    const addedCount = changed.filter((e) => !existingByName.has(e.name)).length;
    const updatedCount = changed.length - addedCount;
    logger.info(
      { sourceId: source.id, total: entities.length, changed: changed.length, unchanged: unchanged.length },
      'schema diff',
    );

    // 3. Describe + embed ONLY the changed/new entities (the cost-saving step).
    const nameToContent = new Map<string, string>(existing.map((c) => [c.tableName, c.content]));
    if (changed.length > 0) {
      const describeSpan = trace.span('describe');
      const described = await Promise.all(
        changed.map(async (entity) => {
          const start = new Date();
          const description = await describeEntity(entity.name, entity.describeInput);
          usageParts.push(description.usage);
          trace.recordGeneration({
            name: `describe:${entity.name}`,
            model: description.model,
            input: entity.name,
            output: description.content,
            usage: description.usage,
            startTime: start,
            endTime: new Date(),
          });
          // Append example values to the embedded content so retrieval/routing
          // can match a question's entity to the source that contains it.
          const content = entity.valueHints
            ? `${description.content}\n\n${entity.valueHints}`
            : description.content;
          return { entity, content };
        }),
      );
      describeSpan.end({ output: { described: described.length } });

      const embedSpan = trace.span('embed');
      const embedStart = new Date();
      const embed = await llm.embed(described.map((d) => d.content));
      usageParts.push(embed.usage);
      trace.recordGeneration({
        name: 'embed-descriptions',
        model: embed.model,
        input: { count: described.length },
        output: { dimensions: embed.vectors[0]?.length ?? 0 },
        usage: embed.usage,
        startTime: embedStart,
        endTime: new Date(),
      });
      embedSpan.end({ output: { vectors: embed.vectors.length } });

      // 4. Persist each changed chunk (leaves unchanged chunks in place).
      const storeSpan = trace.span('store');
      for (let i = 0; i < described.length; i++) {
        const d = described[i]!;
        const chunk: SchemaChunkInput = {
          tableName: d.entity.name,
          content: d.content,
          metadata: d.entity.metadata,
          embedding: embed.vectors[i] ?? [],
        };
        await upsertSchemaChunk(appPool, source.id, chunk);
        nameToContent.set(d.entity.name, d.content);
      }
      storeSpan.end({ output: { stored: described.length } });
    }

    // 5. Prune chunks for tables that no longer exist.
    const removed = await pruneSchemaChunks(appPool, source.id, currentNames);

    // 6. Regenerate the source-level router description only if anything changed.
    if (changed.length > 0 || removed > 0) {
      const descStart = new Date();
      const entitiesText = currentNames
        .map((n) => `- ${nameToContent.get(n) ?? n}`)
        .join('\n');
      const sourceDesc = await llm.chat({
        messages: buildSourceDescriptionMessages(source.name, source.engine, entitiesText),
        temperature: 0,
      });
      usageParts.push(sourceDesc.usage);
      trace.recordGeneration({
        name: 'describe-source',
        model: sourceDesc.model,
        input: source.name,
        output: sourceDesc.text,
        usage: sourceDesc.usage,
        startTime: descStart,
        endTime: new Date(),
      });
      await setSourceDescription(appPool, source.id, sourceDesc.text.trim());
    }

    await setLastIndexed(appPool, source.id, new Date());
    invalidateEngine(source.id);

    const usage = sumUsage(usageParts);
    const tookMs = Date.now() - startedAt;
    const result: IndexResult = {
      sourceId: source.id,
      indexedChunks: entities.length,
      added: addedCount,
      updated: updatedCount,
      unchanged: unchanged.length,
      removed,
      tookMs,
      usage,
    };
    trace.end({ ...result, costUsd: usage.estimatedCostUsd });
    logger.info(result, 'indexed source');
    return result;
  } catch (err) {
    trace.end({ error: (err as Error).message });
    throw err;
  } finally {
    await observability.flush();
  }
}
