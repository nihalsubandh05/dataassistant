import { replaceDocumentChunks, setLastIndexed, setSourceDescription, type DataSourceRow } from '@dataassistant/db';
import { logger } from '../logger.js';
import { observability } from '../observability/langfuse.js';
import { chunkText, extractDocumentText } from '../ingest/parseDocument.js';
import { buildDocumentDescriptionMessages } from '../pipeline/prompts.js';
import { llm } from '../services/llm.js';
import { appPool } from '../services/sources.js';

export interface DocumentIndexResult {
  sourceId: string;
  /** Passages embedded and stored. */
  chunks: number;
  pageCount: number;
}

/**
 * Index an uploaded document: extract text → split into passages → embed each →
 * store in document_chunks, and generate a one-line description for the router.
 * The unstructured counterpart to indexSource() — no schema, no query engine.
 */
export async function indexDocument(
  source: DataSourceRow,
  buffer: Buffer,
  filename: string,
): Promise<DocumentIndexResult> {
  const trace = observability.startTrace({
    name: 'index-document',
    input: { sourceId: source.id, filename },
  });
  try {
    const { text, pageCount } = await extractDocumentText(filename, buffer);
    const chunks = chunkText(text);
    if (chunks.length === 0) {
      throw new Error('No readable text was found in the document.');
    }

    const embed = await llm.embed(chunks.map((c) => c.content));
    await replaceDocumentChunks(
      appPool,
      source.id,
      chunks.map((c, i) => ({
        ordinal: c.ordinal,
        content: c.content,
        page: c.page,
        embedding: embed.vectors[i] ?? [],
      })),
    );

    // One-line description powers the router (which source answers a question).
    try {
      const desc = await llm.chat({
        messages: buildDocumentDescriptionMessages(source.name, text.slice(0, 3000)),
        temperature: 0,
      });
      await setSourceDescription(appPool, source.id, desc.text.trim());
    } catch (err) {
      logger.warn({ err, sourceId: source.id }, 'document description generation failed');
    }

    await setLastIndexed(appPool, source.id, new Date());
    const result: DocumentIndexResult = { sourceId: source.id, chunks: chunks.length, pageCount };
    trace.end(result);
    logger.info(result, 'indexed document');
    return result;
  } catch (err) {
    trace.end({ error: (err as Error).message });
    throw err;
  } finally {
    await observability.flush();
  }
}
