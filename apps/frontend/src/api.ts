import type { CreateUserRequest, ListSourcesResponse, StreamEvent, User } from '@ttsr/shared';

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '';

// All requests send the session cookie.
const withCreds: RequestInit = { credentials: 'include' };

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

export async function listUsers(): Promise<User[]> {
  const res = await fetch(`${API_BASE}/api/auth/users`, withCreds);
  if (!res.ok) throw new Error(`Failed to load users (${res.status})`);
  return ((await res.json()) as { users: User[] }).users;
}

export async function createUser(input: CreateUserRequest): Promise<User> {
  const res = await fetch(`${API_BASE}/api/auth/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { user?: User; error?: string };
  if (!res.ok || !body.user) throw new Error(body.error ?? 'Failed to create user');
  return body.user;
}

/** Fetch the registered data sources (with index status). */
export async function fetchSources(): Promise<ListSourcesResponse> {
  const res = await fetch(`${API_BASE}/api/sources`, withCreds);
  if (!res.ok) throw new Error(`Failed to load sources (${res.status})`);
  return (await res.json()) as ListSourcesResponse;
}

export interface AskHandlers {
  onEvent: (event: StreamEvent) => void;
  sessionId?: string;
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
      headers: {
        'Content-Type': 'application/json',
        ...(handlers.sessionId ? { 'x-session-id': handlers.sessionId } : {}),
      },
      body: JSON.stringify({
        question,
        ...(handlers.sourceId ? { sourceId: handlers.sourceId } : {}),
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
