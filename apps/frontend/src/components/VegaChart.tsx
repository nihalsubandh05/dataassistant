import type { Row } from '@dataassistant/shared';
import { lazy, Suspense, useMemo, type ReactElement } from 'react';
import { CATEGORICAL, PRIMARY } from '../palette.js';

// Lazy-load react-vega (which pulls in the heavy vega runtime) so it stays out
// of the main bundle and only downloads the first time a chart is shown.
const VegaEmbed = lazy(() => import('react-vega').then((m) => ({ default: m.VegaEmbed })));

/**
 * A Vega-Lite theme that matches the app: Inter, recessive axes, a subtle
 * horizontal-only grid, our validated categorical palette, rounded bar ends, and
 * no chart border. Applied as the base `config`; anything the generated spec
 * sets wins over it.
 */
const VEGA_THEME = {
  font: "'Inter Variable', system-ui, -apple-system, sans-serif",
  background: 'transparent',
  view: { stroke: null },
  padding: 4,
  axis: {
    labelColor: '#8a897f',
    titleColor: '#6b6a66',
    gridColor: '#efeeea',
    domainColor: '#e7e6e1',
    tickColor: '#e7e6e1',
    labelFontSize: 11,
    titleFontSize: 12,
    titleFontWeight: 600,
    titlePadding: 8,
  },
  axisX: { grid: false, domain: false, ticks: false, labelAngle: 0 },
  axisY: { grid: true, domain: false, ticks: false },
  legend: {
    labelColor: '#6b6a66',
    titleColor: '#6b6a66',
    labelFontSize: 11,
    titleFontSize: 12,
    symbolType: 'circle',
    symbolSize: 90,
  },
  title: { color: '#1c1c1a', fontSize: 13, fontWeight: 600, anchor: 'start', dy: -4 },
  range: { category: [...CATEGORICAL] },
  bar: { cornerRadiusEnd: 4, color: PRIMARY },
  line: { strokeWidth: 2, color: PRIMARY },
  area: { line: true, opacity: 0.16, color: PRIMARY },
  point: { size: 70, filled: true, color: PRIMARY },
  rule: { color: '#c9c8c2' },
};

interface Props {
  /** Vega-Lite spec as JSON, WITHOUT data (the rows are injected here). */
  spec: string;
  rows: Row[];
}

/**
 * Render an LLM-generated Vega-Lite spec. The spec carries no data — we inject
 * the result rows as inline values, so the chart can only ever show these rows
 * (never fetch anything). Any parse/render problem falls back to a message; the
 * data table is always available alongside.
 */
export function VegaChart({ spec, rows }: Props): ReactElement {
  const withData = useMemo(() => {
    try {
      const parsed = JSON.parse(spec) as Record<string, unknown>;
      return {
        ...parsed,
        // The surrounding context (tile header / chat) already names the chart,
        // so drop the spec's own title to avoid a duplicate heading.
        title: null,
        // Our theme as the base; anything the generated spec set overrides it.
        config: { ...VEGA_THEME, ...((parsed.config as Record<string, unknown>) ?? {}) },
        data: { values: rows },
        width: 'container',
      };
    } catch {
      return null;
    }
  }, [spec, rows]);

  if (!withData) return <div className="muted">Couldn’t render this chart.</div>;

  return (
    <Suspense fallback={<div className="muted">Rendering chart…</div>}>
      <VegaEmbed
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        spec={withData as any}
        options={{ actions: false, renderer: 'svg' }}
        style={{ width: '100%' }}
      />
    </Suspense>
  );
}
