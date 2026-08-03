import type { DataSourceRow } from '@dataassistant/db';
import './builtin.js'; // side-effect: register the built-in connector catalog
import { getConnectorPlugin } from './plugin.js';
import type { Engine } from './types.js';

/** One connector instance per source, cached (owns the target connection). */
const engines = new Map<string, Engine>();

export function getEngine(source: DataSourceRow): Engine {
  let engine = engines.get(source.id);
  if (!engine) {
    const plugin = getConnectorPlugin(source.engine);
    if (!plugin?.create) {
      throw new Error(
        `No runnable connector for source type "${source.engine}". It may be a coming-soon connector.`,
      );
    }
    engine = plugin.create(source);
    engines.set(source.id, engine);
  }
  return engine;
}

export function invalidateEngine(sourceId: string): void {
  engines.get(sourceId)?.invalidate();
}

/** Close and forget a connector (after a source is deleted or failed to create). */
export function dropEngine(sourceId: string): void {
  const engine = engines.get(sourceId);
  if (engine) {
    void engine.close().catch(() => {});
    engines.delete(sourceId);
  }
}

export async function shutdownEngines(): Promise<void> {
  await Promise.allSettled([...engines.values()].map((e) => e.close()));
  engines.clear();
}

export type { Engine } from './types.js';
export { getConnectorPlugin, listConnectorPlugins, registerConnector } from './plugin.js';
export type { ConnectorPlugin, ConnectorField, ConnectorCategory, ConnectorMode, ConnectorStatus } from './plugin.js';
