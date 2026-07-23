import { Router } from 'express';
import { listConnectorPlugins } from '../engines/index.js';

export const connectorsRouter = Router();

/** GET /api/connectors — the connector catalog (types + config fields) for the UI. */
connectorsRouter.get('/connectors', (_req, res) => {
  const connectors = listConnectorPlugins().map((p) => ({
    id: p.id,
    name: p.name,
    category: p.category,
    mode: p.mode,
    status: p.status,
    description: p.description,
    fields: p.fields,
  }));
  res.json({ connectors });
});
