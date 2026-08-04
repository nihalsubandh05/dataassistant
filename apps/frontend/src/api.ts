import type {
  AuditEntry,
  ColumnMeta,
  Connector,
  CreateEvalRequest,
  EvalCase,
  EvalRunResponse,
  ConversationDetail,
  ConversationSummary,
  CreateScheduleRequest,
  CreateSourceRequest,
  Schedule,
  UpdateScheduleRequest,
  DataSource,
  AddTileRequest,
  CreateDashboardRequest,
  DashboardDetail,
  DashboardsResponse,
  DashboardSummary,
  ListSourcesResponse,
  LlmConfig,
  LlmTestResult,
  Member,
  Metric,
  MetricsResponse,
  UpdateLlmConfigRequest,
  OrgSummary,
  PinTileRequest,
  ReindexResponse,
  Row,
  SchemaDetailResponse,
  SsoConfig,
  SsoLookupResponse,
  StreamEvent,
  Tile,
  TileData,
  TileMessage,
  UpdateSsoConfigRequest,
  UpdateDashboardRequest,
  UpdateSourceRequest,
  UpdateTileRequest,
  UpsertMetricRequest,
  UsageResponse,
  UsageStats,
  User,
  UserRole,
} from '@dataassistant/shared';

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
/**
 * Signup returns either a "check your email" result (when email verification is
 * enabled) or a full session (self-host without an email provider — auto-verified).
 */
export interface PendingVerification {
  needsVerification: true;
  email: string;
}
export type SignupResult = PendingVerification | AuthResult;
export function signup(input: { organizationName: string; email: string; password: string; name?: string }) {
  return post<SignupResult>('/api/auth/signup', input);
}
export function resendVerification(email: string) {
  return post<{ ok: true }>('/api/auth/resend-verification', { email });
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
/** Set a member's row-security attributes (admin-only). */
export async function updateUserAttributes(userId: string, attributes: Record<string, string>): Promise<Record<string, string>> {
  const res = await fetch(`${API_BASE}/api/auth/users/${encodeURIComponent(userId)}/attributes`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ attributes }),
  });
  const data = (await res.json().catch(() => ({}))) as { attributes?: Record<string, string>; error?: string };
  if (!res.ok) throw new Error(data.error ?? `Failed to save attributes (${res.status})`);
  return data.attributes ?? {};
}
export function inviteMember(email: string, role: UserRole) {
  return post<{ invitation: { email: string; role: UserRole }; inviteUrl: string }>('/api/auth/invitations', {
    email,
    role,
  });
}
/** Change a member's role in the active org (admin; owner for owner changes). */
export async function changeMemberRole(userId: string, role: UserRole): Promise<UserRole> {
  const res = await fetch(`${API_BASE}/api/auth/members/${encodeURIComponent(userId)}/role`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ role }),
  });
  const data = (await res.json().catch(() => ({}))) as { role?: UserRole; error?: string };
  if (!res.ok) throw new Error(data.error ?? `Failed to change role (${res.status})`);
  return data.role ?? role;
}
/** Remove a member from the active org. */
export async function removeMember(userId: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/auth/members/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Failed to remove member (${res.status})`);
  }
}

// --------------------------------------------------------------- usage & limits
export async function getUsage(): Promise<UsageResponse> {
  const res = await fetch(`${API_BASE}/api/usage`, withCreds);
  if (!res.ok) throw new Error(`Failed to load usage (${res.status})`);
  return (await res.json()) as UsageResponse;
}
/** Owner-only: set (or clear with null) the org's daily limit overrides. */
export async function setOrgLimits(limits: {
  dailyQuestions?: number | null;
  dailyCostUsd?: number | null;
}): Promise<UsageResponse> {
  const res = await fetch(`${API_BASE}/api/usage/limits`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(limits),
  });
  const data = (await res.json().catch(() => ({}))) as UsageResponse & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Failed to save limits (${res.status})`);
  return data;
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

// ------------------------------------------------------------------- metrics
/** Admin-defined definitions of a concept (e.g. "revenue") for one source. */
export async function listMetrics(sourceId: string): Promise<Metric[]> {
  const res = await fetch(`${API_BASE}/api/sources/${encodeURIComponent(sourceId)}/metrics`, withCreds);
  if (!res.ok) throw new Error(`Failed to load metrics (${res.status})`);
  return ((await res.json()) as MetricsResponse).metrics;
}
export async function saveMetric(sourceId: string, input: UpsertMetricRequest): Promise<Metric> {
  const res = await fetch(`${API_BASE}/api/sources/${encodeURIComponent(sourceId)}/metrics`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(input),
  });
  const data = (await res.json().catch(() => ({}))) as { metric?: Metric; error?: string };
  if (!res.ok || !data.metric) throw new Error(data.error ?? `Failed to save metric (${res.status})`);
  return data.metric;
}
export async function deleteMetric(sourceId: string, metricId: number): Promise<void> {
  const res = await fetch(
    `${API_BASE}/api/sources/${encodeURIComponent(sourceId)}/metrics/${metricId}`,
    { method: 'DELETE', credentials: 'include' },
  );
  if (!res.ok) throw new Error(`Failed to remove metric (${res.status})`);
}

// ---------------------------------------------------------------- dashboards
async function req<T>(path: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    credentials: 'include',
    ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error((data.error as string) ?? `Request failed (${res.status})`);
  return data as T;
}

export async function listDashboards(): Promise<DashboardSummary[]> {
  return (await req<DashboardsResponse>('/api/dashboards', 'GET')).dashboards;
}
export async function getDashboard(id: number): Promise<DashboardDetail> {
  return req<DashboardDetail>(`/api/dashboards/${id}`, 'GET');
}
export async function createDashboard(input: CreateDashboardRequest): Promise<DashboardSummary> {
  return (await req<{ dashboard: DashboardSummary }>('/api/dashboards', 'POST', input)).dashboard;
}
export async function updateDashboard(id: number, input: UpdateDashboardRequest): Promise<DashboardSummary> {
  return (await req<{ dashboard: DashboardSummary }>(`/api/dashboards/${id}`, 'PATCH', input)).dashboard;
}
export async function deleteDashboard(id: number): Promise<void> {
  await req(`/api/dashboards/${id}`, 'DELETE');
}
export async function addTile(dashboardId: number, input: AddTileRequest): Promise<{ tile: Tile; data: TileData }> {
  return req(`/api/dashboards/${dashboardId}/tiles`, 'POST', input);
}
export async function pinTile(dashboardId: number, input: PinTileRequest): Promise<{ tile: Tile; data: TileData }> {
  return req(`/api/dashboards/${dashboardId}/tiles/pin`, 'POST', input);
}
export async function updateTile(dashboardId: number, tileId: number, input: UpdateTileRequest): Promise<Tile> {
  return (await req<{ tile: Tile }>(`/api/dashboards/${dashboardId}/tiles/${tileId}`, 'PATCH', input)).tile;
}
// ------------------------------------------------------------------- schedules
export async function listSchedules(): Promise<Schedule[]> {
  return (await req<{ schedules: Schedule[] }>('/api/schedules', 'GET')).schedules;
}
export function createSchedule(input: CreateScheduleRequest): Promise<Schedule> {
  return req('/api/schedules', 'POST', input);
}
export function updateSchedule(id: string, input: UpdateScheduleRequest): Promise<Schedule> {
  return req(`/api/schedules/${encodeURIComponent(id)}`, 'PATCH', input);
}
export async function deleteScheduleById(id: string): Promise<void> {
  await req(`/api/schedules/${encodeURIComponent(id)}`, 'DELETE');
}

export async function deleteTile(dashboardId: number, tileId: number): Promise<void> {
  await req(`/api/dashboards/${dashboardId}/tiles/${tileId}`, 'DELETE');
}
/** Refresh a tile: re-run its frozen query under the viewer's scope (no LLM). */
export async function runTile(dashboardId: number, tileId: number): Promise<TileData> {
  return req<TileData>(`/api/dashboards/${dashboardId}/tiles/${tileId}/run`, 'POST', {});
}
export async function getTileMessages(dashboardId: number, tileId: number): Promise<TileMessage[]> {
  return (await req<{ messages: TileMessage[] }>(`/api/dashboards/${dashboardId}/tiles/${tileId}/messages`, 'GET')).messages;
}
/** Refine a tile conversationally; may change its query/result. */
export async function tileChat(
  dashboardId: number,
  tileId: number,
  message: string,
): Promise<{ tile: Tile; data: TileData | null; reply: string; changed: boolean }> {
  return req(`/api/dashboards/${dashboardId}/tiles/${tileId}/chat`, 'POST', { message });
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
export async function fetchUsageStats(days = 30): Promise<UsageStats> {
  const res = await fetch(`${API_BASE}/api/audit/stats?days=${days}`, withCreds);
  if (!res.ok) throw new Error(`Failed to load usage (${res.status})`);
  return (await res.json()) as UsageStats;
}
/** Same-origin download URL for the audit CSV (cookie auth applies). */
export const auditCsvUrl = `${API_BASE}/api/audit/export.csv`;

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

// ------------------------------------------------------------------------ SSO
/** Does this email's domain have SSO configured? */
export async function ssoLookup(email: string): Promise<SsoLookupResponse> {
  const res = await fetch(`${API_BASE}/api/auth/sso/lookup?email=${encodeURIComponent(email)}`);
  if (!res.ok) return { available: false, enforced: false };
  return (await res.json()) as SsoLookupResponse;
}
/** URL that begins the OIDC redirect for a work email (navigate the browser to it). */
export function ssoStartUrl(email: string): string {
  return `${API_BASE}/api/auth/sso/start?email=${encodeURIComponent(email)}`;
}
/** Admin: read the current org's SSO config (no secret). */
export async function getSsoConfig(): Promise<SsoConfig> {
  const res = await fetch(`${API_BASE}/api/auth/sso/config`, withCreds);
  if (!res.ok) throw new Error(`Failed to load SSO config (${res.status})`);
  return (await res.json()) as SsoConfig;
}
/** Admin: create/update the org's SSO config. */
export async function saveSsoConfig(input: UpdateSsoConfigRequest): Promise<SsoConfig> {
  const res = await fetch(`${API_BASE}/api/auth/sso/config`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(input),
  });
  const data = (await res.json().catch(() => ({}))) as SsoConfig & { error?: string };
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `Failed to save SSO (${res.status})`);
  return data;
}

// -------------------------------------------------------------- bring-your-own LLM
export async function getLlmConfig(): Promise<LlmConfig> {
  const res = await fetch(`${API_BASE}/api/llm/config`, withCreds);
  if (!res.ok) throw new Error(`Failed to load model config (${res.status})`);
  return (await res.json()) as LlmConfig;
}
export async function saveLlmConfig(input: UpdateLlmConfigRequest): Promise<LlmConfig> {
  const res = await fetch(`${API_BASE}/api/llm/config`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(input),
  });
  const data = (await res.json().catch(() => ({}))) as LlmConfig & { error?: string };
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `Failed to save model (${res.status})`);
  return data;
}
export async function testLlm(input: UpdateLlmConfigRequest): Promise<LlmTestResult> {
  return post<LlmTestResult>('/api/llm/test', input);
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
