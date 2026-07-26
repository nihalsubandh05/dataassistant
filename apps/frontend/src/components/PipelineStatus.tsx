import { DISPLAY_STAGES, type Turn } from '../types.js';

/**
 * A slim progress bar shown while an answer is being produced. It advances as
 * the (internal) pipeline stages complete, but never exposes the stage names —
 * users just see progress, not "routing / retrieval / generation".
 */
export function PipelineStatus({ turn }: { turn: Turn }) {
  const total = DISPLAY_STAGES.length;
  const done = DISPLAY_STAGES.filter((s) => turn.stageStates[s] === 'done').length;
  const active = DISPLAY_STAGES.some((s) => turn.stageStates[s] === 'active');
  const errored = DISPLAY_STAGES.some((s) => turn.stageStates[s] === 'error');
  // A little past the last completed stage so it feels alive; capped until done.
  const pct = errored ? 100 : Math.max(6, Math.min(96, ((done + (active ? 0.5 : 0)) / total) * 100));

  return (
    <div
      className="progress"
      role="progressbar"
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label="Working"
    >
      <div
        className={`progress__bar${errored ? ' progress__bar--error' : ''}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}
