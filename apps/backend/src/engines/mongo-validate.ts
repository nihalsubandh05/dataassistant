/**
 * MongoDB aggregation-pipeline validation gate — the read-only security boundary
 * for the Mongo engine, mirroring the SQL validator's guarantees:
 *
 *   1. Parse JSON of the form { collection, pipeline: [...] } (unparseable → reject).
 *   2. `collection` must be in the source's allowlist.
 *   3. Every stage operator is on an allowlist of read-only stages.
 *   4. No write/introspection stages ($out, $merge, $collStats, …) and no
 *      arbitrary-JS operators anywhere in the tree ($where, $function, $accumulator).
 *   5. Cross-collection stages ($lookup/$unionWith/$graphLookup) may only
 *      reference allowlisted collections.
 *   6. A row cap ($limit ≤ maxRows) is guaranteed (appended if missing).
 *
 * Runs on top of the read-only Mongo user + aggregate maxTimeMS — three layers.
 */

export type MongoValidation =
  | { ok: true; collection: string; pipeline: unknown[]; cappedApplied: boolean; referenced: string[] }
  | { ok: false; reason: string };

/** Read-only pipeline stages we permit. */
const ALLOWED_STAGES = new Set<string>([
  '$match',
  '$group',
  '$sort',
  '$project',
  '$limit',
  '$skip',
  '$count',
  '$unwind',
  '$sortByCount',
  '$addFields',
  '$set',
  '$unset',
  '$bucket',
  '$bucketAuto',
  '$facet',
  '$replaceRoot',
  '$replaceWith',
  '$lookup',
  '$graphLookup',
  '$sample',
  '$unionWith',
  '$documents',
]);

/** Operators that can write or execute arbitrary JS — forbidden anywhere. */
const FORBIDDEN_OPERATORS = new Set<string>([
  '$out',
  '$merge',
  '$where',
  '$function',
  '$accumulator',
  '$collStats',
  '$indexStats',
  '$currentOp',
  '$listSessions',
  '$listLocalSessions',
  '$planCacheStats',
]);

function cleanJson(raw: string): string {
  let s = raw.trim();
  const fence = s.match(/^```(?:json|js|javascript)?\s*([\s\S]*?)\s*```$/i);
  if (fence && fence[1]) s = fence[1].trim();
  return s;
}

/** Recursively collect every object key and any cross-collection references. */
function walk(
  node: unknown,
  onKey: (key: string) => void,
  refs: Set<string>,
): void {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, onKey, refs);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;
  for (const [key, value] of Object.entries(obj)) {
    onKey(key);
    // Cross-collection references live under these keys.
    if ((key === 'from' || key === 'coll') && typeof value === 'string') refs.add(value);
    walk(value, onKey, refs);
  }
}

export function validateMongoPipeline(
  rawQuery: string,
  allowlist: Set<string>,
  maxRows: number,
): MongoValidation {
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleanJson(rawQuery));
  } catch (err) {
    return { ok: false, reason: `Query is not valid JSON: ${(err as Error).message}` };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'Expected an object of the form { collection, pipeline }.' };
  }
  const spec = parsed as Record<string, unknown>;
  const collection = spec.collection;
  const pipeline = spec.pipeline;

  if (typeof collection !== 'string' || !collection) {
    return { ok: false, reason: 'Missing "collection".' };
  }
  if (!allowlist.has(collection.toLowerCase())) {
    return { ok: false, reason: `Collection "${collection}" is not in the allowlist for this data source.` };
  }
  if (!Array.isArray(pipeline)) {
    return { ok: false, reason: '"pipeline" must be an array of stages.' };
  }

  // Forbidden-operator scan + collect cross-collection refs.
  const refs = new Set<string>();
  let forbidden: string | null = null;
  walk(pipeline, (key) => {
    if (FORBIDDEN_OPERATORS.has(key) && !forbidden) forbidden = key;
  }, refs);
  if (forbidden) {
    return { ok: false, reason: `Pipeline uses a forbidden operator: ${forbidden}.` };
  }

  // Every stage's operator must be an allowed read-only stage.
  for (const stage of pipeline) {
    if (!stage || typeof stage !== 'object' || Array.isArray(stage)) {
      return { ok: false, reason: 'Each pipeline stage must be an object.' };
    }
    const keys = Object.keys(stage as Record<string, unknown>);
    if (keys.length !== 1) {
      return { ok: false, reason: 'Each pipeline stage must have exactly one operator.' };
    }
    const op = keys[0]!;
    if (!ALLOWED_STAGES.has(op)) {
      return { ok: false, reason: `Pipeline stage "${op}" is not allowed.` };
    }
  }

  // Cross-collection references must be allowlisted too.
  for (const ref of refs) {
    if (!allowlist.has(ref.toLowerCase())) {
      return { ok: false, reason: `Referenced collection "${ref}" is not in the allowlist.` };
    }
  }

  // Enforce the row cap: keep as-is if a $limit within cap exists, else append.
  const hasSafeLimit = pipeline.some((stage) => {
    const s = stage as Record<string, unknown>;
    return typeof s.$limit === 'number' && s.$limit <= maxRows;
  });
  const finalPipeline = hasSafeLimit ? pipeline : [...pipeline, { $limit: maxRows }];

  const referenced = [collection.toLowerCase(), ...[...refs].map((r) => r.toLowerCase())];
  return {
    ok: true,
    collection,
    pipeline: finalPipeline,
    cappedApplied: !hasSafeLimit,
    referenced: [...new Set(referenced)],
  };
}
