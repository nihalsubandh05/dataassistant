import type {
  AuditEntry,
  ColumnMeta,
  Connector,
  CreateEvalRequest,
  EvalCase,
  EvalRunResponse,
  ConversationDetail,
  ConversationSummary,
  CreateSourceRequest,
  DataSource,
  ListSourcesResponse,
  Member,
  OrgSummary,
  ReindexResponse,
  Row,
  SchemaDetailResponse,
  StreamEvent,
  UpdateSourceRequest,
  User,
  UserRole,
} from '@ttsr/shared';

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '';

// All requests send the session cookie.
const withCreds: RequestInit = { credentials: 'include' };

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error((data.error as string) ?? `Request failed (${res.status})`);
  return data as T;
}

// ---------------------------------------------------------------- onboarding
export interface SetupStatus {
  needsSetup: boolean;
  signupEnabled: boolean;
}
export async function fetchSetupStatus(): Promise<SetupStatus> {
  const res = await fetch(`${API_BASE}/api/auth/setup-status`);
  if (!res.ok) throw new Error('Could not reach the server');
  return (await res.json()) as SetupStatus;
}

export interface AuthResult {
  user: User;
  org: OrgSummary;
}
export function setupAccount(input: { organizationName: string; email: string; password: string; name?: string }) {
  return post<AuthResult>('/api/auth/setup', input);
}
export function signup(input: { organizationName: string; email: string; password: string; name?: string }) {
  return post<AuthResult>('/api/auth/signup', input);
}
export function acceptInvite(input: { token: string; password: string; name?: string }) {
  return post<AuthResult>('/api/auth/accept-invite', input);
}

// -------------------------------------------------------------------- members
export async function listMembers(): Promise<Member[]> {
  const res = await fetch(`${API_BASE}/api/auth/members`, withCreds);
  if (!res.ok) throw new Error(`Failed to load members (${res.status})`);
  return ((await res.json()) as { members: Member[] }).members;
}
export function inviteMember(email: string, role: UserRole) {
  return post<{ invitation: { email: string; role: UserRole }; inviteUrl: string }>('/api/auth/invitations', {
    email,
    role,
  });
}

// ----------------------------------------------------------------- connectors
export async function listConnectors(): Promise<Connector[]> {
  const res = await fetch(`${API_BASE}/api/connectors`, withCreds);
  if (!res.ok) throw new Error(`Failed to load connectors (${res.status})`);
  return ((await res.json()) as { connectors: Connector[] }).connectors;
}
export function testSource(input: CreateSourceRequest) {
  return post<{ ok: boolean; entities?: string[]; error?: string }>('/api/sources/test', input);
}
export function createSource(input: CreateSourceRequest) {
  return post<{ source: DataSource }>('/api/sources', input);
}
export interface UploadPreview {
  name: string;
  columns: number;
  rows: number;
}
export interface DocumentPreview {
  pageCount: number;
  passages: number;
  preview: string;
}
export interface UploadPreviewResult {
  tables: UploadPreview[];
  document: DocumentPreview | null;
}
/** Parse an uploaded file without saving it — returns the tables or document it detected. */
export async function previewUpload(file: File): Promise<UploadPreviewResult> {
  const url = `${API_BASE}/api/sources/upload?dryRun=1&filename=${encodeURIComponent(file.name)}`;
  const res = await fetch(url, { method: 'POST', credentials: 'include', body: file });
  const data = (await res.json().catch(() => ({}))) as {
    tables?: UploadPreview[];
    document?: DocumentPreview;
    error?: string;
  };
  if (!res.ok) throw new Error(data.error ?? `Could not read the file (${res.status})`);
  return { tables: data.tables ?? [], document: data.document ?? null };
}
/** Upload a file, convert it to a queryable source, and index it. */
export async function uploadSource(
  file: File,
  opts: { name: string; instructions?: string },
): Promise<DataSource> {
  const params = new URLSearchParams({ filename: file.name, name: opts.name });
  if (opts.instructions) params.set('instructions', opts.instructions);
  const res = await fetch(`${API_BASE}/api/sources/upload?${params.toString()}`, {
    method: 'POST',
    credentials: 'include',
    body: file,
  });
  const data = (await res.json().catch(() => ({}))) as { source?: DataSource; error?: string };
  if (!res.ok || !data.source) throw new Error(data.error ?? `Upload failed (${res.status})`);
  return data.source;
}

export async function updateSource(id: string, input: UpdateSourceRequest): Promise<DataSource> {
  const res = await fetch(`${API_BASE}/api/sources/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(input),
  });
  const data = (await res.json().catch(() => ({}))) as { source?: DataSource; error?: string };
  if (!res.ok || !data.source) throw new Error(data.error ?? `Failed to update source (${res.status})`);
  return data.source;
}
/** What the assistant has indexed for a source: tables, columns, descriptions. */
export async function getSourceSchema(id: string): Promise<SchemaDetailResponse> {
  const res = await fetch(`${API_BASE}/api/sources/${encodeURIComponent(id)}/schema`, withCreds);
  if (!res.ok) throw new Error(`Failed to load schema (${res.status})`);
  return (await res.json()) as SchemaDetailResponse;
}
/** Re-index a source (incremental — only changed tables are re-embedded). */
export async function reindexSource(id: string, force = false): Promise<ReindexResponse> {
  const url = `${API_BASE}/api/sources/${encodeURIComponent(id)}/reindex${force ? '?force=1' : ''}`;
  const res = await fetch(url, { method: 'POST', credentials: 'include' });
  const data = (await res.json().catch(() => ({}))) as ReindexResponse & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Re-index failed (${res.status})`);
  return data;
}
export async function deleteSource(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/sources/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  if (!res.ok) throw new Error(`Failed to remove source (${res.status})`);
}

// ------------------------------------------------------------- conversations
export async function listConversations(): Promise<ConversationSummary[]> {
  const res = await fetch(`${API_BASE}/api/conversations`, withCreds);
  if (!res.ok) throw new Error(`Failed to load chats (${res.status})`);
  return ((await res.json()) as { conversations: ConversationSummary[] }).conversations;
}
export async function getConversation(id: string): Promise<ConversationDetail> {
  const res = await fetch(`${API_BASE}/api/conversations/${encodeURIComponent(id)}`, withCreds);
  if (!res.ok) throw new Error(`Failed to load chat (${res.status})`);
  return (await res.json()) as ConversationDetail;
}
export async function deleteConversation(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/conversations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  if (!res.ok) throw new Error(`Failed to delete chat (${res.status})`);
}

// -------------------------------------------------------------------- export
/** Download a result as a real .xlsx (generated server-side via exceljs). */
export async function downloadXlsx(filename: string, columns: ColumnMeta[], rows: Row[]): Promise<void> {
  const res = await fetch(`${API_BASE}/api/export/xlsx`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, columns: columns.map((c) => c.name), rows }),
  });
  if (!res.ok) throw new Error(`Excel export failed (${res.status})`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// -------------------------------------------------------------------- audit
export async function listAudit(): Promise<AuditEntry[]> {
  const res = await fetch(`${API_BASE}/api/audit`, withCreds);
  if (!res.ok) throw new Error(`Failed to load audit log (${res.status})`);
  return ((await res.json()) as { entries: AuditEntry[] }).entries;
}

// ------------------------------------------------------------------- accuracy
export async function markCorrect(input: CreateEvalRequest): Promise<void> {
  const res = await fetch(`${API_BASE}/api/evals`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(`Failed to save test (${res.status})`);
}
export async function listEvals(): Promise<EvalCase[]> {
  const res = await fetch(`${API_BASE}/api/evals`, withCreds);
  if (!res.ok) throw new Error(`Failed to load tests (${res.status})`);
  return ((await res.json()) as { cases: EvalCase[] }).cases;
}
export async function deleteEval(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/evals/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  if (!res.ok) throw new Error(`Failed to delete test (${res.status})`);
}
export async function runEvals(): Promise<EvalRunResponse> {
  const res = await fetch(`${API_BASE}/api/evals/run`, { method: 'POST', credentials: 'include' });
  if (!res.ok) throw new Error(`Run failed (${res.status})`);
  return (await res.json()) as EvalRunResponse;
}

// -------------------------------------------------------------------- auth
export interface MeResponse {
  user: User | null;
  authDisabled?: boolean;
}

export async function fetchMe(): Promise<MeResponse> {
  const res = await fetch(`${API_BASE}/api/auth/me`, withCreds);
  if (res.status === 401) return { user: null };
  if (!res.ok) throw new Error(`auth check failed (${res.status})`);
  return (await res.json()) as MeResponse;
}

export async function login(email: string, password: string): Promise<User> {
  const res = await fetch(`${API_BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ email, password }),
  });
  const body = (await res.json().catch(() => ({}))) as { user?: User; error?: string };
  if (!res.ok || !body.user) throw new Error(body.error ?? 'Login failed');
  return body.user;
}

export async function logout(): Promise<void> {
  await fetch(`${API_BASE}/api/auth/logout`, { method: 'POST', credentials: 'include' });
}

/** Fetch the registered data sources (with index status). */
export async function fetchSources(): Promise<ListSourcesResponse> {
  const res = await fetch(`${API_BASE}/api/sources`, withCreds);
  if (!res.ok) throw new Error(`Failed to load sources (${res.status})`);
  return (await res.json()) as ListSourcesResponse;
}

export interface AskHandlers {
  onEvent: (event: StreamEvent) => void;
  /** Conversation to append to; omit to start a new one (server creates it). */
  conversationId?: string;
  sourceId?: string;
  signal?: AbortSignal;
}

/**
 * POST a question and consume the Server-Sent Events stream, invoking `onEvent`
 * for every parsed StreamEvent. Resolves when the stream ends.
 */
export async function askStream(question: string, handlers: AskHandlers): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/ask`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question,
        ...(handlers.sourceId ? { sourceId: handlers.sourceId } : {}),
        ...(handlers.conversationId ? { conversationId: handlers.conversationId } : {}),
      }),
      ...(handlers.signal ? { signal: handlers.signal } : {}),
    });
  } catch (err) {
    handlers.onEvent({ type: 'error', message: (err as Error).message });
    return;
  }

  if (!res.ok || !res.body) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      /* ignore */
    }
    handlers.onEvent({ type: 'error', message });
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  // Parse the SSE framing: events are separated by a blank line; we read the
  // `data:` payload of each and JSON-parse it into a StreamEvent.
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const rawEvent = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const dataLine = rawEvent.split('\n').find((line) => line.startsWith('data:'));
      if (dataLine) {
        const json = dataLine.slice(5).trim();
        if (json) {
          try {
            handlers.onEvent(JSON.parse(json) as StreamEvent);
          } catch {
            /* skip malformed frame */
          }
        }
      }
      boundary = buffer.indexOf('\n\n');
    }
  }
}
