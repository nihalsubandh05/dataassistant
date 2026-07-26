import type { DataSourceRow, RetrievedChunk } from '@ttsr/db';
import type { ChatMessage } from '@ttsr/llm';
import type { ColumnMeta, ColumnType, Row } from '@ttsr/shared';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import { config } from '../config.js';
import { validateMongoPipeline } from './mongo-validate.js';
import type { Engine, EngineEntity, EngineExecResult, EngineValidation } from './types.js';

const SAMPLE_SIZE = 120;

/** Find any restricted field referenced in a pipeline — as an object key (field
 *  name, skipping $operators) or a "$field" reference. Fails closed. */
function findDeniedField(node: unknown, denied: Set<string>): string | null {
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findDeniedField(item, denied);
      if (hit) return hit;
    }
    return null;
  }
  if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (!key.startsWith('$') && denied.has(key.split('.')[0]!.toLowerCase())) return key;
      const hit = findDeniedField(value, denied);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof node === 'string' && node.startsWith('$')) {
    const field = node.slice(1).split('.')[0]!.toLowerCase();
    if (denied.has(field)) return field;
  }
  return null;
}

interface MongoFieldInfo {
  path: string;
  types: string[];
}
interface MongoCollectionMeta {
  fields: MongoFieldInfo[];
  approxCount: number;
}

/** BSON/JS type name for a sampled value. */
function typeOf(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return 'array';
  if (value instanceof Date) return 'date';
  if (value instanceof ObjectId) return 'objectId';
  const t = typeof value;
  if (t === 'number') return 'number';
  if (t === 'boolean') return 'boolean';
  if (t === 'string') return 'string';
  if (t === 'object') return 'object';
  return t;
}

/** Infer field paths + types from sampled docs (top level + one nested level). */
function inferFields(docs: Record<string, unknown>[]): MongoFieldInfo[] {
  const typesByPath = new Map<string, Set<string>>();
  const record = (path: string, value: unknown) => {
    if (!typesByPath.has(path)) typesByPath.set(path, new Set());
    typesByPath.get(path)!.add(typeOf(value));
  };
  for (const doc of docs) {
    for (const [key, value] of Object.entries(doc)) {
      record(key, value);
      // Descend one level into plain objects (e.g. specifications.color).
      if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date) && !(value instanceof ObjectId)) {
        for (const [k2, v2] of Object.entries(value as Record<string, unknown>)) {
          record(`${key}.${k2}`, v2);
        }
      }
    }
  }
  return [...typesByPath.entries()]
    .map(([path, types]) => ({ path, types: [...types].filter((t) => t !== 'null') }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** Map a sampled JS type to a chart column type. */
function columnTypeOf(value: unknown): ColumnType {
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (value instanceof Date) return 'date';
  return 'string';
}

/** Flatten a result document into a Row of primitives for the table/chart. */
function flattenValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof ObjectId) return value.toString();
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
}

/** MongoDB implementation: aggregation-pipeline generation + validation + exec. */
export class MongoEngine implements Engine {
  readonly kind = 'mongodb' as const;
  readonly queryLabel = 'MongoDB aggregation';
  readonly entityNoun = 'collection';
  private readonly client: MongoClient;
  private readonly dbName: string;
  private connected = false;
  private allowlist: Set<string> | null = null;

  constructor(source: DataSourceRow) {
    this.client = new MongoClient(source.connectionUrl, {
      // Read-only + bounded; the connection user is also read-only.
      readPreference: 'primaryPreferred',
    });
    // Database name from the URI path (…/catalog?…).
    const match = source.connectionUrl.match(/\/([^/?]+)(\?|$)/);
    this.dbName = match?.[1] ?? 'catalog';
  }

  private async db(): Promise<Db> {
    if (!this.connected) {
      await this.client.connect();
      this.connected = true;
    }
    return this.client.db(this.dbName);
  }

  async introspect(): Promise<EngineEntity[]> {
    const db = await this.db();
    const collections = await db.listCollections({}, { nameOnly: true }).toArray();
    const entities: EngineEntity[] = [];

    for (const { name } of collections) {
      if (name.startsWith('system.')) continue;
      const coll = db.collection(name);
      const [docs, approxCount] = await Promise.all([
        coll.find({}, { limit: SAMPLE_SIZE }).toArray() as Promise<Record<string, unknown>[]>,
        coll.estimatedDocumentCount(),
      ]);
      const fields = inferFields(docs);
      const metadata: MongoCollectionMeta = { fields, approxCount };
      const fieldLines = fields.map((f) => `  - ${f.path}: ${f.types.join('|') || 'unknown'}`).join('\n');
      // A few example string values (from the docs already sampled) so the
      // router knows which collection actually CONTAINS an entity.
      let hintLine = '';
      if (config.pipeline.valueSampling) {
        const hints: string[] = [];
        for (const f of fields) {
          if (hints.length >= 4 || f.path === '_id' || f.path.includes('.') || !f.types.includes('string')) {
            continue;
          }
          const seen = new Set<string>();
          for (const d of docs) {
            const v = d[f.path];
            if (typeof v === 'string' && v.trim() && v.length <= 40) seen.add(v.trim());
            if (seen.size >= 5) break;
          }
          if (seen.size > 0) hints.push(`${f.path}: [${[...seen].join(', ')}]`);
        }
        if (hints.length > 0) hintLine = `\nExample values — ${hints.join('; ')}`;
      }
      entities.push({
        name,
        metadata: metadata as unknown as Record<string, unknown>,
        describeInput: `MongoDB collection "${name}" (~${approxCount} documents)\nFields (name: type):\n${fieldLines}${hintLine}`,
        ...(hintLine ? { valueHints: hintLine.trim() } : {}),
      });
    }
    return entities;
  }

  async getAllowlist(): Promise<Set<string>> {
    if (!this.allowlist) {
      const db = await this.db();
      const collections = await db.listCollections({}, { nameOnly: true }).toArray();
      this.allowlist = new Set(
        collections.map((c) => c.name.toLowerCase()).filter((n) => !n.startsWith('system.')),
      );
    }
    return this.allowlist;
  }

  formatSchemaContext(chunks: RetrievedChunk[]): string {
    return chunks
      .map((chunk) => {
        const meta = chunk.metadata as unknown as MongoCollectionMeta;
        const fieldLines = (meta.fields ?? [])
          .map((f) => `    - ${f.path} (${f.types.join('|') || 'unknown'})`)
          .join('\n');
        return [
          `Collection: ${chunk.tableName} (~${meta.approxCount ?? '?'} documents)`,
          chunk.content ? `  Description: ${chunk.content}` : '',
          '  Fields:',
          fieldLines,
        ]
          .filter(Boolean)
          .join('\n');
      })
      .join('\n\n');
  }

  private rules(maxRows: number): string {
    return `Rules you MUST follow:
- Output ONLY a JSON object of the form {"collection": "<name>", "pipeline": [ ...stages ]}. No prose, no markdown fences.
- Use only the collections and fields provided in the schema context. Do not invent fields.
- The pipeline MUST be read-only. Allowed stages: $match, $group, $sort, $project, $limit, $skip, $count, $unwind, $sortByCount, $addFields, $set, $facet, $bucket, $lookup, $replaceRoot. NEVER use $out, $merge, $where, $function, or $accumulator.
- Always include a $limit stage with value <= ${maxRows} (append one at the end if needed).
- Money values are in Indian Rupees (₹).
- For relative dates use aggregation date math against "$$NOW", e.g. { "$match": { "created_at": { "$gte": { "$dateSubtract": { "startDate": "$$NOW", "unit": "day", "amount": 90 } } } } }.
- Prefer $group for aggregations and $sort + $limit for "top N" questions. Rename computed fields with clear names via $project.
- When filtering by a name/title/label the user typed, match case-insensitively and allow partial matches using a regex, e.g. { "$match": { "title": { "$regex": "value", "$options": "i" } } }, unless an exact match is clearly intended — this keeps lookups robust to spacing and capitalization.
- For a question about ONE specific item ("details about X"), $match it and $project its descriptive fields so the answer has real detail.
- Always $project only the fields needed to answer — do not return whole documents, especially for large collections. Exclude _id unless it's meaningful.`;
  }

  buildGenerationMessages(question: string, schemaContext: string, maxRows: number): ChatMessage[] {
    return [
      {
        role: 'system',
        content: `You are an expert MongoDB engineer. You translate a business question into a single read-only aggregation pipeline over the provided collections.\n\n${this.rules(
          maxRows,
        )}`,
      },
      {
        role: 'user',
        content: `Schema context (only these collections/fields exist):\n\n${schemaContext}\n\nQuestion: ${question}\n\nReturn the JSON aggregation spec:`,
      },
    ];
  }

  buildCorrectionMessages(
    question: string,
    schemaContext: string,
    previousQuery: string,
    errorMessage: string,
    maxRows: number,
  ): ChatMessage[] {
    return [
      {
        role: 'system',
        content: `You are an expert MongoDB engineer fixing an aggregation pipeline that failed. Return a corrected read-only pipeline as JSON.\n\n${this.rules(
          maxRows,
        )}`,
      },
      {
        role: 'user',
        content: `Schema context:\n\n${schemaContext}\n\nQuestion: ${question}\n\nThe previous pipeline was:\n${previousQuery}\n\nIt failed with this error:\n${errorMessage}\n\nReturn the corrected JSON aggregation spec:`,
      },
    ];
  }

  validate(
    rawQuery: string,
    allowlist: Set<string>,
    maxRows: number,
    deniedColumns?: Set<string>,
  ): EngineValidation {
    const v = validateMongoPipeline(rawQuery, allowlist, maxRows);
    if (!v.ok) return { ok: false, reason: v.reason };
    // Governed scope: reject any restricted field referenced anywhere in the
    // pipeline (name-based, fails closed — mirrors the SQL denied-column check).
    if (deniedColumns && deniedColumns.size > 0) {
      const hit = findDeniedField(v.pipeline, deniedColumns);
      if (hit) return { ok: false, reason: `Access to field "${hit}" is restricted for your role.`, code: 'scope' };
    }
    const spec = { collection: v.collection, pipeline: v.pipeline };
    return {
      ok: true,
      query: JSON.stringify(spec),
      display: JSON.stringify(spec, null, 2),
      referenced: v.referenced,
      cappedApplied: v.cappedApplied,
    };
  }

  async execute(query: string): Promise<EngineExecResult> {
    const spec = JSON.parse(query) as { collection: string; pipeline: object[] };
    const db = await this.db();
    const docs = (await db
      .collection(spec.collection)
      .aggregate(spec.pipeline, { maxTimeMS: config.pipeline.statementTimeoutMs })
      .toArray()) as Record<string, unknown>[];

    // Drop the raw document _id (an ObjectId) from plain results — it's noise.
    // A $group _id (a real value, not an ObjectId) is kept as meaningful output.
    const dropRawId = docs.some((d) => d._id instanceof ObjectId);

    // Column order: union of keys, first doc first.
    const columnOrder: string[] = [];
    const seen = new Set<string>();
    for (const doc of docs) {
      for (const key of Object.keys(doc)) {
        if (key === '_id' && dropRawId) continue;
        if (!seen.has(key)) {
          seen.add(key);
          columnOrder.push(key);
        }
      }
    }
    const columns: ColumnMeta[] = columnOrder.map((name) => {
      const sample = docs.find((d) => d[name] !== null && d[name] !== undefined)?.[name];
      return { name, type: columnTypeOf(sample) };
    });
    const rows: Row[] = docs.map((doc) => {
      const row: Row = {};
      for (const key of columnOrder) row[key] = flattenValue(doc[key]);
      return row;
    });

    return { rows, columns, rowCount: rows.length };
  }

  invalidate(): void {
    this.allowlist = null;
  }

  async close(): Promise<void> {
    if (this.connected) await this.client.close();
  }
}
