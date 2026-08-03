import { useState } from 'react';

/** Collapsible view of the generated query — transparency for trust. */
export function SqlDisclosure({ sql, label = 'View generated query' }: { sql: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(sql);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <details className="sql-disclosure">
      <summary>
        <span>{label}</span>
      </summary>
      <div className="sql-body">
        <button type="button" className="sql-copy" onClick={copy}>
          {copied ? 'Copied' : 'Copy'}
        </button>
        <pre>
          <code>{sql}</code>
        </pre>
      </div>
    </details>
  );
}
