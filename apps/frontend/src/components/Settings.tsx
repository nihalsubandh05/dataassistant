import type {
  AuditEntry,
  Connector,
  DataSource,
  EvalCase,
  Member,
  LlmConfig,
  Metric,
  SchemaDetailResponse,
  SsoConfig,
  UsageResponse,
  UsageStats,
  User,
  UserRole,
} from '@dataassistant/shared';
import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Card, Field, Input } from '../ui/index.js';
import type { UploadPreviewResult } from '../api.js';
import {
  auditCsvUrl,
  createSource,
  deleteEval,
  deleteMetric,
  deleteSource,
  fetchSources,
  fetchUsageStats,
  changeMemberRole,
  getLlmConfig,
  getSourceSchema,
  getSsoConfig,
  getUsage,
  inviteMember,
  listAudit,
  listConnectors,
  listEvals,
  listMembers,
  listMetrics,
  previewUpload,
  reindexSource,
  removeMember,
  runEvals,
  saveLlmConfig,
  saveMetric,
  saveSsoConfig,
  setOrgLimits,
  testLlm,
  testSource,
  updateSource,
  updateUserAttributes,
  uploadSource,
} from '../api.js';

interface Props {
  user: User | null;
  onClose: () => void;
  /** Called after sources change so the sidebar can refresh. */
  onSourcesChanged: () => void;
}

type Tab = 'sources' | 'members' | 'audit' | 'accuracy' | 'sso' | 'model' | 'usage';

export function Settings({ user, onClose, onSourcesChanged }: Props) {
  const [tab, setTab] = useState<Tab>('sources');
  const tabs: Array<{ id: Tab; label: string }> = [
    { id: 'sources', label: 'Data sources' },
    { id: 'members', label: 'Members' },
    { id: 'model', label: 'Model' },
    { id: 'sso', label: 'Single sign-on' },
    { id: 'accuracy', label: 'Accuracy' },
    { id: 'usage', label: 'Usage & limits' },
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
          {tab === 'model' && <LlmPanel />}
          {tab === 'sso' && <SsoPanel />}
          {tab === 'accuracy' && <AccuracyPanel />}
          {tab === 'usage' && <UsagePanel user={user} />}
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

function LlmPanel() {
  const [cfg, setCfg] = useState<LlmConfig | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [chatModel, setChatModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [test, setTest] = useState<{ ok?: boolean; text?: string } | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | 'disable' | null>(null);

  const hydrate = (c: LlmConfig) => {
    setCfg(c);
    setBaseUrl(c.baseUrl ?? '');
    setChatModel(c.chatModel ?? '');
  };
  useEffect(() => {
    getLlmConfig().then(hydrate).catch((e) => setError((e as Error).message));
  }, []);

  const payload = () => ({
    baseUrl,
    chatModel,
    ...(apiKey ? { apiKey } : {}), // blank keeps the stored key
  });

  const runTest = async () => {
    setBusy('test');
    setError('');
    setTest(null);
    try {
      const r = await testLlm(payload());
      setTest({ ok: r.ok, text: (r.ok ? `Replied: “${r.reply ?? ''}”` : r.error) ?? '' });
    } catch (e) {
      setTest({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const save = async (enabled: boolean) => {
    setBusy(enabled ? 'save' : 'disable');
    setError('');
    setSaved('');
    try {
      const c = await saveLlmConfig({ enabled, ...payload() });
      hydrate(c);
      setApiKey('');
      setSaved(enabled ? 'Custom model enabled.' : 'Reverted to the default model.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="settings-section">
      <div className="settings-section__head">
        <div>
          <h3>Model</h3>
          <p className="muted">
            By default the assistant uses <code>{cfg?.instanceModel ?? '…'}</code>. Point it at your own model
            instead — any OpenAI-compatible endpoint (vLLM, Ollama, LiteLLM, Azure OpenAI, or a private model).
          </p>
        </div>
        {cfg?.enabled ? <Badge>Custom</Badge> : null}
      </div>

      {error && <div className="settings-error">{error}</div>}

      <Card className="stack">
        <Field label="Base URL" optional hint="Leave blank for OpenAI.">
          <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://your-server:8000/v1" />
        </Field>
        <Field label="Model name">
          <Input value={chatModel} onChange={(e) => setChatModel(e.target.value)} placeholder="llama-3.1-70b-instruct" />
        </Field>
        <Field
          label="API key"
          hint="Embeddings keep using the instance model — switching those needs a re-index, since the vector size is fixed."
        >
          <Input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={cfg?.hasKey ? '•••••••• (leave blank to keep)' : 'the endpoint’s key (or a placeholder)'}
          />
        </Field>
      </Card>

      {test && <div className={`test-result ${test.ok ? 'is-ok' : 'is-err'}`}>{test.ok ? '✓ ' : '✗ '}{test.text}</div>}
      {saved && <div className="test-result is-ok">{saved}</div>}

      <div className="settings-actions">
        <Button onClick={runTest} disabled={busy !== null}>
          {busy === 'test' ? 'Testing…' : 'Test connection'}
        </Button>
        <Button variant="primary" onClick={() => save(true)} disabled={busy !== null}>
          {busy === 'save' ? 'Saving…' : cfg?.enabled ? 'Save & keep custom' : 'Save & use custom model'}
        </Button>
        {cfg?.enabled && (
          <Button onClick={() => save(false)} disabled={busy !== null}>
            Use default model
          </Button>
        )}
      </div>
    </div>
  );
}

function SsoPanel() {
  const [config, setConfig] = useState<SsoConfig | null>(null);
  const [domain, setDomain] = useState('');
  const [issuer, setIssuer] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [defaultRole, setDefaultRole] = useState<UserRole>('member');
  const [enforced, setEnforced] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);

  const hydrate = (c: SsoConfig) => {
    setConfig(c);
    setDomain(c.domain ?? '');
    setIssuer(c.issuer ?? '');
    setClientId(c.clientId ?? '');
    setDefaultRole(c.defaultRole);
    setEnforced(c.enforced);
  };
  useEffect(() => {
    getSsoConfig().then(hydrate).catch((e) => setError((e as Error).message));
  }, []);

  const redirectUri = `${window.location.origin}/api/auth/sso/callback`;

  const save = async (enabled: boolean) => {
    setBusy(true);
    setError('');
    setSaved('');
    try {
      const c = await saveSsoConfig({
        enabled,
        enforced,
        domain,
        issuer,
        clientId,
        defaultRole,
        // Only send the secret if the admin typed a new one; blank keeps the stored value.
        ...(clientSecret ? { clientSecret } : {}),
      });
      hydrate(c);
      setClientSecret('');
      setSaved(enabled ? 'SSO enabled.' : 'Saved.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const disable = () => save(false);

  return (
    <div className="settings-section">
      <div className="settings-section__head">
        <div>
          <h3>Single sign-on (OIDC)</h3>
          <p className="muted">
            Let your team sign in with your identity provider (Okta, Azure AD, Google Workspace, or any OIDC).
            Email + password keeps working unless you enforce SSO.
          </p>
        </div>
        {config?.enabled ? <span className="tag tag--beta">Enabled</span> : null}
      </div>

      {error && <div className="settings-error">{error}</div>}

      <div className="detail-block">
        <h4>1. Register this app in your identity provider</h4>
        <p className="field__help">
          Create an OIDC/OAuth app in your IdP and set its redirect URI to:
        </p>
        <div className="conn-readout__row">
          <code>{redirectUri}</code>
          <button type="button" className="btn-ghost btn-ghost--sm" onClick={() => void navigator.clipboard?.writeText(redirectUri)}>
            Copy
          </button>
        </div>
        <p className="field__help">Your IdP will give you an Issuer URL, a Client ID, and a Client secret.</p>
      </div>

      <div className="detail-block">
        <h4>2. Enter the details</h4>
        <label className="field">
          Email domain <span className="field__optional">— routes these users to this workspace</span>
          <input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="yourcompany.com" />
        </label>
        <label className="field">
          Issuer URL
          <input value={issuer} onChange={(e) => setIssuer(e.target.value)} placeholder="https://accounts.google.com" />
        </label>
        <label className="field">
          Client ID
          <input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="…apps.googleusercontent.com" />
        </label>
        <label className="field">
          Client secret
          <input
            type="password"
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
            placeholder={config?.hasSecret ? '•••••••• (leave blank to keep)' : 'paste the secret'}
          />
        </label>
        <label className="field">
          Default role for new members
          <select value={defaultRole} onChange={(e) => setDefaultRole(e.target.value as UserRole)}>
            <option value="member">member</option>
            <option value="admin">admin</option>
          </select>
        </label>
        <label className="field field--check">
          <input type="checkbox" checked={enforced} onChange={(e) => setEnforced(e.target.checked)} />
          <span>Require SSO — disable password login for this domain</span>
        </label>
      </div>

      {saved && <div className="test-result is-ok">{saved}</div>}
      <div className="settings-actions">
        <button type="button" className="btn-primary" onClick={() => save(true)} disabled={busy}>
          {busy ? 'Saving…' : config?.enabled ? 'Save & keep enabled' : 'Save & enable SSO'}
        </button>
        {config?.enabled && (
          <button type="button" className="btn-ghost" onClick={disable} disabled={busy}>
            Disable SSO
          </button>
        )}
      </div>
    </div>
  );
}

const USAGE_WINDOWS = [7, 30, 90];

function UsageAnalytics() {
  const [days, setDays] = useState(30);
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setStats(null);
    fetchUsageStats(days)
      .then(setStats)
      .catch((e) => setError((e as Error).message));
  }, [days]);

  const t = stats?.totals;
  const answerRate = t && t.total > 0 ? Math.round((t.answered / t.total) * 100) : 0;
  const maxUser = Math.max(1, ...(stats?.byUser ?? []).map((u) => u.count));
  const maxDay = Math.max(1, ...(stats?.byDay ?? []).map((d) => d.count));

  return (
    <div className="settings-section">
      <div className="settings-section__head">
        <div>
          <h3>Usage</h3>
          <p className="muted">Questions, cost, and who’s asking — over the selected window.</p>
        </div>
        <div className="usage-window">
          {USAGE_WINDOWS.map((d) => (
            <button
              key={d}
              type="button"
              className={`chip ${days === d ? 'chip--on' : ''}`}
              onClick={() => setDays(d)}
            >
              {d}d
            </button>
          ))}
        </div>
      </div>

      {error && <div className="settings-error">{error}</div>}
      {!stats ? (
        <p className="muted">Loading…</p>
      ) : t && t.total === 0 ? (
        <div className="settings-empty">No activity in this window yet.</div>
      ) : (
        t && (
          <>
            <div className="stat-row">
              <div className="stat"><span className="stat__value">{t.total.toLocaleString()}</span><span className="stat__label">Questions</span></div>
              <div className="stat"><span className="stat__value">{answerRate}%</span><span className="stat__label">Answered</span></div>
              <div className="stat"><span className="stat__value">{t.blocked.toLocaleString()}</span><span className="stat__label">Blocked</span></div>
              <div className="stat"><span className="stat__value">{(t.avgLatencyMs / 1000).toFixed(1)}s</span><span className="stat__label">Avg latency</span></div>
              <div className="stat"><span className="stat__value">${t.costUsd.toFixed(2)}</span><span className="stat__label">Total cost</span></div>
            </div>

            {stats.byDay.length > 1 && (
              <div className="usage-trend" title="Questions per day">
                {stats.byDay.map((d) => (
                  <span key={d.day} className="usage-trend__bar" style={{ height: `${Math.max(4, (d.count / maxDay) * 100)}%` }} title={`${d.day}: ${d.count}`} />
                ))}
              </div>
            )}

            <div className="usage-cols">
              <div className="usage-list">
                <h4>Top askers</h4>
                {stats.byUser.map((u) => (
                  <div key={u.userEmail ?? 'unknown'} className="usage-bar">
                    <span className="usage-bar__label" title={u.userEmail ?? 'unknown'}>{u.userEmail ?? 'unknown'}</span>
                    <span className="usage-bar__track"><span className="usage-bar__fill" style={{ width: `${(u.count / maxUser) * 100}%` }} /></span>
                    <span className="usage-bar__value">{u.count} · ${u.costUsd.toFixed(2)}</span>
                  </div>
                ))}
              </div>
              {stats.bySource.length > 0 && (
                <div className="usage-list">
                  <h4>Most-queried sources</h4>
                  {stats.bySource.map((s) => (
                    <div key={s.sourceName} className="usage-bar">
                      <span className="usage-bar__label" title={s.sourceName}>{s.sourceName}</span>
                      <span className="usage-bar__track"><span className="usage-bar__fill" style={{ width: `${(s.count / Math.max(1, stats.bySource[0]!.count)) * 100}%` }} /></span>
                      <span className="usage-bar__value">{s.count}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )
      )}
    </div>
  );
}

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
    <>
    <UsageAnalytics />
    <div className="settings-section">
      <div className="settings-section__head">
        <div>
          <h3>Audit log</h3>
          <p className="muted">
            Every question, the exact query it produced, and the decision — an immutable record.
            Read-only: the assistant can never modify your data.
          </p>
        </div>
        <a className="btn-ghost" href={auditCsvUrl} download>
          ⬇ Export CSV
        </a>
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
    </>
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

/**
 * Parse a DB connection URL (postgres://, mongodb://, mysql://…) into the form
 * fields. A convenience so a full URL can be pasted instead of typed field-by-field.
 */
function parseConnectionString(raw: string): Record<string, string> | null {
  try {
    const u = new URL(raw.trim());
    const out: Record<string, string> = {};
    if (u.hostname) out.host = u.hostname;
    if (u.port) out.port = u.port;
    if (u.username) out.username = decodeURIComponent(u.username);
    if (u.password) out.password = decodeURIComponent(u.password);
    const db = u.pathname.replace(/^\//, '');
    if (db) out.database = db;
    const ssl = u.searchParams.get('sslmode') ?? u.searchParams.get('ssl');
    if (ssl) out.sslmode = ssl === 'require' || ssl === 'true' ? 'true' : 'false';
    const authSource = u.searchParams.get('authSource');
    if (authSource) out.authSource = authSource;
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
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
  const [connString, setConnString] = useState('');
  // Show the paste box only for URL-style DB connectors (have host + username).
  const fieldKeys = useMemo(() => new Set(connector.fields.map((f) => f.key)), [connector]);
  const urlParseable = fieldKeys.has('host') && fieldKeys.has('username');

  // Paste a full URL → split it into the individual fields (only known keys).
  const applyConnString = (raw: string) => {
    setConnString(raw);
    const parsed = parseConnectionString(raw);
    if (!parsed) return;
    setConfig((c) => {
      const next = { ...c };
      for (const [k, v] of Object.entries(parsed)) if (fieldKeys.has(k)) next[k] = v;
      return next;
    });
  };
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

      {urlParseable && (
        <label className="field">
          Paste a connection string <span className="field__optional">— optional shortcut</span>
          <input
            value={connString}
            onChange={(e) => applyConnString(e.target.value)}
            placeholder="postgres://user:pass@host:5432/database"
            autoComplete="off"
            spellCheck={false}
          />
          <span className="field__help">
            Paste a full URL and we’ll split it into the fields below — then review and Test.
          </span>
        </label>
      )}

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

      {source.engine !== 'documents' && <MetricsBlock source={source} />}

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

/**
 * Manage a source's metrics — named, authoritative definitions of a concept
 * (e.g. "revenue") that the assistant must compute the same way every time.
 */
function MetricsBlock({ source }: { source: DataSource }) {
  const [metrics, setMetrics] = useState<Metric[]>([]);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [definition, setDefinition] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = () => {
    listMetrics(source.id)
      .then(setMetrics)
      .catch((e) => setError((e as Error).message));
  };
  useEffect(load, [source.id]);

  const reset = () => {
    setAdding(false);
    setName('');
    setDescription('');
    setDefinition('');
    setError('');
  };

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await saveMetric(source.id, {
        name: name.trim(),
        description: description.trim() || undefined,
        definition: definition.trim(),
      });
      reset();
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (m: Metric) => {
    if (!window.confirm(`Remove the “${m.name}” metric?`)) return;
    try {
      await deleteMetric(source.id, m.id);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="detail-block">
      <div className="detail-block__head">
        <h4>Metrics</h4>
        {!adding && (
          <button type="button" className="btn-ghost" onClick={() => setAdding(true)}>
            Add metric
          </button>
        )}
      </div>
      <p className="muted">
        Define a term once — like “revenue” or “active customer” — and the assistant computes it the same
        way every time it’s asked, instead of guessing.
      </p>

      {error && <div className="settings-error">{error}</div>}

      {metrics.length === 0 && !adding && (
        <p className="muted">No metrics yet.</p>
      )}

      {metrics.map((m) => (
        <div key={m.id} className="idx-table">
          <div className="idx-table__head">
            <span className="idx-table__name">{m.name}</span>
            <button type="button" className="btn-ghost btn-ghost--danger" onClick={() => remove(m)}>
              Remove
            </button>
          </div>
          {m.description && <p className="idx-table__desc">{m.description}</p>}
          <p className="detail-text">{m.definition}</p>
        </div>
      ))}

      {adding && (
        <div className="metric-form">
          <label className="field">
            <span>Name</span>
            <input
              type="text"
              value={name}
              placeholder="revenue"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="field">
            <span>Description (optional)</span>
            <input
              type="text"
              value={description}
              placeholder="Total sales from order line items"
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <label className="field">
            <span>How to compute it</span>
            <textarea
              value={definition}
              rows={4}
              placeholder="Sum of quantity × unit price across all order items. Do not filter by order status."
              onChange={(e) => setDefinition(e.target.value)}
            />
          </label>
          <div className="metric-form__actions">
            <button type="button" className="btn-ghost" onClick={reset} disabled={busy}>
              Cancel
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={save}
              disabled={busy || !name.trim() || !definition.trim()}
            >
              {busy ? 'Saving…' : 'Save metric'}
            </button>
          </div>
        </div>
      )}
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
  const [visibility, setVisibility] = useState<'everyone' | 'admins'>(source.visibility);
  const [rowRules, setRowRules] = useState<Array<{ table: string; column: string; attribute: string }>>(
    source.accessScope?.rowRules ?? [],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const parseList = (s: string) =>
    s
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);

  const setRule = (i: number, patch: Partial<{ table: string; column: string; attribute: string }>) =>
    setRowRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const tables = parseList(allowedTables);
      const denied = parseList(deniedColumns);
      const rules = rowRules
        .map((r) => ({ table: r.table.trim(), column: r.column.trim(), attribute: r.attribute.trim() }))
        .filter((r) => r.table && r.column && r.attribute);
      const scope =
        tables.length === 0 && denied.length === 0 && rules.length === 0
          ? null
          : {
              ...(tables.length ? { tables } : {}),
              ...(denied.length ? { deniedColumns: denied } : {}),
              ...(rules.length ? { rowRules: rules } : {}),
            };
      await updateSource(source.id, { name, instructions, accessScope: scope, visibility });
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
          Who can see this source
          <select value={visibility} onChange={(e) => setVisibility(e.target.value as 'everyone' | 'admins')}>
            <option value="everyone">Everyone in the org</option>
            <option value="admins">Admins only</option>
          </select>
          <span className="field__help">
            “Admins only” hides this source from members entirely — they can’t see it, route to it, or pin its tiles.
          </span>
        </label>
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

        <div className="row-rules">
          <div className="row-rules__head">
            <span>Row-level security <span className="field__optional">— members see only their rows</span></span>
            <button type="button" className="btn-ghost btn-ghost--sm" onClick={() => setRowRules((rs) => [...rs, { table: '', column: '', attribute: '' }])}>
              ＋ Add rule
            </button>
          </div>
          <p className="field__help">
            For a member, rows of <code>table</code> are filtered to their attribute value — enforced by
            rewriting the query (fail-closed: a member without the attribute sees nothing). SQL sources only.
          </p>
          {rowRules.map((r, i) => (
            <div key={i} className="row-rule">
              <input placeholder="table" value={r.table} onChange={(e) => setRule(i, { table: e.target.value })} />
              <span className="row-rule__dot">.</span>
              <input placeholder="column" value={r.column} onChange={(e) => setRule(i, { column: e.target.value })} />
              <span className="row-rule__eq">=</span>
              <input placeholder="attribute" value={r.attribute} onChange={(e) => setRule(i, { attribute: e.target.value })} />
              <button type="button" className="tile__btn tile__btn--danger" onClick={() => setRowRules((rs) => rs.filter((_, j) => j !== i))}>✕</button>
            </div>
          ))}
        </div>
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

// -------------------------------------------------------------------- usage

/** Today's ask usage vs. the org's daily caps; owners can adjust the limits. */
function UsagePanel({ user }: { user: User | null }) {
  const [data, setData] = useState<UsageResponse | null>(null);
  const [error, setError] = useState('');
  const isOwner = user?.role === 'owner';

  useEffect(() => {
    getUsage()
      .then(setData)
      .catch((e) => setError((e as Error).message));
  }, []);

  if (error) return <div className="settings-error">{error}</div>;
  if (!data) return <div className="settings-section"><p className="muted">Loading usage…</p></div>;

  return (
    <div className="settings-section">
      <h3>Today’s usage</h3>
      <p className="field__help">
        Per-workspace daily caps on questions and estimated cost — a backstop that resets at
        midnight UTC. They protect against runaway spend on the AI model.
      </p>
      <div className="usage-meters">
        <UsageMeter
          label="Questions"
          used={data.usage.questions}
          limit={data.limits.dailyQuestions}
          format={(n) => String(Math.round(n))}
        />
        <UsageMeter
          label="Estimated cost"
          used={data.usage.costUsd}
          limit={data.limits.dailyCostUsd}
          format={(n) => `$${n.toFixed(2)}`}
        />
      </div>

      {isOwner ? (
        <UsageLimitsEditor data={data} onSaved={setData} />
      ) : (
        <p className="muted" style={{ marginTop: 16 }}>
          Only an owner can change the workspace limits.
        </p>
      )}
    </div>
  );
}

function UsageMeter({
  label,
  used,
  limit,
  format,
}: {
  label: string;
  used: number;
  limit: number;
  format: (n: number) => string;
}) {
  const unlimited = limit <= 0;
  const pct = unlimited ? 0 : Math.min(100, Math.round((used / limit) * 100));
  const tone = pct >= 100 ? 'is-full' : pct >= 80 ? 'is-warn' : '';
  return (
    <div className="usage-meter">
      <div className="usage-meter__top">
        <span>{label}</span>
        <span className="usage-meter__value">
          {format(used)}
          {unlimited ? <span className="muted"> / unlimited</span> : <span className="muted"> / {format(limit)}</span>}
        </span>
      </div>
      {!unlimited && (
        <div className="usage-meter__bar">
          <div className={`usage-meter__fill ${tone}`} style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

function UsageLimitsEditor({ data, onSaved }: { data: UsageResponse; onSaved: (u: UsageResponse) => void }) {
  const [questions, setQuestions] = useState(String(data.limits.dailyQuestions));
  const [cost, setCost] = useState(String(data.limits.dailyCostUsd));
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const next = await setOrgLimits({
        dailyQuestions: Math.max(0, Math.round(Number(questions) || 0)),
        dailyCostUsd: Math.max(0, Number(cost) || 0),
      });
      onSaved(next);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="usage-limits">
      <h4>Daily limits</h4>
      <p className="field__help">Set to <code>0</code> for unlimited.</p>
      <div className="usage-limits__row">
        <label>
          Questions / day
          <Input type="number" min={0} value={questions} onChange={(e) => setQuestions(e.target.value)} />
        </label>
        <label>
          Cost budget / day (USD)
          <Input type="number" min={0} step={0.5} value={cost} onChange={(e) => setCost(e.target.value)} />
        </label>
      </div>
      <div className="usage-limits__actions">
        <Button onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save limits'}</Button>
        {saved && <span className="attr-saved">✓ Saved</span>}
        {error && <span className="settings-error">{error}</span>}
      </div>
    </div>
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
  const isOwner = user?.role === 'owner';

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
          <MemberRow
            key={m.userId}
            member={m}
            canManage={canManage}
            isOwner={isOwner}
            isSelf={m.userId === user?.id}
            onChanged={refresh}
          />
        ))}
      </ul>
    </div>
  );
}

/** One member row: role controls, removal, and an editor for row-security attributes. */
function MemberRow({
  member,
  canManage,
  isOwner,
  isSelf,
  onChanged,
}: {
  member: Member;
  canManage: boolean;
  isOwner: boolean;
  isSelf: boolean;
  onChanged: () => void;
}) {
  const [attrs, setAttrs] = useState<Array<{ key: string; value: string }>>(
    Object.entries(member.attributes ?? {}).map(([key, value]) => ({ key, value })),
  );
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [roleBusy, setRoleBusy] = useState(false);

  // An admin can manage members/admins; only an owner can touch an owner or grant
  // ownership — mirror the server rules so the UI never offers a forbidden action.
  const canEditRole = canManage && !isSelf && (member.role !== 'owner' || isOwner);
  const roleOptions: UserRole[] = isOwner ? ['owner', 'admin', 'member'] : ['admin', 'member'];

  const setRole = async (role: UserRole) => {
    if (role === member.role) return;
    setRoleBusy(true);
    setError('');
    try {
      await changeMemberRole(member.userId, role);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRoleBusy(false);
    }
  };

  const remove = async () => {
    if (!confirm(`Remove ${member.name || member.email} from this organization?`)) return;
    setRoleBusy(true);
    setError('');
    try {
      await removeMember(member.userId);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
      setRoleBusy(false);
    }
  };

  const setPair = (i: number, patch: Partial<{ key: string; value: string }>) =>
    setAttrs((a) => a.map((p, j) => (j === i ? { ...p, ...patch } : p)));

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const obj: Record<string, string> = {};
      for (const { key, value } of attrs) if (key.trim()) obj[key.trim()] = value;
      await updateUserAttributes(member.userId, obj);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
      setEditing(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const summary = Object.entries(member.attributes ?? {});

  return (
    <li className="member-list__item member-list__item--stack">
      <div className="member-list__top">
        <div>
          <div className="member-list__name">
            {member.name || member.email}
            {isSelf && <span className="muted"> (you)</span>}
          </div>
          <div className="muted">{member.email}</div>
        </div>
        <div className="member-list__controls">
          {canEditRole ? (
            <select
              className="role-select"
              value={member.role}
              disabled={roleBusy}
              onChange={(e) => void setRole(e.target.value as UserRole)}
              aria-label={`Role for ${member.email}`}
            >
              {roleOptions.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          ) : (
            <span className={`role-pill role-pill--${member.role}`}>{member.role}</span>
          )}
          {canManage && !isSelf && (member.role !== 'owner' || isOwner) && (
            <button
              type="button"
              className="btn-ghost btn-ghost--sm btn-ghost--danger"
              onClick={() => void remove()}
              disabled={roleBusy}
              title="Remove from organization"
            >
              Remove
            </button>
          )}
        </div>
      </div>
      {canManage && member.role === 'member' && (
        <div className="member-attrs">
          {!editing ? (
            <div className="member-attrs__view">
              {summary.length === 0 ? (
                <span className="muted">No row-security attributes</span>
              ) : (
                summary.map(([k, v]) => (
                  <span key={k} className="attr-chip">{k}: {v}</span>
                ))
              )}
              <button type="button" className="btn-ghost btn-ghost--sm" onClick={() => setEditing(true)}>
                {summary.length ? 'Edit' : 'Add attributes'}
              </button>
            </div>
          ) : (
            <div className="member-attrs__edit">
              <p className="field__help">
                Attributes like <code>region = East</code> drive row-level security: a source’s row policy
                filters rows to the member’s value.
              </p>
              {attrs.map((p, i) => (
                <div key={i} className="attr-pair">
                  <input placeholder="attribute (e.g. region)" value={p.key} onChange={(e) => setPair(i, { key: e.target.value })} />
                  <span>=</span>
                  <input placeholder="value (e.g. East)" value={p.value} onChange={(e) => setPair(i, { value: e.target.value })} />
                  <button type="button" className="tile__btn tile__btn--danger" onClick={() => setAttrs((a) => a.filter((_, j) => j !== i))}>✕</button>
                </div>
              ))}
              <div className="member-attrs__actions">
                <button type="button" className="btn-ghost btn-ghost--sm" onClick={() => setAttrs((a) => [...a, { key: '', value: '' }])}>＋ Add</button>
                <span style={{ flex: 1 }} />
                <button type="button" className="btn-ghost btn-ghost--sm" onClick={() => setEditing(false)} disabled={busy}>Cancel</button>
                <button type="button" className="btn-primary btn-primary--sm" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
              </div>
            </div>
          )}
          {saved && <span className="attr-saved">✓ Saved</span>}
          {error && <span className="settings-error">{error}</span>}
        </div>
      )}
    </li>
  );
}
