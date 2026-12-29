import type { DeploymentStatus, IntegrationStatus, QuantumStatus, RunDetail, StyleStatus } from '../api/types';
import type { CoverageView } from './coverage';
import { quantumProgress } from './quantum';
import { QUANTUM_SUBSTEPS, REFINEMENT_SUBSTEPS, STAGES } from './stages';
import { loopRevisions } from './revisions';
import type { StepStatus } from './status';
import { foldedStation, runStage, stepStation } from './track-released';
import { integratedStation, quantumStation, refinementStepStation } from './track-later';
import { viewOfStep, type ViewId } from './views';

// The stations of the journey for one screen (layout/Track.tsx draws them). Only the stage in
// focus is spread into its steps; any other stage is one square station. The stations themselves
// are built in track-released.ts (4.2, 4.3) and track-later.ts (4.4-4.8).

/** `available`: the user can act on it now (drawn like `waiting`); `locked`: it cannot start yet (drawn like `idle`). */
export type StationStatus = StepStatus | 'locked' | 'available';
export type SubTone = 'muted' | 'wait' | 'accent' | 'bad';

export interface Station {
  id: string;
  /** Where a click goes. */
  view: ViewId;
  /** Text inside the marker: the step number, or the report section of a stage. */
  mark: string;
  shape: 'step' | 'stage';
  name: string;
  sub: string;
  subTone: SubTone;
  status: StationStatus;
  selected: boolean;
  /** The first station that needs the user (TrackModel `next`). */
  next?: boolean;
}

export interface TrackModel {
  stations: Station[];
  /** The stage whose steps are spread out, as station indexes. */
  bracket: { from: number; to: number; label: string } | null;
  /** Steps 5-7, when they are on the track. */
  loop: { from: number; to: number; label: string } | null;
  /** Index of the last station the run has reached; -1 before step 0. */
  reached: number;
  /** Index of the last station that can be opened (the rest is drawn dashed). */
  released: number;
  /** Index of the first station that needs the user (a decision, an answer, a computation); -1 when none. */
  next: number;
}

/**
 * What the run detail does not carry: GET .../quantum (4.5 rounds and selection), .../style (4.6), .../integration (4.7)
 * and .../deployment (4.8), and step 4's coverage (4-mapping/output.json).
 */
export interface StageStatuses {
  quantum?: QuantumStatus | null;
  style?: StyleStatus | null;
  coverage?: CoverageView | null;
  integration?: IntegrationStatus | null;
  deployment?: DeploymentStatus | null;
}

export function buildTrack(detail: RunDetail | null, screen: ViewId, totalReq: number | null, statuses: StageStatuses = {}): TrackModel {
  // The model editor opened from stage 4.4 is part of its decision.
  const view = screen === 'stage-4.4-edit' ? 'stage-4.4-decision' : screen;
  const quantum = statuses.quantum ?? null;
  const quantumFocus = view === 'stage-4.5' || QUANTUM_SUBSTEPS.some((step) => step.view === view);
  const refinementFocus = view === 'stage-4.4' || REFINEMENT_SUBSTEPS.some((step) => step.view === view);
  const inFocus = quantumFocus ? '4.5' : refinementFocus ? '4.4' : STAGES.find((s) => s.steps.some((k) => viewOfStep(k) === view))?.sec ?? (view === 'new' ? '4.2' : runStage(detail));
  const stations: Station[] = [];
  let bracket: TrackModel['bracket'] = null;

  for (const stage of STAGES) {
    if (stage.sec === '4.4' && refinementFocus) {
      const from = stations.length;
      for (const step of REFINEMENT_SUBSTEPS) stations.push(refinementStepStation(step, detail, view));
      bracket = { from, to: stations.length - 1, label: `STAGE 4.4 · ${stage.name.toUpperCase()}` };
    }
    else if (stage.sec === '4.5' && quantumFocus) {
      const from = stations.length;
      for (const step of QUANTUM_SUBSTEPS) stations.push(quantumStation(step, detail, view, quantum));
      bracket = { from, to: stations.length - 1, label: `STAGE 4.5 · ${stage.short.toUpperCase()}` };
    }
    else if (stage.integrated) stations.push(integratedStation(stage, detail, view, statuses));
    else if (stage.sec !== inFocus) stations.push(foldedStation(stage, detail));
    else {
      const from = stations.length;
      for (const key of stage.steps) stations.push(stepStation(key, detail, view, totalReq, statuses.coverage ?? null));
      bracket = { from, to: stations.length - 1, label: `STAGE ${stage.sec} · ${stage.name.toUpperCase()}` };
    }
  }

  // A folded stage with a screen of its own on screen (4.6, 4.7, 4.8): the bracket names it, over its one station.
  const shown = STAGES.find((stage) => stage.integrated && `stage-${stage.sec}` === view);
  const at = shown ? stations.findIndex((s) => s.id === view) : -1;
  if (shown && at >= 0) bracket = { from: at, to: at, label: `STAGE ${shown.sec} · ${shown.short.toUpperCase()}` };

  const reachedStatuses: StationStatus[] = ['done', 'running', 'waiting', 'failed'];
  const next = detail && detail.state !== 'running' ? stations.findIndex((s) => s.status === 'waiting' || s.status === 'available') : -1;
  if (next >= 0) stations[next] = { ...stations[next]!, next: true };
  return {
    stations,
    next,
    bracket,
    loop: loopOf(stations, detail, quantum),
    reached: stations.reduce((last, s, i) => (reachedStatuses.includes(s.status) ? i : last), -1),
    released: stations.reduce((last, s, i) => (s.status === 'locked' ? last : i), -1),
  };
}

/** The arc over steps 5-7, labelled with the revisions the loop went through (not those a person made after it). */
function loopOf(stations: Station[], detail: RunDetail | null, quantum: QuantumStatus | null): TrackModel['loop'] {
  // Stage 4.5: the selection loops back to a new round's review with the reviewer's feedback.
  const review = stations.findIndex((s) => s.id === QUANTUM_SUBSTEPS[0].view);
  const candidates = stations.findIndex((s) => s.id === QUANTUM_SUBSTEPS.at(-1)!.view);
  if (review >= 0 && candidates >= 0) {
    const round = quantumProgress(detail, quantum).round;
    return { from: review, to: candidates, label: round > 1 ? `↻ feedback · round ${round}` : '↻ feedback loop' };
  }
  const from = stations.findIndex((s) => s.id === '5-interactions');
  const to = stations.findIndex((s) => s.id === '7-restructure');
  if (from < 0 || to < 0) return null;
  const revs = detail ? loopRevisions(detail) : [];
  return { from, to, label: revs.length > 1 ? `↻ rev ${revs.join(' → ')}` : '↻ loop' };
}
