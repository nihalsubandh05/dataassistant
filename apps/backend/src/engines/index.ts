import type { DataSourceRow } from '@ttsr/db';
import { MongoEngine } from './mongodb.js';
import { PostgresEngine } from './postgres.js';
import type { Engine } from './types.js';

/** One engine instance per source, cached (owns the target connection). */
const engines = new Map<string, Engine>();

export function getEngine(source: DataSourceRow): Engine {
  let engine = engines.get(source.id);
  if (!engine) {
    engine = source.engine === 'mongodb' ? new MongoEngine(source) : new PostgresEngine(source);
    engines.set(source.id, engine);
  }
  return engine;
}

export function invalidateEngine(sourceId: string): void {
  engines.get(sourceId)?.invalidate();
}

export async function shutdownEngines(): Promise<void> {
  await Promise.allSettled([...engines.values()].map((e) => e.close()));
  engines.clear();
}

export type { Engine } from './types.js';
