import type { DataSource, User } from '@ttsr/shared';
import { useEffect, useRef, useState } from 'react';
import { fetchMe, fetchSources, logout } from './api.js';
import { AdminUsers } from './components/AdminUsers.js';
import { Login } from './components/Login.js';
import { Sidebar } from './components/Sidebar.js';
import { TurnCard } from './components/TurnCard.js';
import { useAsk } from './useAsk.js';

/** Developer mode reveals the generated query + token/cost. Off for end users. */
function detectDevMode(): boolean {
  const params = new URLSearchParams(window.location.search);
  if (params.get('dev') === '1') localStorage.setItem('devMode', '1');
  if (params.get('dev') === '0') localStorage.removeItem('devMode');
  return localStorage.getItem('devMode') === '1';
}

function EmptyState() {
  return (
    <div className="empty-state">
      <h2>Ask a question in plain English</h2>
      <p>
        The system routes to the right data source(s), retrieves the relevant schema, generates a
        query, validates it (read-only, allowlisted), runs it, and summarises the result. Follow-up
        questions work — try “…and just the top 3?”. Pick an example on the left or type your own.
      </p>
    </div>
  );
}

export function App() {
  const { turns, ask, isStreaming } = useAsk();
  const [sources, setSources] = useState<DataSource[]>([]);
  const [input, setInput] = useState('');
  const isDev = detectDevMode();
  const messagesRef = useRef<HTMLDivElement>(null);

  // --- auth ---
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authDisabled, setAuthDisabled] = useState(false);
  const [showAdmin, setShowAdmin] = useState(false);

  useEffect(() => {
    fetchMe()
      .then((r) => {
        setUser(r.user);
        setAuthDisabled(Boolean(r.authDisabled));
      })
      .catch(() => setUser(null))
      .finally(() => setAuthChecked(true));
  }, []);

  const authed = Boolean(user) || authDisabled;

  useEffect(() => {
    if (!authed) return;
    fetchSources()
      .then((r) => setSources(r.sources))
      .catch(() => setSources([]));
  }, [authed]);

  useEffect(() => {
    const el = messagesRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [turns]);

  if (!authChecked) return <div className="app-loading">Loading…</div>;
  if (!authed) return <Login onLoggedIn={setUser} />;

  const submit = (raw: string) => {
    const question = raw.trim();
    if (!question || isStreaming) return;
    setInput('');
    void ask(question);
  };

  const selectTurn = (id: string) => {
    document.getElementById(`turn-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleLogout = async () => {
    await logout();
    setUser(null);
  };

  return (
    <div className="app">
      <Sidebar
        sources={sources}
        turns={turns}
        disabled={isStreaming}
        isDev={isDev}
        user={user}
        onExample={submit}
        onSelectTurn={selectTurn}
        onLogout={handleLogout}
        onManageUsers={() => setShowAdmin(true)}
      />

      <main className="main">
        <div className="messages" ref={messagesRef}>
          {turns.length === 0 ? (
            <EmptyState />
          ) : (
            turns.map((t) => <TurnCard key={t.id} turn={t} isDev={isDev} />)
          )}
        </div>

        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            submit(input);
          }}
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask a question about your data…"
            aria-label="Question"
            autoFocus
          />
          <button type="submit" disabled={isStreaming || !input.trim()}>
            {isStreaming ? 'Working…' : 'Ask'}
          </button>
        </form>
      </main>

      {showAdmin && <AdminUsers onClose={() => setShowAdmin(false)} />}
    </div>
  );
}
