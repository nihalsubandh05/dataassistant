import { useRef, useState } from 'react';
import { downloadXlsx, markCorrect } from '../api.js';
import { downloadChartPng } from '../chartExport.js';
import { downloadCsv } from '../csv.js';
import { formatCost, formatMs } from '../format.js';
import type { Turn } from '../types.js';
import { PipelineStatus } from './PipelineStatus.js';
import { ResultChart } from './ResultChart.js';
import { VegaChart } from './VegaChart.js';
import { ResultTable } from './ResultTable.js';
import { SqlDisclosure } from './SqlDisclosure.js';

function engineLabel(engine?: string): string {
  if (engine === 'mongodb') return 'MongoDB';
  if (engine === 'postgres') return 'Postgres';
  if (engine === 'federated') return 'Federated';
  if (engine === 'multi') return 'Multiple sources';
  if (engine === 'documents') return 'Document';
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
      {turn.engine === 'documents' ? (
        <span className="meta__item">answered from document</span>
      ) : turn.engine === 'multi' ? (
        <span className="meta__item">combined from multiple sources</span>
      ) : (
        turn.rowCount !== undefined && (
          <span className="meta__item">
            {turn.rowCount} row{turn.rowCount === 1 ? '' : 's'}
          </span>
        )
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

export function TurnCard({
  turn,
  isDev,
  canMarkCorrect = false,
}: {
  turn: Turn;
  isDev: boolean;
  canMarkCorrect?: boolean;
}) {
  const [userWantsChart, setUserWantsChart] = useState(false);
  const [showData, setShowData] = useState(false);
  const [marked, setMarked] = useState<'idle' | 'saving' | 'saved'>('idle');

  const isChat = turn.kind === 'chat';
  const isText = turn.presentation === 'text';
  const isChartReq = turn.presentation === 'chart';
  const wantsFile = turn.download === 'excel' || turn.download === 'csv';
  const hasData = Boolean(turn.rows && turn.columns && turn.rows.length > 0);
  const hasVega = Boolean(turn.vegaSpec);
  const chartable = hasData && (hasVega || Boolean(turn.chart && turn.chart.type !== 'none'));
  // Show a chart when the question asked for one (or the user opts in) and it's chartable.
  const showChart = chartable && (isChartReq || userWantsChart);
  // The table is the PRIMARY view only for a plain table answer — not when the
  // answer is a chart, a file download, or a prose explanation. In those cases
  // it's tucked behind a "Show data" toggle. Table is also the safe fallback.
  const showTablePrimary = !isChat && hasData && !showChart && !wantsFile && !isText;
  const showDataToggle = !isChat && hasData && !showTablePrimary;

  const chartRef = useRef<HTMLDivElement>(null);
  const exportName = (turn.sourceName || 'result').replace(/\s+/g, '-').toLowerCase();
  const exportCsv = () => downloadCsv(exportName, turn.columns!, turn.rows!);
  const exportExcel = () => void downloadXlsx(exportName, turn.columns!, turn.rows!).catch(() => {});
  const exportPng = () => downloadChartPng(chartRef.current, exportName);

  const saveCorrect = async () => {
    if (!turn.result || !hasData) return;
    setMarked('saving');
    try {
      await markCorrect({
        question: turn.question,
        sourceId: turn.result.sourceId || null,
        sourceName: turn.sourceName || null,
        columns: turn.columns!.map((c) => c.name),
        rows: turn.rows!,
      });
      setMarked('saved');
    } catch {
      setMarked('idle');
    }
  };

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

        {showChart && (
          <div className="chart-wrap" ref={chartRef}>
            {hasVega ? (
              <VegaChart spec={turn.vegaSpec!} rows={turn.rows!} />
            ) : (
              turn.chart && <ResultChart chart={turn.chart} columns={turn.columns!} rows={turn.rows!} />
            )}
          </div>
        )}

        {showTablePrimary && <ResultTable columns={turn.columns!} rows={turn.rows!} />}

        {showDataToggle && (
          <div className="data-disclosure">
            <button type="button" className="viz-button" onClick={() => setShowData((v) => !v)}>
              {showData ? '▾ Hide data' : `▸ Show data (${turn.rowCount} row${turn.rowCount === 1 ? '' : 's'})`}
            </button>
            {showData && <ResultTable columns={turn.columns!} rows={turn.rows!} />}
          </div>
        )}

        {/* Downloads + visualization — the requested format is highlighted. */}
        {!isChat && hasData && (
          <div className="result-actions">
            <button
              type="button"
              className={`viz-button${turn.download === 'excel' ? ' viz-button--primary' : ''}`}
              onClick={exportExcel}
            >
              ⬇ {turn.download === 'excel' ? 'Download Excel' : 'Excel'}
            </button>
            <button
              type="button"
              className={`viz-button${turn.download === 'csv' ? ' viz-button--primary' : ''}`}
              onClick={exportCsv}
            >
              ⬇ {turn.download === 'csv' ? 'Download CSV' : 'CSV'}
            </button>
            {showChart && (
              <button type="button" className="viz-button" onClick={exportPng}>
                ⬇ PNG
              </button>
            )}
            {!showChart && chartable && (
              <button type="button" className="viz-button" onClick={() => setUserWantsChart(true)}>
                📊 Chart
              </button>
            )}
            {canMarkCorrect && turn.status === 'done' && (
              <button
                type="button"
                className="viz-button"
                onClick={saveCorrect}
                disabled={marked !== 'idle'}
                title="Confirm this answer is correct — saves it as an accuracy test"
              >
                {marked === 'saved' ? '✓ Saved to tests' : marked === 'saving' ? 'Saving…' : '✓ Mark correct'}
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
