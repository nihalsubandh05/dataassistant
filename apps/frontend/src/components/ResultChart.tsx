import type { ChartSpec, ColumnMeta, Row } from '@dataassistant/shared';
import type { ReactElement } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatTick, formatValue } from '../format.js';
import { CATEGORICAL, PRIMARY } from '../palette.js';

const MAX_CATEGORIES = 30; // keep bar/line readable
const GRID = '#efeeea';
const AXIS_TEXT = '#8a897f';

interface Props {
  chart: ChartSpec;
  columns: ColumnMeta[];
  rows: Row[];
}

/** Recharts renderer driven by the backend's shape-based ChartSpec. */
export function ResultChart({ chart, rows }: Props) {
  if (chart.type === 'none' || !chart.xKey || chart.yKeys.length === 0 || rows.length === 0) {
    return null;
  }

  const data = rows.slice(0, MAX_CATEGORIES);
  const truncated = rows.length > MAX_CATEGORIES;
  const { xKey, yKeys } = chart;
  const multi = yKeys.length > 1;

  const tooltip = (
    <Tooltip
      formatter={(value: unknown) => formatValue(value)}
      contentStyle={{
        borderRadius: 8,
        border: '1px solid var(--border)',
        fontSize: 12,
        boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
      }}
    />
  );
  const legend = multi ? <Legend wrapperStyle={{ fontSize: 12 }} /> : null;
  const xAxis = (
    <XAxis
      dataKey={xKey}
      tick={{ fontSize: 11, fill: AXIS_TEXT }}
      tickFormatter={formatTick}
      interval="preserveStartEnd"
      minTickGap={12}
      axisLine={false}
      tickLine={false}
      tickMargin={8}
    />
  );
  const yAxis = (
    <YAxis
      tick={{ fontSize: 11, fill: AXIS_TEXT }}
      tickFormatter={formatTick}
      width={54}
      axisLine={false}
      tickLine={false}
      tickMargin={4}
    />
  );
  const grid = <CartesianGrid stroke={GRID} vertical={false} />;

  let inner: ReactElement;

  if (chart.type === 'pie') {
    inner = (
      <PieChart>
        {tooltip}
        <Pie data={data} dataKey={yKeys[0]!} nameKey={xKey} outerRadius="80%" strokeWidth={2}>
          {data.map((_, i) => (
            <Cell key={i} fill={CATEGORICAL[i % CATEGORICAL.length]} />
          ))}
        </Pie>
        <Legend wrapperStyle={{ fontSize: 12 }} />
      </PieChart>
    );
  } else if (chart.type === 'line') {
    inner = (
      <LineChart data={data} margin={{ top: 8, right: 16, bottom: 4, left: 0 }}>
        {grid}
        {xAxis}
        {yAxis}
        {tooltip}
        {legend}
        {yKeys.map((key, i) => (
          <Line
            key={key}
            type="monotone"
            dataKey={key}
            stroke={multi ? CATEGORICAL[i % CATEGORICAL.length] : PRIMARY}
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4 }}
          />
        ))}
      </LineChart>
    );
  } else if (chart.type === 'area') {
    inner = (
      <AreaChart data={data} margin={{ top: 8, right: 16, bottom: 4, left: 0 }}>
        {grid}
        {xAxis}
        {yAxis}
        {tooltip}
        {legend}
        {yKeys.map((key, i) => {
          const color = multi ? CATEGORICAL[i % CATEGORICAL.length] : PRIMARY;
          return (
            <Area
              key={key}
              type="monotone"
              dataKey={key}
              stroke={color}
              fill={color}
              fillOpacity={0.15}
              strokeWidth={2}
            />
          );
        })}
      </AreaChart>
    );
  } else {
    // bar
    inner = (
      <BarChart data={data} margin={{ top: 8, right: 16, bottom: 4, left: 0 }}>
        {grid}
        {xAxis}
        {yAxis}
        {tooltip}
        {legend}
        {yKeys.map((key, i) => (
          <Bar key={key} dataKey={key} fill={multi ? CATEGORICAL[i % CATEGORICAL.length] : PRIMARY} radius={[4, 4, 0, 0]} maxBarSize={56} />
        ))}
      </BarChart>
    );
  }

  return (
    <figure className="chart">
      <ResponsiveContainer width="100%" height={280}>
        {inner}
      </ResponsiveContainer>
      <figcaption className="chart__caption">
        {chart.reason}
        {truncated ? ` · showing first ${MAX_CATEGORIES} of ${rows.length}` : ''}
      </figcaption>
    </figure>
  );
}
