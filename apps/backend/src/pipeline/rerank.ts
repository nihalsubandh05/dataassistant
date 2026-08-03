import type { RetrievedChunk } from '@dataassistant/db';
import type { TokenUsage } from '@dataassistant/llm';
import { llm } from '../services/llm.js';

export interface RerankResult {
  chunks: RetrievedChunk[];
  usage: TokenUsage | null;
  startTime: Date;
  endTime: Date;
}

/**
 * Second-stage reranking. Vector similarity (first stage) is fast but coarse;
 * an LLM reranker reads the candidate table/collection descriptions and reorders
 * them by true relevance to the question, then we keep the top-k. This is the
 * standard "retrieve wide, rerank narrow" RAG pattern — it matters as schemas
 * grow past what you'd want to put in the generation prompt. Falls back to the
 * vector order if the reranker is unavailable.
 */
export async function rerankChunks(
  question: string,
  chunks: RetrievedChunk[],
  topK: number,
): Promise<RerankResult> {
  const startTime = new Date();
  if (chunks.length <= topK) {
    return { chunks, usage: null, startTime, endTime: startTime };
  }

  const candidates = chunks
    .map((c, i) => `${i + 1}. ${c.tableName}: ${c.content.slice(0, 220)}`)
    .join('\n');

  try {
    const res = await llm.chat({
      messages: [
        {
          role: 'system',
          content: `You rerank candidate database tables/collections by how useful they are for answering a question. Return strict JSON {"ranking": ["<name>", ...]}, best first, using ONLY the provided names.`,
        },
        {
          role: 'user',
          content: `Question: ${question}\n\nCandidates:\n${candidates}\n\nReturn the ${topK} most relevant names as JSON:`,
        },
      ],
      temperature: 0,
      json: true,
    });

    const parsed = JSON.parse(res.text) as { ranking?: unknown };
    const order = Array.isArray(parsed.ranking) ? parsed.ranking.map(String) : [];
    const byName = new Map(chunks.map((c) => [c.tableName.toLowerCase(), c]));

    const ranked: RetrievedChunk[] = [];
    for (const name of order) {
      const c = byName.get(name.toLowerCase());
      if (c && !ranked.includes(c)) ranked.push(c);
    }
    // Append any candidates the reranker didn't mention, preserving vector order.
    for (const c of chunks) if (!ranked.includes(c)) ranked.push(c);

    return { chunks: ranked.slice(0, topK), usage: res.usage, startTime, endTime: new Date() };
  } catch {
    return { chunks: chunks.slice(0, topK), usage: null, startTime, endTime: new Date() };
  }
}
