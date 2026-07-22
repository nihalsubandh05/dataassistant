import type { PipelineStage } from '@ttsr/shared';
import { DISPLAY_STAGES, STAGE_LABELS, type StageState, type Turn } from '../types.js';

/** Horizontal stepper: routing → retrieval → generating SQL → validating → running → summarising. */
export function PipelineStatus({ turn }: { turn: Turn }) {
  // Insert the self-correction step after generation only if it actually ran.
  const stages: PipelineStage[] = turn.sawCorrection
    ? DISPLAY_STAGES.flatMap((s) => (s === 'generation' ? [s, 'correction' as PipelineStage] : [s]))
    : DISPLAY_STAGES;

  return (
    <ol className="stepper" aria-label="pipeline progress">
      {stages.map((stage) => {
        const state: StageState = turn.stageStates[stage] ?? 'pending';
        return (
          <li key={stage} className={`step step--${state}`}>
            <span className="step__dot" aria-hidden>
              {state === 'done' ? '✓' : state === 'error' ? '×' : ''}
            </span>
            <span className="step__label">
              {STAGE_LABELS[stage]}
              {stage === 'generation' && turn.attempt > 1 ? ` (try ${turn.attempt})` : ''}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
