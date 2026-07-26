import type pg from 'pg';

/** pg returns timestamptz as a Date; normalize to an ISO string for the API. */
function iso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();
}

/** A saved chat, owned by a user within an organization. */
export interface Conversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

interface ConvRow {
  id: string;
  title: string;
  created_at: unknown;
  updated_at: unknown;
}
function mapConv(r: ConvRow): Conversation {
  return { id: r.id, title: r.title, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) };
}

/** One turn in a conversation: the question and the stored answer (QueryResult). */
export interface ConversationMessage {
  question: string;
  result: unknown | null;
  createdAt: string;
}

export async function createConversation(
  pool: pg.Pool,
  orgId: string,
  userId: string,
  title: string,
): Promise<Conversation> {
  const { rows } = await pool.query<ConvRow>(
    `INSERT INTO conversations (org_id, user_id, title)
     VALUES ($1::bigint, $2::bigint, $3)
     RETURNING id::text, title, created_at, updated_at`,
    [orgId, userId, title.slice(0, 200)],
  );
  return mapConv(rows[0]!);
}

/** List a user's conversations in an org, most recently updated first. */
export async function listConversations(
  pool: pg.Pool,
  orgId: string,
  userId: string,
): Promise<Conversation[]> {
  const { rows } = await pool.query<ConvRow>(
    `SELECT id::text, title, created_at, updated_at
       FROM conversations
      WHERE org_id = $1::bigint AND user_id = $2::bigint
      ORDER BY updated_at DESC
      LIMIT 200`,
    [orgId, userId],
  );
  return rows.map(mapConv);
}

/** Fetch a conversation the user owns (tenant + ownership check), or null. */
export async function getConversation(
  pool: pg.Pool,
  id: string,
  orgId: string,
  userId: string,
): Promise<Conversation | null> {
  const { rows } = await pool.query<ConvRow>(
    `SELECT id::text, title, created_at, updated_at
       FROM conversations
      WHERE id = $1::uuid AND org_id = $2::bigint AND user_id = $3::bigint`,
    [id, orgId, userId],
  );
  return rows[0] ? mapConv(rows[0]) : null;
}

export async function listMessages(pool: pg.Pool, conversationId: string): Promise<ConversationMessage[]> {
  const { rows } = await pool.query<{ question: string; result: unknown | null; created_at: string }>(
    `SELECT question, result, created_at
       FROM conversation_messages
      WHERE conversation_id = $1::uuid
      ORDER BY id ASC`,
    [conversationId],
  );
  return rows.map((r) => ({ question: r.question, result: r.result, createdAt: r.created_at }));
}

/** Append a turn and bump the conversation's updated_at. */
export async function appendMessage(
  pool: pg.Pool,
  conversationId: string,
  question: string,
  result: unknown,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO conversation_messages (conversation_id, question, result)
       VALUES ($1::uuid, $2, $3::jsonb)`,
      [conversationId, question, JSON.stringify(result ?? null)],
    );
    await client.query('UPDATE conversations SET updated_at = now() WHERE id = $1::uuid', [conversationId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function renameConversation(pool: pg.Pool, id: string, title: string): Promise<void> {
  await pool.query('UPDATE conversations SET title = $2 WHERE id = $1::uuid', [id, title.slice(0, 200)]);
}

/** Delete a conversation the user owns (messages cascade). Returns whether removed. */
export async function deleteConversation(
  pool: pg.Pool,
  id: string,
  orgId: string,
  userId: string,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    'DELETE FROM conversations WHERE id = $1::uuid AND org_id = $2::bigint AND user_id = $3::bigint',
    [id, orgId, userId],
  );
  return (rowCount ?? 0) > 0;
}
