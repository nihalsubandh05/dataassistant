import type { Row } from '@ttsr/shared';
import { lazy, Suspense, useMemo, type ReactElement } from 'react';

// Lazy-load react-vega (which pulls in the heavy vega runtime) so it stays out
// of the main bundle and only downloads the first time a chart is shown.
const VegaEmbed = lazy(() => import('react-vega').then((m) => ({ default: m.VegaEmbed })));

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
      return { ...parsed, data: { values: rows }, width: 'container' };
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
