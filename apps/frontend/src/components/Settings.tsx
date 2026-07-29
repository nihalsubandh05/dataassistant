import type {
  AuditEntry,
  Connector,
  DataSource,
  EvalCase,
  Member,
  SchemaDetailResponse,
  User,
  UserRole,
} from '@ttsr/shared';
import { useEffect, useMemo, useState } from 'react';
import type { UploadPreviewResult } from '../api.js';
import {
  createSource,
  deleteEval,
  deleteSource,
  fetchSources,
  getSourceSchema,
  inviteMember,
  listAudit,
  listConnectors,
  listEvals,
  listMembers,
  previewUpload,
  reindexSource,
  runEvals,
  testSource,
  updateSource,
  uploadSource,
} from '../api.js';

interface Props {
  user: User | null;
  onClose: () => void;
  /** Called after sources change so the sidebar can refresh. */
  onSourcesChanged: () => void;
}

type Tab = 'sources' | 'members' | 'audit' | 'accuracy';

export function Settings({ user, onClose, onSourcesChanged }: Props) {
  const [tab, setTab] = useState<Tab>('sources');
  const tabs: Array<{ id: Tab; label: string }> = [
    { id: 'sources', label: 'Data sources' },
    { id: 'members', label: 'Members' },
    { id: 'accuracy', label: 'Accuracy' },
    { id: 'audit', label: 'Audit log' },
  ];

  return (
    <div className="settings-page">
      <header className="settings-page__header">
        <button type="button" className="settings-page__back" onClick={onClose}>
          ← Back to chat
        </button>
        <h2>Settings</h2>
      </header>

      <div className="settings-page__inner">
        <nav className="settings__tabs">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className={tab === t.id ? 'is-active' : ''}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>

        <div className="settings__body">
          {tab === 'sources' && <SourcesPanel onSourcesChanged={onSourcesChanged} />}
          {tab === 'members' && <MembersPanel user={user} />}
          {tab === 'accuracy' && <AccuracyPanel />}
          {tab === 'audit' && <AuditPanel />}
        </div>
      </div>
    </div>
  );
}

// -------------------------------------------------------------------- accuracy

const EVAL_BADGE: Record<EvalCase['lastStatus'], string> = {
  pass: 'answered',
  fail: 'error',
  error: 'error',
  pending: 'chat',
};

function AccuracyPanel() {
  const [cases, setCases] = useState<EvalCase[]>([]);
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const [summary, setSummary] = useState<{ passed: number; total: number } | null>(null);

  const refresh = () => {
    listEvals()
      .then(setCases)
      .catch((e) => setError((e as Error).message));
  };
  useEffect(refresh, []);

  const run = async () => {
    setRunning(true);
    setError('');
    try {
      const r = await runEvals();
      setCases(r.cases);
      setSummary({ passed: r.passed, total: r.total });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  const remove = async (id: string) => {
    await deleteEval(id).catch(() => {});
    setSummary(null);
    refresh();
  };

  const pct = summary && summary.total > 0 ? Math.round((summary.passed / summary.total) * 100) : null;

  return (
    <div className="settings-section">
      <div className="settings-section__head">
        <div>
          <h3>Accuracy tests</h3>
          <p className="muted">
            Questions you confirmed correct (via “✓ Mark correct” under a chat answer). Re-run them any
            time to prove the assistant is still right on your data — and catch regressions.
          </p>
        </div>
        <button type="button" className="btn-primary" onClick={run} disabled={running || cases.length === 0}>
          {running ? 'Running…' : 'Run all'}
        </button>
      </div>

      {error && <div className="settings-error">{error}</div>}
      {summary && (
        <div className={`test-result ${pct === 100 ? 'is-ok' : 'is-err'}`}>
          Accuracy: {summary.passed}/{summary.total} correct ({pct}%)
        </div>
      )}

      {cases.length === 0 ? (
        <div className="settings-empty">
          No accuracy tests yet. In a chat, verify an answer and click <strong>✓ Mark correct</strong> to
          save it here.
        </div>
      ) : (
        <ul className="source-list">
          {cases.map((c) => (
            <li key={c.id} className="source-list__item">
              <div className="source-list__main">
                <div className="source-list__name">
                  <span className={`audit-badge audit-badge--${EVAL_BADGE[c.lastStatus]}`}>
                    {c.lastStatus}
                  </span>
                  {c.question}
                </div>
                <div className="muted">
                  {c.sourceName ?? 'any source'} · {c.expectedRowCount} row
                  {c.expectedRowCount === 1 ? '' : 's'} expected
                  {c.lastRunAt ? ` · last run ${new Date(c.lastRunAt).toLocaleString()}` : ''}
                  {c.lastNote ? ` · ${c.lastNote}` : ''}
                </div>
              </div>
              <button type="button" className="btn-ghost" onClick={() => remove(c.id)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------- audit

const DECISION_LABELS: Record<AuditEntry['decision'], string> = {
  answered: 'answered',
  chat: 'chat',
  blocked: 'blocked',
  error: 'error',
};

function AuditPanel() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    listAudit()
      .then(setEntries)
      .catch((e) => setError((e as Error).message));
  }, []);

  return (
    <div className="settings-section">
      <div className="settings-section__head">
        <div>
          <h3>Audit log</h3>
          <p className="muted">
            Every question, the exact query it produced, and the decision — an immutable record.
            Read-only: the assistant can never modify your data.
          </p>
        </div>
      </div>

      {error && <div className="settings-error">{error}</div>}

      {entries.length === 0 ? (
        <div className="settings-empty">No activity yet.</div>
      ) : (
        <div className="audit-table">
          {entries.map((e) => (
            <div key={e.id} className={`audit-row audit-row--${e.decision}`}>
              <button
                type="button"
                className="audit-row__main"
                onClick={() => setOpen(open === e.id ? null : e.id)}
              >
                <span className={`audit-badge audit-badge--${e.decision}`}>
                  {DECISION_LABELS[e.decision]}
                </span>
                <span className="audit-row__q" title={e.question}>
                  {e.question}
                </span>
                <span className="audit-row__meta muted">
                  {e.userEmail ?? 'unknown'}
                  {e.sourceName ? ` · ${e.sourceName}` : ''}
                  {e.rowCount != null ? ` · ${e.rowCount} rows` : ''}
                  {e.latencyMs != null ? ` · ${(e.latencyMs / 1000).toFixed(1)}s` : ''}
                  {' · '}
                  {new Date(e.createdAt).toLocaleString()}
                </span>
              </button>
              {open === e.id && (
                <div className="audit-row__detail">
                  {e.generatedQuery && (
                    <pre>
                      <code>{e.generatedQuery}</code>
                    </pre>
                  )}
                  {e.detail && <div className="audit-row__reason">{e.detail}</div>}
                  {e.costUsd != null && <div className="muted">cost ≈ ${e.costUsd.toFixed(4)}</div>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// -------------------------------------------------------------------- sources

function SourcesPanel({ onSourcesChanged }: { onSourcesChanged: () => void }) {
  const [sources, setSources] = useState<DataSource[]>([]);
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [picking, setPicking] = useState(false);
  const [selected, setSelected] = useState<Connector | null>(null);
  const [editing, setEditing] = useState<DataSource | null>(null);
  const [viewing, setViewing] = useState<DataSource | null>(null);
  const [error, setError] = useState('');

  const refresh = () => {
    fetchSources()
      .then((r) => setSources(r.sources))
      .catch((e) => setError((e as Error).message));
  };

  useEffect(() => {
    refresh();
    listConnectors()
      .then(setConnectors)
      .catch((e) => setError((e as Error).message));
  }, []);

  const remove = async (id: string, name: string) => {
    if (!window.confirm(`Remove “${name}”? This deletes its indexed schema (not the underlying data).`)) {
      return;
    }
    try {
      await deleteSource(id);
      refresh();
      onSourcesChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (selected) {
    const done = () => {
      setSelected(null);
      setPicking(false);
      refresh();
      onSourcesChanged();
    };
    return selected.id === 'files' ? (
      <FileUploadForm onCancel={() => setSelected(null)} onCreated={done} />
    ) : (
      <AddSourceForm connector={selected} onCancel={() => setSelected(null)} onCreated={done} />
    );
  }

  if (viewing) {
    return (
      <SourceDetail
        source={viewing}
        onBack={() => setViewing(null)}
        onEdit={() => {
          setEditing(viewing);
          setViewing(null);
        }}
        onChanged={() => {
          refresh();
          onSourcesChanged();
        }}
      />
    );
  }

  if (editing) {
    return (
      <EditSourceForm
        source={editing}
        onCancel={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          refresh();
          onSourcesChanged();
        }}
      />
    );
  }

  if (picking) {
    return (
      <ConnectorPicker
        connectors={connectors}
        onPick={(c) => setSelected(c)}
        onCancel={() => setPicking(false)}
      />
    );
  }

  return (
    <div className="settings-section">
      <div className="settings-section__head">
        <div>
          <h3>Connected sources</h3>
          <p className="muted">Everything your team can ask questions about.</p>
        </div>
        <button type="button" className="btn-primary" onClick={() => setPicking(true)}>
          + Add data source
        </button>
      </div>

      {error && <div className="settings-error">{error}</div>}

      {sources.length === 0 ? (
        <div className="settings-empty">
          <p>No data sources yet. Add one so your team can start asking questions.</p>
        </div>
      ) : (
        <ul className="source-list">
          {sources.map((s) => (
            <li key={s.id} className="source-list__item">
              <button type="button" className="source-list__main source-list__open" onClick={() => setViewing(s)}>
                <div className="source-list__name">
                  <span className={`dot ${s.indexedChunks > 0 ? 'dot--ok' : 'dot--warn'}`} />
                  {s.name}
                  <span className="engine-pill">{s.engine}</span>
                </div>
                <div className="muted">
                  {s.connectionSummary || s.engine}
                  {' · '}
                  {s.indexedChunks > 0 ? `${s.indexedChunks} tables/collections indexed` : 'not indexed'}
                </div>
                {s.instructions && <div className="source-list__desc">“{s.instructions}”</div>}
              </button>
              <div className="source-list__actions">
                <button type="button" className="btn-ghost" onClick={() => setViewing(s)}>
                  View
                </button>
                <button type="button" className="btn-ghost" onClick={() => remove(s.id, s.name)}>
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const CATEGORY_LABELS: Record<Connector['category'], string> = {
  database: 'Databases',
  warehouse: 'Data warehouses',
  file: 'Files & spreadsheets',
  api: 'APIs',
  document: 'Documents',
  custom: 'Custom',
};

// File-based sources are handled by the single "Upload a file" entry, not as
// cards in the connect-a-service grid.
const UPLOAD_CATEGORIES: Connector['category'][] = ['file', 'document'];

function ConnectorPicker({
  connectors,
  onPick,
  onCancel,
}: {
  connectors: Connector[];
  onPick: (c: Connector) => void;
  onCancel: () => void;
}) {
  // The upload button reuses the 'files' connector to trigger the upload form.
  const fileConnector = connectors.find((c) => c.id === 'files');

  const grouped = useMemo(() => {
    const by = new Map<Connector['category'], Connector[]>();
    for (const c of connectors) {
      if (UPLOAD_CATEGORIES.includes(c.category)) continue;
      const arr = by.get(c.category) ?? [];
      arr.push(c);
      by.set(c.category, arr);
    }
    return by;
  }, [connectors]);

  return (
    <div className="settings-section">
      <div className="settings-section__head">
        <div>
          <h3>Add a data source</h3>
          <p className="muted">Upload a file, or connect a database, warehouse, or API.</p>
        </div>
        <button type="button" className="btn-ghost" onClick={onCancel}>
          Back
        </button>
      </div>

      {fileConnector && (
        <button type="button" className="upload-cta" onClick={() => onPick(fileConnector)}>
          <span className="upload-cta__icon" aria-hidden>
            ⬆
          </span>
          <span className="upload-cta__text">
            <strong>Upload a file</strong>
            <span className="muted">
              CSV, TSV, or Excel — detected and parsed automatically. PDF & Google Sheets coming soon.
            </span>
          </span>
        </button>
      )}

      <div className="connector-or">or connect a live source</div>

      {[...grouped.entries()].map(([category, items]) => (
        <div key={category} className="connector-group">
          <h4>{CATEGORY_LABELS[category]}</h4>
          <div className="connector-grid">
            {items.map((c) => {
              const soon = c.status === 'coming-soon';
              return (
                <button
                  key={c.id}
                  type="button"
                  className={`connector-card ${soon ? 'is-soon' : ''}`}
                  disabled={soon}
                  onClick={() => onPick(c)}
                >
                  <div className="connector-card__name">
                    {c.name}
                    {c.status !== 'stable' && (
                      <span className={`tag tag--${c.status}`}>
                        {c.status === 'coming-soon' ? 'soon' : c.status}
                      </span>
                    )}
                  </div>
                  <div className="muted">{c.description}</div>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

function AddSourceForm({
  connector,
  onCancel,
  onCreated,
}: {
  connector: Connector;
  onCancel: () => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState('');
  const [instructions, setInstructions] = useState('');
  const [config, setConfig] = useState<Record<string, string>>(
    Object.fromEntries(connector.fields.map((f) => [f.key, f.default ?? ''])),
  );
  const [testState, setTestState] = useState<{ ok?: boolean; entities?: string[]; error?: string } | null>(
    null,
  );
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [error, setError] = useState('');

  const setField = (key: string, value: string) => setConfig((c) => ({ ...c, [key]: value }));
  const request = () => ({
    connectorId: connector.id,
    name: name || connector.name,
    instructions,
    config,
  });

  const runTest = async () => {
    setError('');
    setTestState(null);
    setBusy('test');
    try {
      setTestState(await testSource(request()));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy('save');
    try {
      await createSource(request());
      onCreated();
    } catch (e2) {
      setError((e2 as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <form className="settings-section" onSubmit={save}>
      <div className="settings-section__head">
        <div>
          <h3>Connect {connector.name}</h3>
          <p className="muted">{connector.description}</p>
        </div>
        <button type="button" className="btn-ghost" onClick={onCancel}>
          Back
        </button>
      </div>

      <label className="field">
        Display name
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={connector.name} />
        <span className="field__help">What your team sees in the sidebar.</span>
      </label>

      {connector.fields.map((f) => (
        <label key={f.key} className="field">
          {f.label}
          {f.type === 'textarea' ? (
            <textarea
              value={config[f.key] ?? ''}
              onChange={(e) => setField(f.key, e.target.value)}
              placeholder={f.placeholder}
              required={f.required}
              rows={3}
            />
          ) : (
            <input
              type={f.type === 'password' ? 'password' : f.type === 'number' ? 'number' : 'text'}
              value={config[f.key] ?? ''}
              onChange={(e) => setField(f.key, e.target.value)}
              placeholder={f.placeholder}
              required={f.required}
            />
          )}
          {f.help && <span className="field__help">{f.help}</span>}
        </label>
      ))}

      <label className="field">
        Description <span className="field__optional">— optional, helps the assistant</span>
        <textarea
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder="What is this data, and how should it be used? e.g. “Support tickets for the EU team. ‘resolved’ means status = 'closed'. Amounts are in EUR.”"
          rows={3}
        />
        <span className="field__help">
          The assistant reads this when choosing this source and writing queries — describe the
          domain, key terms, and any units (currency, etc.).
        </span>
      </label>

      {testState && (
        <div className={`test-result ${testState.ok ? 'is-ok' : 'is-err'}`}>
          {testState.ok
            ? `✓ Connected — found ${testState.entities?.length ?? 0} tables/collections.`
            : `✗ ${testState.error ?? 'Connection failed.'}`}
        </div>
      )}
      {error && <div className="settings-error">{error}</div>}

      <div className="settings-actions">
        <button type="button" className="btn-ghost" onClick={runTest} disabled={busy !== null}>
          {busy === 'test' ? 'Testing…' : 'Test connection'}
        </button>
        <button type="submit" className="btn-primary" disabled={busy !== null}>
          {busy === 'save' ? 'Connecting & indexing…' : 'Add source'}
        </button>
      </div>
    </form>
  );
}

function FileUploadForm({ onCancel, onCreated }: { onCancel: () => void; onCreated: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [instructions, setInstructions] = useState('');
  const [preview, setPreview] = useState<UploadPreviewResult | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null);
  const [error, setError] = useState('');

  const choose = async (f: File | null) => {
    if (!f) return;
    setFile(f);
    setName(f.name.replace(/\.[^.]+$/, ''));
    setPreview(null);
    setError('');
    setBusy('preview');
    try {
      setPreview(await previewUpload(f));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setError('');
    setBusy('save');
    try {
      await uploadSource(file, { name: name || file.name, instructions });
      onCreated();
    } catch (e2) {
      setError((e2 as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const tables = preview?.tables ?? [];
  const doc = preview?.document ?? null;
  const totalRows = tables.reduce((n, t) => n + t.rows, 0);

  return (
    <form className="settings-section" onSubmit={save}>
      <div className="settings-section__head">
        <div>
          <h3>Upload a file</h3>
          <p className="muted">
            Drop any file — the format is detected automatically. Spreadsheets (CSV, TSV, Excel; first
            row = column headers) become queryable tables. Documents (PDF, Markdown) are indexed so you
            can ask questions about their text.
          </p>
        </div>
        <button type="button" className="btn-ghost" onClick={onCancel}>
          Back
        </button>
      </div>

      <label
        className={`dropzone ${dragOver ? 'is-over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          void choose(e.dataTransfer.files[0] ?? null);
        }}
      >
        <input
          type="file"
          accept=".csv,.tsv,.txt,.xlsx,.pdf,.md,.markdown"
          onChange={(e) => void choose(e.target.files?.[0] ?? null)}
          hidden
        />
        {file ? (
          <div className="dropzone__file">
            <strong>{file.name}</strong>
            <span className="muted">{(file.size / 1024).toFixed(0)} KB — click to choose another</span>
          </div>
        ) : (
          <div className="dropzone__prompt">
            <strong>Drop a file here</strong>
            <span className="muted">spreadsheets (.csv, .tsv, .xlsx) or documents (.pdf, .md)</span>
          </div>
        )}
      </label>

      {busy === 'preview' && <div className="muted">Reading file…</div>}
      {tables.length > 0 && (
        <div className="test-result is-ok">
          ✓ Found {tables.length === 1 ? '1 table' : `${tables.length} tables`}, {totalRows.toLocaleString()} rows:
          {' '}
          {tables.map((t) => `${t.name} (${t.columns} cols × ${t.rows} rows)`).join(', ')}
        </div>
      )}
      {doc && (
        <div className="test-result is-ok">
          ✓ Document detected — {doc.pageCount > 0 ? `${doc.pageCount} page${doc.pageCount === 1 ? '' : 's'}, ` : ''}
          {doc.passages} passage{doc.passages === 1 ? '' : 's'} ready to index. You'll be able to ask questions about its text.
        </div>
      )}

      {file && (
        <>
          <label className="field">
            Display name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={file.name} />
          </label>
          <label className="field">
            Description <span className="field__optional">— optional, helps the assistant</span>
            <textarea
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="What is this data, and how should it be used?"
              rows={3}
            />
            <span className="field__help">
              The assistant reads this when choosing this source and writing queries.
            </span>
          </label>
        </>
      )}

      {error && <div className="settings-error">{error}</div>}

      <div className="settings-actions">
        <button type="submit" className="btn-primary" disabled={!file || busy !== null}>
          {busy === 'save' ? 'Uploading & indexing…' : 'Add source'}
        </button>
      </div>
    </form>
  );
}

function SourceDetail({
  source,
  onBack,
  onEdit,
  onChanged,
}: {
  source: DataSource;
  onBack: () => void;
  onEdit: () => void;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<SchemaDetailResponse | null>(null);
  const [error, setError] = useState('');
  const [reindexing, setReindexing] = useState(false);
  const [reindexMsg, setReindexMsg] = useState('');

  const load = () => {
    getSourceSchema(source.id)
      .then(setDetail)
      .catch((e) => setError((e as Error).message));
  };
  useEffect(load, [source.id]);

  const reindex = async () => {
    setReindexing(true);
    setReindexMsg('');
    setError('');
    try {
      const r = await reindexSource(source.id);
      const parts = [`${r.added} added`, `${r.updated} updated`, `${r.unchanged} unchanged`];
      if (r.removed > 0) parts.push(`${r.removed} removed`);
      setReindexMsg(`Re-indexed — ${parts.join(', ')} · ${(r.tookMs / 1000).toFixed(1)}s`);
      load();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReindexing(false);
    }
  };

  const lastIndexed = detail?.lastIndexedAt ? new Date(detail.lastIndexedAt).toLocaleString() : 'never';

  return (
    <div className="settings-section">
      <div className="settings-section__head">
        <div>
          <h3>{source.name}</h3>
          <p className="muted">{source.connectionSummary || source.engine}</p>
        </div>
        <button type="button" className="btn-ghost" onClick={onBack}>
          Back
        </button>
      </div>

      <div className="detail-block">
        <div className="detail-block__head">
          <h4>Description</h4>
          <button type="button" className="btn-ghost" onClick={onEdit}>
            Edit
          </button>
        </div>
        {source.instructions ? (
          <p className="detail-text">{source.instructions}</p>
        ) : (
          <p className="muted">No description yet — add context to help the assistant answer better.</p>
        )}
      </div>

      <div className="detail-block">
        <div className="detail-block__head">
          <h4>Indexed schema</h4>
          <button type="button" className="btn-primary" onClick={reindex} disabled={reindexing}>
            {reindexing ? 'Re-indexing…' : 'Re-index'}
          </button>
        </div>
        <p className="muted">
          {detail ? `${detail.tables.length} tables · last indexed ${lastIndexed}` : 'Loading…'}
        </p>
        {reindexMsg && <div className="test-result is-ok">{reindexMsg}</div>}
        {detail?.sourceDescription && (
          <p className="detail-summary">The assistant sees this source as: “{detail.sourceDescription}”</p>
        )}
      </div>

      {error && <div className="settings-error">{error}</div>}

      {detail?.tables.map((t) => (
        <div key={t.name} className="idx-table">
          <div className="idx-table__head">
            <span className="idx-table__name">{t.name}</span>
            <span className="muted">
              {t.columns.length} cols
              {t.approxRowCount != null ? ` · ~${t.approxRowCount.toLocaleString()} rows` : ''}
            </span>
          </div>
          {t.description && <p className="idx-table__desc">{t.description}</p>}
          <div className="idx-cols">
            {t.columns.map((c) => (
              <span key={c.name} className="idx-col">
                <code>{c.name}</code>
                <span className="idx-col__type">{c.dataType}</span>
                {c.isPrimaryKey && <span className="tag tag--beta">PK</span>}
                {c.references && <span className="idx-col__fk">→ {c.references}</span>}
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function EditSourceForm({
  source,
  onCancel,
  onSaved,
}: {
  source: DataSource;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(source.name);
  const [instructions, setInstructions] = useState(source.instructions ?? '');
  const [allowedTables, setAllowedTables] = useState((source.accessScope?.tables ?? []).join(', '));
  const [deniedColumns, setDeniedColumns] = useState((source.accessScope?.deniedColumns ?? []).join(', '));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const parseList = (s: string) =>
    s
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const tables = parseList(allowedTables);
      const denied = parseList(deniedColumns);
      const scope =
        tables.length === 0 && denied.length === 0
          ? null
          : { ...(tables.length ? { tables } : {}), ...(denied.length ? { deniedColumns: denied } : {}) };
      await updateSource(source.id, { name, instructions, accessScope: scope });
      onSaved();
    } catch (e2) {
      setError((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="settings-section" onSubmit={save}>
      <div className="settings-section__head">
        <div>
          <h3>Edit {source.name}</h3>
          <p className="muted">Update the name and description. Connection details are read-only here.</p>
        </div>
        <button type="button" className="btn-ghost" onClick={onCancel}>
          Back
        </button>
      </div>

      <div className="conn-readout">
        <div className="conn-readout__row">
          <span className="conn-readout__label">Connector</span>
          <span className="engine-pill">{source.engine}</span>
        </div>
        <div className="conn-readout__row">
          <span className="conn-readout__label">Connection</span>
          <code>{source.connectionSummary || '—'}</code>
        </div>
        <p className="field__help">
          The password is hidden. To change the connection, remove this source and add it again.
        </p>
      </div>

      <label className="field">
        Display name
        <input value={name} onChange={(e) => setName(e.target.value)} required />
      </label>
      <label className="field">
        Description <span className="field__optional">— helps the assistant</span>
        <textarea
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder="What is this data, and how should it be used?"
          rows={4}
        />
        <span className="field__help">
          The assistant reads this when choosing this source and writing queries.
        </span>
      </label>

      <div className="scope-block">
        <h4>Member access</h4>
        <p className="field__help">
          Restrict what non-admin members can query from this source. Enforced before any query runs;
          blocked attempts are recorded in the audit log. Owners and admins are unrestricted.
        </p>
        <label className="field">
          Allowed tables <span className="field__optional">— comma-separated; blank = all</span>
          <input
            value={allowedTables}
            onChange={(e) => setAllowedTables(e.target.value)}
            placeholder="table_name, another_table"
          />
        </label>
        <label className="field">
          Restricted columns <span className="field__optional">— members can never see these</span>
          <input
            value={deniedColumns}
            onChange={(e) => setDeniedColumns(e.target.value)}
            placeholder="email, phone, salary, ssn"
          />
        </label>
      </div>

      {error && <div className="settings-error">{error}</div>}
      <div className="settings-actions">
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </form>
  );
}

// -------------------------------------------------------------------- members

const ROLES: UserRole[] = ['admin', 'member'];

function MembersPanel({ user }: { user: User | null }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('member');
  const [inviteUrl, setInviteUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const canManage = user?.role === 'owner' || user?.role === 'admin';

  const refresh = () => {
    listMembers()
      .then(setMembers)
      .catch((e) => setError((e as Error).message));
  };
  useEffect(refresh, []);

  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInviteUrl('');
    setBusy(true);
    try {
      const r = await inviteMember(email, role);
      setInviteUrl(r.inviteUrl);
      setEmail('');
      refresh();
    } catch (e2) {
      setError((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-section">
      {canManage && (
        <form className="invite-form" onSubmit={invite}>
          <h3>Invite a teammate</h3>
          <div className="invite-form__row">
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="teammate@company.com"
              required
            />
            <select value={role} onChange={(e) => setRole(e.target.value as UserRole)}>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <button type="submit" className="btn-primary" disabled={busy}>
              {busy ? 'Inviting…' : 'Send invite'}
            </button>
          </div>
          {inviteUrl && (
            <div className="invite-link">
              <p className="muted">
                Email delivery isn’t configured yet — share this link with your teammate:
              </p>
              <div className="invite-link__row">
                <input readOnly value={inviteUrl} onFocus={(e) => e.target.select()} />
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => void navigator.clipboard?.writeText(inviteUrl)}
                >
                  Copy
                </button>
              </div>
            </div>
          )}
        </form>
      )}

      {error && <div className="settings-error">{error}</div>}

      <h3>Members</h3>
      <ul className="member-list">
        {members.map((m) => (
          <li key={m.userId} className="member-list__item">
            <div>
              <div className="member-list__name">{m.name || m.email}</div>
              <div className="muted">{m.email}</div>
            </div>
            <span className={`role-pill role-pill--${m.role}`}>{m.role}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
