import {
  replaceSchemaChunks,
  setLastIndexed,
  setSourceDescription,
  type DataSourceRow,
  type SchemaChunkInput,
} from '@ttsr/db';
import { sumUsage, type TokenUsage } from '@ttsr/llm';
import { getEngine, invalidateEngine } from '../engines/index.js';
import { logger } from '../logger.js';
import { observability } from '../observability/langfuse.js';
import { buildSourceDescriptionMessages } from '../pipeline/prompts.js';
import { llm } from '../services/llm.js';
import { appPool } from '../services/sources.js';
import { describeEntity } from './describe.js';

export interface IndexResult {
  sourceId: string;
  indexedChunks: number;
  tookMs: number;
  usage: TokenUsage;
}

/**
 * Index (or re-index) a data source's schema, engine-agnostic:
 *   introspect (engine) → describe each entity (LLM) → embed → store vectors.
 *
 * Only schema metadata is embedded, never business data. Traced in Langfuse.
 */
export async function indexSource(source: DataSourceRow): Promise<IndexResult> {
  const startedAt = Date.now();
  const engine = getEngine(source);
  const trace = observability.startTrace({
    name: 'index-source',
    input: { sourceId: source.id, engine: source.engine },
  });
  const usageParts: TokenUsage[] = [];

  try {
    // 1. Introspect the target into entities (tables or collections).
    const introspectSpan = trace.span('introspect');
    const entities = await engine.introspect();
    introspectSpan.end({ output: { entities: entities.map((e) => e.name) } });
    logger.info({ sourceId: source.id, count: entities.length }, 'introspected schema');

    // 2. Describe each entity in natural language (parallel; small schemas).
    const describeSpan = trace.span('describe');
    const described = await Promise.all(
      entities.map(async (entity) => {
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
        return { entity, content: description.content };
      }),
    );
    describeSpan.end({ output: { described: described.length } });

    // 3. Embed all descriptions in one batch.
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

    // 4. Persist chunks (schema metadata + vector).
    const storeSpan = trace.span('store');
    const chunks: SchemaChunkInput[] = described.map((d, i) => ({
      tableName: d.entity.name,
      content: d.content,
      metadata: d.entity.metadata,
      embedding: embed.vectors[i] ?? [],
    }));
    await replaceSchemaChunks(appPool, source.id, chunks);

    // 5. Generate + store a one-line source description for the LLM router.
    const descStart = new Date();
    const entitiesText = described.map((d) => `- ${d.content}`).join('\n');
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

    await setLastIndexed(appPool, source.id, new Date());
    invalidateEngine(source.id);
    storeSpan.end({ output: { stored: chunks.length, description: sourceDesc.text.trim() } });

    const usage = sumUsage(usageParts);
    const tookMs = Date.now() - startedAt;
    trace.end({ indexedChunks: chunks.length, tookMs, costUsd: usage.estimatedCostUsd });
    logger.info({ sourceId: source.id, indexedChunks: chunks.length, tookMs }, 'indexed source');
    return { sourceId: source.id, indexedChunks: chunks.length, tookMs, usage };
  } catch (err) {
    trace.end({ error: (err as Error).message });
    throw err;
  } finally {
    await observability.flush();
  }
}
