import type { ConversationSummary, DataSource, User } from '@dataassistant/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  deleteConversation,
  fetchMe,
  fetchSetupStatus,
  fetchSources,
  getConversation,
  listConversations,
  logout,
} from './api.js';
import { AcceptInvite } from './components/AcceptInvite.js';
import { Dashboards } from './components/Dashboards.js';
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

const EXAMPLE_QUESTIONS = [
  'Give me a summary of what’s in this data',
  'What are the top 5 records by value?',
  'How many are there, broken down by category?',
  'Show the trend over the last few months',
];

function EmptyState({
  sources,
  onExample,
}: {
  sources: DataSource[];
  onExample: (q: string) => void;
}) {
  return (
    <div className="empty-state">
      <div className="empty-state__mark" aria-hidden>
        ▦
      </div>
      <h2>Ask your company data in plain English</h2>
      {sources.length > 0 ? (
        <p className="empty-state__sources">
          Connected: {sources.map((s) => s.name).join(' · ')}
        </p>
      ) : (
        <p className="empty-state__sources">No data connected yet — an admin can add a source in Settings.</p>
      )}
      <div className="example-cards">
        {EXAMPLE_QUESTIONS.map((q) => (
          <button key={q} type="button" className="example-card" onClick={() => onExample(q)}>
            {q}
          </button>
        ))}
      </div>
      <p className="empty-state__trust">Answers are read-only — your data is never modified.</p>
    </div>
  );
}

export function App() {
  const [sources, setSources] = useState<DataSource[]>([]);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [input, setInput] = useState('');
  const isDev = detectDevMode();
  const messagesRef = useRef<HTMLDivElement>(null);
  const messagesInnerRef = useRef<HTMLDivElement>(null);
  // Whether to keep the view pinned to the bottom. True unless the user has
  // scrolled up to read; a new question re-pins.
  const stickToBottom = useRef(true);

  const refreshConversations = useCallback(() => {
    listConversations()
      .then(setConversations)
      .catch(() => setConversations([]));
  }, []);

  const { turns, ask, isStreaming, conversationId, newChat, loadConversation } =
    useAsk(refreshConversations);
  const convRef = useRef(conversationId);
  convRef.current = conversationId;

  // --- routing (no router lib — path-based pages: /c/:id, /settings, /accept-invite) ---
  const [path, setPath] = useState(window.location.pathname);
  const inviteToken = new URLSearchParams(window.location.search).get('token') ?? '';
  const navigate = (to: string) => {
    if (window.location.pathname !== to) window.history.pushState({}, '', to);
    setPath(to);
  };
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  /** The conversation id the URL points at (/c/:id), or null. */
  const routeConvId = path.startsWith('/c/') ? decodeURIComponent(path.slice(3)) : null;
  /** Dashboards route: /dashboards (list) or /dashboards/:id (one board). */
  const onDashboards = path === '/dashboards' || path.startsWith('/dashboards/');
  const routeDashboardId = path.startsWith('/dashboards/') ? Number(path.slice('/dashboards/'.length)) : null;

  // --- auth ---
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authDisabled, setAuthDisabled] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [signupEnabled, setSignupEnabled] = useState(false);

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
    refreshConversations();
  }, [authed, refreshConversations]);

  // URL → state: load the conversation the URL points at (deep link / reload /
  // back-forward). Root path with a chat still open clears to a new chat.
  useEffect(() => {
    if (!authed) return;
    if (routeConvId && routeConvId !== convRef.current) {
      getConversation(routeConvId)
        .then((c) => loadConversation(c.id, c.messages))
        .catch(() => {
          window.history.replaceState({}, '', '/');
          setPath('/');
        });
    } else if (!routeConvId && convRef.current && path === '/') {
      newChat();
    }
  }, [routeConvId, authed, path, loadConversation, newChat]);

  // state → URL: when a new conversation is created (first message of a new
  // chat), reflect it in the URL so a reload restores it. replaceState keeps
  // history clean (the empty "/" becomes "/c/:id").
  useEffect(() => {
    // Only sync the URL while on a chat view — otherwise this would drag the user
    // back to the conversation when they navigate to /settings (or /accept-invite).
    const onChatView = path === '/' || path.startsWith('/c/');
    if (onChatView && conversationId && routeConvId !== conversationId) {
      window.history.replaceState({}, '', `/c/${conversationId}`);
      setPath(`/c/${conversationId}`);
    }
  }, [conversationId, routeConvId, path]);

  // Track whether the user is near the bottom (so we don't yank them up while
  // they're reading scrollback).
  useEffect(() => {
    const el = messagesRef.current;
    if (!el) return;
    const onScroll = () => {
      stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [authed]);

  // Keep the view pinned to the bottom as content grows — streaming tokens,
  // tables, and charts that render a few frames late — via a ResizeObserver on
  // the message list. This is what actually keeps the latest answer in view.
  useEffect(() => {
    const el = messagesRef.current;
    const inner = messagesInnerRef.current;
    if (!el || !inner) return;
    const pin = () => {
      if (stickToBottom.current) el.scrollTop = el.scrollHeight;
    };
    pin(); // catch up immediately (e.g. a conversation loaded from its URL)
    const ro = new ResizeObserver(pin);
    ro.observe(inner);
    return () => ro.disconnect();
  }, [authed]);

  const onLoggedIn = (u: User) => {
    setUser(u);
    setNeedsSetup(false);
    window.history.replaceState({}, '', '/');
    setPath('/');
  };

  if (path === '/accept-invite' && !authed) {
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
    stickToBottom.current = true; // a new question always jumps to the bottom
    void ask(question);
  };

  // Navigating is enough — the URL→state effect loads the conversation.
  const openConversation = (id: string) => navigate(`/c/${id}`);
  const startNewChat = () => {
    newChat();
    navigate('/');
  };

  const removeConversation = async (id: string) => {
    await deleteConversation(id).catch(() => {});
    if (id === conversationId) startNewChat();
    refreshConversations();
  };

  const handleLogout = async () => {
    await logout();
    setUser(null);
    newChat();
    navigate('/');
  };

  // Settings is its own page (role-gated). Guard so a non-admin URL just redirects.
  if (path === '/settings') {
    if (user && (user.role === 'owner' || user.role === 'admin')) {
      return (
        <Settings
          user={user}
          onClose={() => navigate(conversationId ? `/c/${conversationId}` : '/')}
          onSourcesChanged={loadSources}
        />
      );
    }
    return (
      <div className="app-loading">
        Not authorized. <button onClick={() => navigate('/')}>Back to chat</button>
      </div>
    );
  }

  return (
    <div className="app">
      <Sidebar
        conversations={conversations}
        currentConversationId={conversationId}
        user={user}
        isDev={isDev}
        onNewChat={startNewChat}
        onSelectConversation={openConversation}
        onDeleteConversation={removeConversation}
        onLogout={handleLogout}
        onOpenSettings={() => navigate('/settings')}
        onOpenDashboards={() => navigate('/dashboards')}
        onDashboards={onDashboards}
      />

      {onDashboards ? (
        <main className="main main--scroll">
          <Dashboards dashboardId={routeDashboardId} user={user} onNavigate={navigate} />
        </main>
      ) : (
        <main className="main">
          <div className={`messages${turns.length === 0 ? ' messages--empty' : ''}`} ref={messagesRef}>
            <div className="messages__inner" ref={messagesInnerRef}>
              {turns.length === 0 ? (
                <EmptyState sources={sources} onExample={submit} />
              ) : (
                turns.map((t, i) => (
                  <TurnCard
                    key={t.id}
                    turn={t}
                    isDev={isDev}
                    canMarkCorrect={user?.role === 'owner' || user?.role === 'admin'}
                    conversationId={conversationId}
                    messageIndex={i}
                  />
                ))
              )}
            </div>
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
      )}
    </div>
  );
}
