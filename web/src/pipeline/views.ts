import type { RunDetail } from '../api/types';
import { QUANTUM_SUBSTEPS, REFINEMENT_SUBSTEPS, STAGES } from './stages';
import { nextStep, revising } from './status';
import { stepMeta, STEPS, type StepKey } from './steps';

// The screens of the UI and which one an address shows (app/RunScreen.tsx renders them).

/** One screen. 'new' takes an input before any run exists; `stage-4.x` is a stage with screens of its own (4.4-4.8). */
export type ViewId = 'new' | '0-input' | '1-clarify' | '2-workflows' | '3-components' | '4-mapping' | '5-interactions' | '6-characteristics' | '7-restructure' | 'result' | 'edit-model' | `stage-${string}`;

/** Steps 8 and 9 share the result screen: the diagram and its review. */
export const viewOfStep = (key: StepKey): ViewId => (key === '8-render' || key === '9-review' ? 'result' : key);

interface Editor { view: ViewId; back: { label: string; view: ViewId } }
/** The editor of the model. The result and stage 4.4 open it each under an address of its own, so that its way back leads to the one it was opened from. */
export const EDITORS: Editor[] = [
  { view: 'edit-model', back: { label: '4.3 Diagram', view: 'result' } },
  { view: 'stage-4.4-edit', back: { label: '4.4 Review', view: 'stage-4.4-decision' } },
];

const isView = (v: string): v is ViewId =>
  v === 'result' || EDITORS.some((e) => e.view === v) || QUANTUM_SUBSTEPS.some((step) => step.view === v) || REFINEMENT_SUBSTEPS.some((step) => step.view === v) || (v.startsWith('stage-') && STAGES.some((s) => s.integrated && `stage-${s.sec}` === v)) || STEPS.some((s) => s.key === v && viewOfStep(s.key) === v);

/**
 * The view a route shows. Without a step it follows the run: the questions while the Solution Architect is
 * awaited, the step being run, the result once there is a model, else the last step that wrote something.
 */
export function resolveView(step: string, detail: RunDetail): ViewId {
  if (step === '8-render' || step === '9-review') return 'result';
  if (isView(step)) return step;
  if (detail.state === 'awaiting_answers') return '1-clarify';
  // While a comment is made into another revision, the one on the result screen is still the one to look at.
  if (detail.state === 'running' && !revising(detail)) return viewOfStep(nextStep(detail) ?? '0-input');
  if (detail.model) return 'result';
  const last = detail.summary?.rows.at(-1)?.step.split('@')[0] as StepKey | undefined;
  return last && stepMeta(last) ? viewOfStep(last) : '0-input';
}
