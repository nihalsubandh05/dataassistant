import type { ConversationMessage, QueryResult, StreamEvent } from '@dataassistant/shared';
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

/** Rebuild a finished Turn from a stored QueryResult (loading a saved chat). */
function turnFromResult(question: string, result: QueryResult | null): Turn {
  const base = newTurn(question);
  if (!result) return { ...base, status: 'done', summary: '' };
  return {
    ...base,
    status: 'done',
    kind: result.kind,
    presentation: result.presentation,
    download: result.download,
    sourceName: result.sourceName,
    engine: result.engine,
    currency: result.currency,
    sql: result.sql,
    attempt: result.attempts,
    columns: result.columns,
    rows: result.rows,
    rowCount: result.rowCount,
    chart: result.chart,
    chartRequested: result.chartRequested,
    summary: result.summary,
    cached: result.cached,
    result,
  };
}

/** Fold a single stream event into a turn (immutably). */
function applyEvent(turn: Turn, event: StreamEvent): Turn {
  switch (event.type) {
    case 'mode':
      return { ...turn, kind: event.kind, presentation: event.presentation, download: event.download };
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
        download: event.result.download,
        cached: event.result.cached,
        sourceName: event.result.sourceName,
        engine: event.result.engine,
        currency: event.result.currency,
        sql: event.result.sql,
        columns: event.result.columns,
        rows: event.result.rows,
        rowCount: event.result.rowCount,
        chart: event.result.chart,
        vegaSpec: event.result.vegaSpec ?? null,
        chartRequested: event.result.chartRequested,
        summary: event.result.summary,
      };
    case 'error':
      return { ...turn, status: 'error', error: event.message };
    default:
      return turn;
  }
}

export function useAsk(onConversationChange?: () => void) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const convIdRef = useRef<string | null>(null);
  const changeCb = useRef(onConversationChange);
  changeCb.current = onConversationChange;

  const setConvId = (v: string | null) => {
    convIdRef.current = v;
    setConversationId(v);
  };

  const ask = useCallback(async (question: string, sourceId?: string) => {
    const turn = newTurn(question);
    setTurns((prev) => [...prev, turn]);
    setIsStreaming(true);

    await askStream(question, {
      ...(convIdRef.current ? { conversationId: convIdRef.current } : {}),
      ...(sourceId ? { sourceId } : {}),
      onEvent: (event) => {
        if (event.type === 'conversation') {
          const isNew = convIdRef.current === null;
          setConvId(event.conversationId);
          if (isNew) changeCb.current?.(); // new chat → refresh the sidebar list
          return;
        }
        setTurns((prev) => prev.map((t) => (t.id === turn.id ? applyEvent(t, event) : t)));
      },
    });

    setTurns((prev) =>
      prev.map((t) =>
        t.id === turn.id && t.status === 'streaming'
          ? { ...t, status: t.error ? 'error' : 'done' }
          : t,
      ),
    );
    setIsStreaming(false);
    changeCb.current?.(); // bump recency ordering in the sidebar
  }, []);

  const newChat = useCallback(() => {
    setConvId(null);
    setTurns([]);
  }, []);

  const loadConversation = useCallback((id: string, messages: ConversationMessage[]) => {
    setConvId(id);
    setTurns(messages.map((m) => turnFromResult(m.question, m.result)));
  }, []);

  return { turns, ask, isStreaming, conversationId, newChat, loadConversation };
}
