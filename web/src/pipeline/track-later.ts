import type { QuantumStatus, RunDetail } from '../api/types';
import { deploymentLine, forRevision, integrationLine, styleLine, type StageLine } from './later-stages';
import { currentQuantumStep, quantumLine, quantumProgress, substepState, type QuantumProgress, type SubstepState } from './quantum';
import { currentRefinementStep, refinementProgress, refinementState } from './refinement';
import type { QUANTUM_SUBSTEPS, REFINEMENT_SUBSTEPS, StageMeta } from './stages';
import type { StageStatuses, Station, StationStatus, SubTone } from './track';
import type { ViewId } from './views';

// Stations of the stages with screens of their own (4.4-4.8), folded into one station each (4.4 and 4.5 also
// spread into their steps when in focus). pipeline/track.ts puts them on the line.

const toneOf = (state: SubstepState): SubTone =>
  state === 'waiting' || state === 'available' ? 'wait' : state === 'failed' ? 'bad' : 'muted';

const folded = (stage: StageMeta, view: ViewId, [status, sub, subTone]: StageLine): Station => {
  const id = `stage-${stage.sec}` as ViewId;
  return { id, view: id, mark: stage.sec, shape: 'stage', name: stage.short, sub, subTone, status, selected: view === id };
};

/** A stage the run cannot have started (no model) or that waits for the 4.4 decision; null once the revision is accepted. */
function gate(p: QuantumProgress): StageLine | null {
  if (!p.hasModel) return ['idle', 'not started', 'muted'];
  if (p.rejectedInDacn) return ['failed', 'revision rejected in 4.4', 'bad'];
  if (!p.accepted) return ['idle', 'after the 4.4 decision', 'muted'];
  return null;
}

/** Stage 4.4 folded: done once the Human Review accepted the revision (the LLM check before it is advisory). */
export function refinementStation(stage: StageMeta, detail: RunDetail | null, view: ViewId): Station {
  const p = refinementProgress(detail);
  const line: StageLine = p.revision === null ? ['idle', 'not started', 'muted']
    : p.making ? ['running', `making rev ${p.revision + 1}`, 'accent']
    : p.decision === 'reject' ? ['failed', `rejected · rev ${p.revision}`, 'bad']
    : p.decision === 'accept' ? ['done', `accepted · rev ${p.revision}`, 'muted']
    : ['waiting', 'accept or reject', 'wait'];
  return folded(stage, view, line);
}

/** Stage 4.5 folded: open once 4.4 accepted the revision, done when its quantum selection is confirmed and CURRENT. */
export function quantumStageStation(stage: StageMeta, detail: RunDetail | null, view: ViewId, quantum: QuantumStatus | null): Station {
  const { state, sub } = quantumLine(quantumProgress(detail, quantum));
  return folded(stage, view, [state, sub, toneOf(state)]);
}

/** Stage 4.6 folded: GET .../style says whether it is computed, approved or rejected. */
export function styleStageStation(stage: StageMeta, detail: RunDetail | null, view: ViewId, statuses: StageStatuses): Station {
  const p = quantumProgress(detail, statuses.quantum);
  return folded(stage, view, gate(p) ?? styleLine(p, forRevision(detail, statuses.style)));
}

/** Stage 4.7 folded: GET .../integration says whether it is computed, decided or STALE. */
export function integrationStageStation(stage: StageMeta, detail: RunDetail | null, view: ViewId, statuses: StageStatuses): Station {
  const p = quantumProgress(detail, statuses.quantum);
  return folded(stage, view, gate(p) ?? integrationLine(p, forRevision(detail, statuses.integration)));
}

/** Stage 4.8 folded: GET .../deployment says whether 4.7 is computed and where 4.8 stands. */
export function deploymentStageStation(stage: StageMeta, detail: RunDetail | null, view: ViewId, statuses: StageStatuses): Station {
  const p = quantumProgress(detail, statuses.quantum);
  return folded(stage, view, gate(p) ?? deploymentLine(forRevision(detail, statuses.deployment)));
}

/** The folded station of an integrated stage (stages.ts `integrated`). */
export function integratedStation(stage: StageMeta, detail: RunDetail | null, view: ViewId, statuses: StageStatuses): Station {
  if (stage.sec === '4.4') return refinementStation(stage, detail, view);
  if (stage.sec === '4.5') return quantumStageStation(stage, detail, view, statuses.quantum ?? null);
  if (stage.sec === '4.7') return integrationStageStation(stage, detail, view, statuses);
  if (stage.sec === '4.8') return deploymentStageStation(stage, detail, view, statuses);
  return styleStageStation(stage, detail, view, statuses);
}

/** A step of stage 4.4 when it is in focus. */
export function refinementStepStation(step: (typeof REFINEMENT_SUBSTEPS)[number], detail: RunDetail | null, view: ViewId): Station {
  const progress = refinementProgress(detail);
  const { state, sub } = refinementState(step.key, progress);
  return {
    id: step.view, view: step.view, mark: step.mark, shape: 'step', name: step.name, sub, status: state as StationStatus, subTone: toneOf(state),
    selected: view === step.view || (view === 'stage-4.4' && step.key === currentRefinementStep(progress)),
  };
}

/** A step of stage 4.5 when it is in focus; the stage address selects the step the round is on. */
export function quantumStation(step: (typeof QUANTUM_SUBSTEPS)[number], detail: RunDetail | null, view: ViewId, quantum: QuantumStatus | null): Station {
  const p = quantumProgress(detail, quantum);
  const selected = view === step.view || (view === 'stage-4.5' && step.key === currentQuantumStep(p));
  const { state, sub } = substepState(step.key, p);
  return { id: step.view, view: step.view, mark: step.mark, shape: 'step', name: step.name, sub, subTone: toneOf(state), status: state, selected };
}
