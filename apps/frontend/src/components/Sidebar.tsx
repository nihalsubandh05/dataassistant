import type { ConversationSummary, User } from '@dataassistant/shared';

interface Props {
  conversations: ConversationSummary[];
  currentConversationId: string | null;
  user: User | null;
  isDev: boolean;
  onNewChat: () => void;
  onSelectConversation: (id: string) => void;
  onDeleteConversation: (id: string) => void;
  onLogout: () => void;
  onOpenSettings: () => void;
  onOpenDashboards: () => void;
  onDashboards: boolean;
}

export function Sidebar({
  conversations,
  currentConversationId,
  user,
  isDev,
  onNewChat,
  onSelectConversation,
  onDeleteConversation,
  onLogout,
  onOpenSettings,
  onOpenDashboards,
  onDashboards,
}: Props) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand__mark" aria-hidden>
          ▦
        </div>
        <div>
          <h1>Data Assistant</h1>
          <p>Ask your company data</p>
        </div>
      </div>

      <button type="button" className="new-chat" onClick={onNewChat}>
        <span aria-hidden>＋</span> New chat
      </button>

      <button
        type="button"
        className={`nav-link ${onDashboards ? 'is-active' : ''}`}
        onClick={onOpenDashboards}
      >
        <span aria-hidden>▦</span> Dashboards
      </button>

      <div className="panel panel--history">
        <h2>Chats</h2>
        {conversations.length === 0 ? (
          <p className="sidebar__empty">Your conversations will appear here.</p>
        ) : (
          <ul className="conversations">
            {conversations.map((c) => (
              <li
                key={c.id}
                className={`conversation ${c.id === currentConversationId ? 'is-active' : ''}`}
              >
                <button
                  type="button"
                  className="conversation__open"
                  onClick={() => onSelectConversation(c.id)}
                  title={c.title}
                >
                  {c.title}
                </button>
                <button
                  type="button"
                  className="conversation__del"
                  aria-label="Delete chat"
                  title="Delete chat"
                  onClick={() => onDeleteConversation(c.id)}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="sidebar__account">
        {user && (
          <div className="account">
            <div className="account__info">
              <span className="account__email">{user.email}</span>
              <span className={`role-pill role-pill--${user.role}`}>{user.role}</span>
            </div>
            <div className="account__actions">
              {(user.role === 'admin' || user.role === 'owner') && (
                <button type="button" onClick={onOpenSettings}>
                  Settings
                </button>
              )}
              <button type="button" onClick={onLogout}>
                Sign out
              </button>
            </div>
          </div>
        )}
        <div className="sidebar__footer">Read-only · your data is never modified{isDev ? ' · dev' : ''}</div>
      </div>
    </aside>
  );
}
