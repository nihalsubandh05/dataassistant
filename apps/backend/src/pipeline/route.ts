import {
  bestMatchDistance,
  getDataSource,
  listDataSources,
  type DataSourceRow,
  type Pool,
} from '@ttsr/db';
import type { LLMProvider, TokenUsage } from '@ttsr/llm';
import { buildRoutingMessages } from './prompts.js';

export interface RouteDecision {
  source: DataSourceRow;
  /** How the source was chosen. */
  method: 'forced' | 'single' | 'llm' | 'embedding';
  distance: number | null;
  considered: Array<{ id: string; distance: number | null }>;
  /** LLM-router call accounting (for cost roll-up + tracing), if it ran. */
  routerCall?: { usage: TokenUsage; startTime: Date; endTime: Date };
}

/**
 * Choose the data source a question is about.
 *
 * With one source this is trivial. With several, an LLM router picks using each
 * source's one-line domain description — far more accurate than nearest-chunk
 * embedding when sources share vocabulary (e.g. both have "products", but only
 * one has orders/revenue). Embedding distance is computed too, as a logged
 * signal and a fallback if the router is unavailable or returns an invalid id.
 * This is the clean seam where multi-source (and later cross-source) logic grows.
 */
export async function routeSource(
  appPool: Pool,
  llm: LLMProvider,
  orgId: string,
  question: string,
  questionEmbedding: number[],
  forcedSourceId?: string,
): Promise<RouteDecision> {
  if (forcedSourceId) {
    // Enforce org ownership on the forced source too.
    const source = await getDataSource(appPool, forcedSourceId, orgId);
    if (!source) throw new Error(`Unknown data source: "${forcedSourceId}"`);
    return { source, method: 'forced', distance: null, considered: [] };
  }

  const all = await listDataSources(appPool, orgId);
  if (all.length === 0) throw new Error('No data sources are connected to this workspace yet.');
  if (all.length === 1) return { source: all[0]!, method: 'single', distance: null, considered: [] };

  const byId = new Map(all.map((s) => [s.id, s]));
  const considered = await Promise.all(
    all.map(async (s) => ({ id: s.id, distance: await bestMatchDistance(appPool, s.id, questionEmbedding) })),
  );
  const distanceOf = (id: string) => considered.find((c) => c.id === id)?.distance ?? null;

  // Prefer the LLM router when sources carry descriptions.
  const described = all.filter((s) => s.description);
  if (described.length >= 2) {
    try {
      const startTime = new Date();
      const res = await llm.chat({
        messages: buildRoutingMessages(
          question,
          described.map((s) => ({
            id: s.id,
            name: s.name,
            description: s.instructions ? `${s.description!} Admin notes: ${s.instructions}` : s.description!,
          })),
        ),
        temperature: 0,
        json: true,
      });
      const endTime = new Date();
      const parsed = JSON.parse(res.text) as { sourceId?: string };
      const chosen = parsed.sourceId ? byId.get(parsed.sourceId) : undefined;
      if (chosen) {
        return {
          source: chosen,
          method: 'llm',
          distance: distanceOf(chosen.id),
          considered,
          routerCall: { usage: res.usage, startTime, endTime },
        };
      }
    } catch {
      // Fall through to embedding routing.
    }
  }

  // Embedding fallback: smallest distance wins (unindexed sources rank last).
  const sorted = [...considered].sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity));
  const winner = sorted[0]!;
  return { source: byId.get(winner.id)!, method: 'embedding', distance: winner.distance, considered };
}
