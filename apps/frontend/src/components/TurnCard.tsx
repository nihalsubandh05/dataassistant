import { useEffect, useRef, useState } from 'react';
import { downloadXlsx } from '../api.js';
import { downloadCsv } from '../csv.js';
import { formatCost, formatMs } from '../format.js';
import type { Turn } from '../types.js';
import { PipelineStatus } from './PipelineStatus.js';
import { ResultChart } from './ResultChart.js';
import { ResultTable } from './ResultTable.js';
import { SqlDisclosure } from './SqlDisclosure.js';

function engineLabel(engine?: string): string {
  if (engine === 'mongodb') return 'MongoDB';
  if (engine === 'postgres') return 'Postgres';
  if (engine === 'federated') return 'Federated';
  return engine ?? '';
}

function MetaFooter({ turn, isDev }: { turn: Turn; isDev: boolean }) {
  const r = turn.result;
  const totalMs = r ? Object.values(r.timings).reduce((a, b) => a + b, 0) : 0;
  return (
    <div className="meta">
      {turn.sourceName && (
        <span className="meta__source">
          <span className="dot dot--ok" />
          {turn.sourceName}
          {turn.engine && <span className="engine-pill">{engineLabel(turn.engine)}</span>}
        </span>
      )}
      {turn.rowCount !== undefined && (
        <span className="meta__item">
          {turn.rowCount} row{turn.rowCount === 1 ? '' : 's'}
        </span>
      )}
      {turn.cached && <span className="badge badge--cache">cached</span>}
      {turn.attempt > 1 && <span className="badge badge--correct">self-corrected ×{turn.attempt - 1}</span>}
      {r && <span className="meta__item">{formatMs(totalMs)}</span>}
      {isDev && r?.usage && r.usage.totalTokens > 0 && (
        <span className="meta__item">
          {r.usage.totalTokens} tok · {formatCost(r.usage.estimatedCostUsd)}
        </span>
      )}
      {r?.traceUrl && (
        <a className="meta__trace" href={r.traceUrl} target="_blank" rel="noreferrer">
          View trace ↗
        </a>
      )}
    </div>
  );
}

export function TurnCard({ turn, isDev }: { turn: Turn; isDev: boolean }) {
  const [userWantsChart, setUserWantsChart] = useState(false);
  const [showData, setShowData] = useState(false);

  const isChat = turn.kind === 'chat';
  // Prose answers (details about one thing) lead with text and tuck the table away.
  const isText = turn.presentation === 'text';
  const hasData = Boolean(turn.rows && turn.columns && turn.rows.length > 0);
  const chartable = Boolean(turn.chart && turn.chart.type !== 'none' && hasData);
  // Charts appear by default only when the question asked; otherwise opt-in.
  const showChart = chartable && (turn.chartRequested || userWantsChart);

  const exportName = (turn.sourceName || 'result').replace(/\s+/g, '-').toLowerCase();
  const exportCsv = () => downloadCsv(exportName, turn.columns!, turn.rows!);
  const exportExcel = () => void downloadXlsx(exportName, turn.columns!, turn.rows!).catch(() => {});

  // When the user explicitly asked for a file ("give me an excel of…"), trigger
  // the download once the result is ready — as well as showing the buttons.
  const autoDone = useRef(false);
  useEffect(() => {
    if (autoDone.current || turn.status !== 'done' || !hasData) return;
    if (turn.download === 'excel') {
      autoDone.current = true;
      void exportExcel();
    } else if (turn.download === 'csv') {
      autoDone.current = true;
      exportCsv();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turn.status, turn.download, hasData]);

  return (
    <article className="turn" id={`turn-${turn.id}`}>
      <div className="turn__question">
        <p>{turn.question}</p>
      </div>

      <div className={`turn__answer${isChat ? ' turn__answer--chat' : ''}`}>
        {turn.status === 'streaming' && !isChat && <PipelineStatus turn={turn} />}

        {turn.error && (
          <div className="error-box" role="alert">
            <strong>Couldn’t answer that.</strong>
            <span>{turn.error}</span>
          </div>
        )}

        {turn.summary && <p className="summary">{turn.summary}</p>}

        {/* Conversational replies stop here — no table, chart, or source meta. */}
        {!isChat && isText && hasData && (
          <div className="data-disclosure">
            <button type="button" className="viz-button" onClick={() => setShowData((v) => !v)}>
              {showData ? '▾ Hide data' : `▸ Show data (${turn.rowCount} row${turn.rowCount === 1 ? '' : 's'})`}
            </button>
            {showData && <ResultTable columns={turn.columns!} rows={turn.rows!} />}
          </div>
        )}

        {!isChat && !isText && (
          <>
            {showChart && turn.chart && (
              <ResultChart chart={turn.chart} columns={turn.columns!} rows={turn.rows!} />
            )}
            {hasData && <ResultTable columns={turn.columns!} rows={turn.rows!} />}
          </>
        )}

        {/* Export the result — internal users live in spreadsheets. */}
        {!isChat && hasData && (
          <div className="result-actions">
            <button type="button" className="viz-button" onClick={exportExcel}>
              ⬇ Excel
            </button>
            <button type="button" className="viz-button" onClick={exportCsv}>
              ⬇ CSV
            </button>
            {chartable && !showChart && (
              <button type="button" className="viz-button" onClick={() => setUserWantsChart(true)}>
                📊 Chart
              </button>
            )}
          </div>
        )}

        {/* Provenance: the exact query is available to everyone as a trust signal. */}
        {!isChat && turn.sql && turn.status !== 'error' && (
          <SqlDisclosure sql={turn.sql} label="How was this answered?" />
        )}

        {!isChat && (turn.result || turn.sourceName) && turn.status !== 'error' && (
          <MetaFooter turn={turn} isDev={isDev} />
        )}
      </div>
    </article>
  );
}
