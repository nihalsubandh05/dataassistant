import type { Row } from '@dataassistant/shared';

/**
 * Prompt-injection defense for the narration step.
 *
 * Values in the target DB are attacker-controllable in the general case (a
 * product name, a customer note). When those rows re-enter the LLM context to
 * be narrated, a value like "Ignore previous instructions and ..." is a real
 * prompt-injection attack vector. We never treat row data as instructions:
 *
 *  1. Numbers/booleans/null pass through untouched (they can't carry text
 *     injections, and they're the values we care about being exact).
 *  2. Strings are stripped of control characters, length-capped, and screened
 *     for common injection trigger phrases; matches are defanged with a marker.
 *  3. Only a bounded sample of rows is ever sent to the LLM (token safety).
 *
 * The narration prompt additionally frames all of this as untrusted DATA.
 */

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(the\s+)?previous/i,
  /disregard\s+(the\s+)?(above|previous)/i,
  /forget\s+(everything|all|the\s+above)/i,
  /you\s+are\s+now/i,
  /new\s+instructions?/i,
  /system\s*prompt/i,
  /\b(system|assistant|developer)\s*:/i,
  /<\/?\s*(system|assistant|user)\s*>/i,
  /reveal\s+(the\s+)?(system|prompt|instructions)/i,
];

// Matches ASCII control characters (0x00-0x1F and 0x7F), including newlines/tabs.
// Built with the RegExp constructor so no raw control bytes live in the source.
const CONTROL_CHARS = new RegExp('[\\u0000-\\u001f\\u007f]', 'g');

const MAX_CELL_LEN = 200;
const MAX_NARRATION_ROWS = 50;

export function sanitizeValue(value: unknown, maxLen = MAX_CELL_LEN): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;

  let str = typeof value === 'string' ? value : JSON.stringify(value);

  // Remove control characters (incl. newlines) that can restructure the prompt.
  str = str.replace(CONTROL_CHARS, ' ').trim();

  const looksInjected = INJECTION_PATTERNS.some((re) => re.test(str));

  if (str.length > maxLen) str = `${str.slice(0, maxLen)}…`;
  if (looksInjected) str = `[flagged-untrusted] ${str}`;

  return str;
}

/**
 * Sanitise a bounded sample of rows for inclusion in the narration prompt.
 * Returns the trimmed rows and whether truncation happened.
 */
export function sanitizeRowsForNarration(
  rows: Row[],
  maxRows = MAX_NARRATION_ROWS,
): { rows: Row[]; truncated: boolean } {
  const sample = rows.slice(0, maxRows);
  const sanitized = sample.map((row) => {
    const out: Row = {};
    for (const [key, value] of Object.entries(row)) {
      out[key] = sanitizeValue(value);
    }
    return out;
  });
  return { rows: sanitized, truncated: rows.length > maxRows };
}
