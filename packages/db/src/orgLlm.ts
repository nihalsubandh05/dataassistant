import type pg from 'pg';

/**
 * A per-org "bring your own LLM" chat-model override. Points at any
 * OpenAI-compatible endpoint (vLLM, Ollama, LiteLLM, Azure OpenAI, a private
 * model). Embeddings are NOT overridden here — the vector column dimension is
 * fixed instance-wide. The API key lives server-side and is never returned.
 */
export interface OrgLlmRow {
  orgId: string;
  enabled: boolean;
  baseUrl: string | null;
  apiKey: string | null;
  chatModel: string | null;
  createdAt: string;
  updatedAt: string;
}

interface OrgLlmDbRow {
  org_id: string;
  enabled: boolean;
  base_url: string | null;
  api_key: string | null;
  chat_model: string | null;
  created_at: Date;
  updated_at: Date;
}

function map(r: OrgLlmDbRow): OrgLlmRow {
  return {
    orgId: r.org_id,
    enabled: r.enabled,
    baseUrl: r.base_url,
    apiKey: r.api_key,
    chatModel: r.chat_model,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

const COLS = 'org_id::text, enabled, base_url, api_key, chat_model, created_at, updated_at';

export async function getOrgLlm(pool: pg.Pool, orgId: string): Promise<OrgLlmRow | null> {
  const { rows } = await pool.query<OrgLlmDbRow>(`SELECT ${COLS} FROM org_llm WHERE org_id = $1::bigint`, [orgId]);
  return rows[0] ? map(rows[0]) : null;
}

/**
 * Create/update an org's LLM override. Only provided fields change. Passing
 * apiKey === undefined keeps the stored key; null or '' clears it.
 */
export async function upsertOrgLlm(
  pool: pg.Pool,
  orgId: string,
  fields: { enabled?: boolean; baseUrl?: string | null; apiKey?: string | null; chatModel?: string | null },
): Promise<OrgLlmRow> {
  const cols: string[] = ['org_id'];
  const vals: unknown[] = [orgId];
  const set = (col: string, val: unknown) => {
    cols.push(col);
    vals.push(val);
  };
  if (fields.enabled !== undefined) set('enabled', fields.enabled);
  if (fields.baseUrl !== undefined) set('base_url', fields.baseUrl);
  if (fields.apiKey !== undefined) set('api_key', fields.apiKey);
  if (fields.chatModel !== undefined) set('chat_model', fields.chatModel);

  const placeholders = vals.map((_, i) => (i === 0 ? '$1::bigint' : `$${i + 1}`));
  const updates = cols.slice(1).map((c) => `${c} = EXCLUDED.${c}`);
  updates.push('updated_at = now()');
  const { rows } = await pool.query<OrgLlmDbRow>(
    `INSERT INTO org_llm (${cols.join(', ')}) VALUES (${placeholders.join(', ')})
     ON CONFLICT (org_id) DO UPDATE SET ${updates.join(', ')}
     RETURNING ${COLS}`,
    vals,
  );
  return map(rows[0]!);
}
