import type { StreamEvent } from '@ttsr/shared';
import { useCallback, useRef, useState } from 'react';
import { askStream } from './api.js';
import type { Turn } from './types.js';

function newTurn(question: string): Turn {
  return {
    id: crypto.randomUUID(),
    question,
    stageStates: {},
    sawCorrection: false,
    attempt: 1,
    chartRequested: false,
    summary: '',
    cached: false,
    status: 'streaming',
  };
}

/** Fold a single stream event into a turn (immutably). */
function applyEvent(turn: Turn, event: StreamEvent): Turn {
  switch (event.type) {
    case 'mode':
      return { ...turn, kind: event.kind, presentation: event.presentation };
    case 'stage': {
      const state = event.status === 'start' ? 'active' : event.detail === 'error' ? 'error' : 'done';
      return {
        ...turn,
        sawCorrection: turn.sawCorrection || event.stage === 'correction',
        stageStates: { ...turn.stageStates, [event.stage]: state },
      };
    }
    case 'route':
      return { ...turn, sourceName: event.sourceName, engine: event.engine };
    case 'sql':
      return { ...turn, sql: event.sql, attempt: event.attempt };
    case 'rows':
      return {
        ...turn,
        columns: event.columns,
        rows: event.rows,
        rowCount: event.rowCount,
        chart: event.chart,
        chartRequested: event.chartRequested,
      };
    case 'narration':
      return { ...turn, summary: turn.summary + event.delta };
    case 'result':
      return {
        ...turn,
        status: 'done',
        result: event.result,
        kind: event.result.kind,
        presentation: event.result.presentation,
        cached: event.result.cached,
        sourceName: event.result.sourceName,
        engine: event.result.engine,
        currency: event.result.currency,
        // The result is authoritative — trust its rows/summary over deltas.
        sql: event.result.sql,
        columns: event.result.columns,
        rows: event.result.rows,
        rowCount: event.result.rowCount,
        chart: event.result.chart,
        chartRequested: event.result.chartRequested,
        summary: event.result.summary,
      };
    case 'error':
      return { ...turn, status: 'error', error: event.message };
    default:
      return turn;
  }
}

export function useAsk() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const sessionId = useRef<string>(crypto.randomUUID());

  const ask = useCallback(async (question: string, sourceId?: string) => {
    const turn = newTurn(question);
    setTurns((prev) => [...prev, turn]);
    setIsStreaming(true);

    await askStream(question, {
      sessionId: sessionId.current,
      ...(sourceId ? { sourceId } : {}),
      onEvent: (event) => {
        setTurns((prev) =>
          prev.map((t) => (t.id === turn.id ? applyEvent(t, event) : t)),
        );
      },
    });

    // Safety net: if the stream ended without a terminal event, close the turn.
    setTurns((prev) =>
      prev.map((t) =>
        t.id === turn.id && t.status === 'streaming'
          ? { ...t, status: t.error ? 'error' : 'done' }
          : t,
      ),
    );
    setIsStreaming(false);
  }, []);

  return { turns, ask, isStreaming, sessionId: sessionId.current };
}
