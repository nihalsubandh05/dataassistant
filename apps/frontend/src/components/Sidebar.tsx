import type { DataSource, User } from '@ttsr/shared';
import type { Turn } from '../types.js';

export const EXAMPLE_QUESTIONS = [
  'Top 5 products by revenue in the last 90 days',
  'Which regions have the most customers?',
  'Show monthly revenue trend over the last 12 months',
  'Which brands have the highest average rating?',
  'Top 10 most reviewed products',
  'Average discount by product category',
];

const ENGINE_LABELS: Record<string, string> = {
  postgres: 'Postgres',
  'postgres-compatible': 'Postgres',
  mongodb: 'MongoDB',
  sqlite: 'SQLite',
  mysql: 'MySQL',
};

function engineLabel(engine: string): string {
  return ENGINE_LABELS[engine] ?? engine;
}

interface Props {
  sources: DataSource[];
  turns: Turn[];
  disabled: boolean;
  isDev: boolean;
  user: User | null;
  onExample: (q: string) => void;
  onSelectTurn: (id: string) => void;
  onLogout: () => void;
  onOpenSettings: () => void;
}

export function Sidebar({
  sources,
  turns,
  disabled,
  isDev,
  user,
  onExample,
  onSelectTurn,
  onLogout,
  onOpenSettings,
}: Props) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand__mark" aria-hidden>
          ▦
        </div>
        <div>
          <h1>Data Assistant</h1>
          <p>Text-to-SQL · RAG</p>
        </div>
      </div>

      {sources.length > 0 && (
        <div className="panel">
          <h2>Data sources</h2>
          <div className="sources">
            {sources.map((s) => (
              <div key={s.id} className="source-card">
                <div className="source-card__row">
                  <span className={`dot ${s.indexedChunks > 0 ? 'dot--ok' : 'dot--warn'}`} />
                  <span>{s.name}</span>
                  <span className="engine-pill">{engineLabel(s.engine)}</span>
                </div>
                <div className="source-card__meta">
                  {s.indexedChunks > 0
                    ? `${s.indexedChunks} ${s.engine === 'mongodb' ? 'collections' : 'tables'} indexed`
                    : 'not indexed yet'}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="panel">
        <h2>Try asking</h2>
        <ul className="examples">
          {EXAMPLE_QUESTIONS.map((q) => (
            <li key={q}>
              <button type="button" disabled={disabled} onClick={() => onExample(q)}>
                {q}
              </button>
            </li>
          ))}
        </ul>
      </div>

      {turns.length > 0 && (
        <div className="panel panel--history">
          <h2>History</h2>
          <ul className="history">
            {turns.map((t) => (
              <li key={t.id}>
                <button type="button" onClick={() => onSelectTurn(t.id)} title={t.question}>
                  {t.question}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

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
        <div className="sidebar__footer">Data Assistant{isDev ? ' · dev mode' : ''}</div>
      </div>
    </aside>
  );
}
