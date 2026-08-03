import type { DataSourceRow } from '@dataassistant/db';
import type { Engine } from './types.js';

/**
 * Connector plugin system — the extensibility surface (the "connect anything"
 * moat). Every data source type is a plugin: metadata + the config the UI
 * collects + a factory that produces a runtime connector. Built-ins register
 * themselves here; self-hosted deployments can register their own.
 */

export type ConnectorMode = 'structured' | 'document' | 'api';
export type ConnectorStatus = 'stable' | 'beta' | 'coming-soon';
export type ConnectorCategory = 'database' | 'warehouse' | 'file' | 'api' | 'document' | 'custom';

/** A field the UI renders when adding a source of this connector type. */
export interface ConnectorField {
  key: string;
  label: string;
  type: 'text' | 'password' | 'number' | 'boolean' | 'textarea' | 'file';
  required?: boolean;
  placeholder?: string;
  help?: string;
  default?: string;
}

export interface ConnectorPlugin {
  /** Stable id stored as data_sources.engine, e.g. "postgres", "sqlite". */
  id: string;
  name: string;
  category: ConnectorCategory;
  /** How questions get answered: a generated query, retrieval over text, or an API call. */
  mode: ConnectorMode;
  status: ConnectorStatus;
  description: string;
  /** Config fields the UI collects to add a source. */
  fields: ConnectorField[];
  /** Compose the stored connection string from collected field values. */
  buildConnectionString?: (values: Record<string, string>) => string;
  /** Instantiate a runtime connector for a registered source. Absent ⇒ not yet runnable. */
  create?: (source: DataSourceRow) => Engine;
}

const registry = new Map<string, ConnectorPlugin>();

export function registerConnector(plugin: ConnectorPlugin): void {
  registry.set(plugin.id, plugin);
}

export function getConnectorPlugin(id: string): ConnectorPlugin | undefined {
  return registry.get(id);
}

export function listConnectorPlugins(): ConnectorPlugin[] {
  return [...registry.values()];
}
