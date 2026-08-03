import type { HTMLAttributes, ReactNode } from 'react';

/** A surface panel: white card, subtle border + shadow, consistent radius. */
export function Card({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`ui-card${className ? ` ${className}` : ''}`} {...rest}>
      {children}
    </div>
  );
}

/** A small status/label pill. */
export function Badge({ tone = 'accent', children }: { tone?: 'accent' | 'neutral' | 'ok'; children: ReactNode }) {
  const cls = tone === 'ok' ? 'badge--ok' : tone === 'neutral' ? 'tag--coming-soon' : 'tag--beta';
  return <span className={`tag ${cls}`}>{children}</span>;
}

/** An inline loading spinner. */
export function Spinner({ label }: { label?: string }) {
  return (
    <span className="spinner" role="status" aria-live="polite">
      <span className="spinner__ring" aria-hidden />
      {label && <span className="muted">{label}</span>}
    </span>
  );
}

/** A dashed placeholder for empty states. */
export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="settings-empty">{children}</div>;
}
