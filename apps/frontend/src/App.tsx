import type { DataSource, User } from '@ttsr/shared';
import { useEffect, useRef, useState } from 'react';
import { fetchMe, fetchSetupStatus, fetchSources, logout } from './api.js';
import { AcceptInvite } from './components/AcceptInvite.js';
import { Onboarding } from './components/Onboarding.js';
import { Settings } from './components/Settings.js';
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

  // --- routing (no router lib — one special path for invitations) ---
  const isAcceptInvite = window.location.pathname === '/accept-invite';
  const inviteToken = new URLSearchParams(window.location.search).get('token') ?? '';

  // --- auth ---
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authDisabled, setAuthDisabled] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [signupEnabled, setSignupEnabled] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  useEffect(() => {
    fetchMe()
      .then((r) => {
        setUser(r.user);
        setAuthDisabled(Boolean(r.authDisabled));
      })
      .catch(() => setUser(null))
      .finally(() => setAuthChecked(true));
    fetchSetupStatus()
      .then((s) => {
        setNeedsSetup(s.needsSetup);
        setSignupEnabled(s.signupEnabled);
      })
      .catch(() => {});
  }, []);

  const authed = Boolean(user) || authDisabled;

  const loadSources = () => {
    fetchSources()
      .then((r) => setSources(r.sources))
      .catch(() => setSources([]));
  };

  useEffect(() => {
    if (!authed) return;
    loadSources();
  }, [authed]);

  useEffect(() => {
    const el = messagesRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [turns]);

  // After a successful login/signup/accept, drop back to the app root.
  const onLoggedIn = (u: User) => {
    setUser(u);
    setNeedsSetup(false);
    if (window.location.pathname !== '/') window.history.replaceState({}, '', '/');
  };

  if (isAcceptInvite && !authed) {
    return <AcceptInvite token={inviteToken} onLoggedIn={onLoggedIn} />;
  }

  if (!authChecked) return <div className="app-loading">Loading…</div>;
  if (!authed) {
    return (
      <Onboarding needsSetup={needsSetup} signupEnabled={signupEnabled} onLoggedIn={onLoggedIn} />
    );
  }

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
        onOpenSettings={() => setShowSettings(true)}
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

      {showSettings && (
        <Settings
          user={user}
          onClose={() => setShowSettings(false)}
          onSourcesChanged={loadSources}
        />
      )}
    </div>
  );
}
