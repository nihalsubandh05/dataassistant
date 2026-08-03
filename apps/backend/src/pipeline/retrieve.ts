import { searchSchemaChunks, type Pool, type RetrievedChunk } from '@dataassistant/db';

/**
 * RAG retrieval: similarity-search the source's embedded schema chunks with the
 * question embedding and return the top-k most relevant tables. We retrieve a
 * subset (not the whole schema) so the generation prompt scales to large DBs.
 */
export async function retrieveSchema(
  appPool: Pool,
  sourceId: string,
  questionEmbedding: number[],
  topK: number,
): Promise<RetrievedChunk[]> {
  return searchSchemaChunks(appPool, sourceId, questionEmbedding, topK);
}
