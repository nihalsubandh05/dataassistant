import { createAppPool, getDataSource, type DataSourceRow, type Pool } from '@dataassistant/db';
import { config } from '../config.js';

/**
 * Owns the app database pool and resolves registered data sources. Target
 * connections (Postgres pools, Mongo clients) are owned by the engines
 * (see ../engines) so the pipeline stays engine-agnostic. Adding a source is a
 * registry insert — the right engine spins up its connection on first use.
 */
class SourceManager {
  readonly appPool: Pool = createAppPool(config.db.appUrl);

  /** Fetch a source, enforcing org ownership when orgId is provided. */
  async requireSource(sourceId: string, orgId?: string): Promise<DataSourceRow> {
    const source = await getDataSource(this.appPool, sourceId, orgId);
    if (!source) throw new Error(`Unknown data source: "${sourceId}"`);
    return source;
  }

  async shutdown(): Promise<void> {
    await this.appPool.end();
  }
}

export const sources = new SourceManager();
export const appPool = sources.appPool;
