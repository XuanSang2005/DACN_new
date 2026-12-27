import type { DeploymentStatus, IntegrationStatus, RunDetail, StyleStatus } from '../api/types';
import type { QuantumProgress } from './quantum';
import type { StationStatus, SubTone } from './track';

// Where the current revision stands in stages 4.6, 4.7 and 4.8, for their folded stations: GET .../style,
// GET .../integration and GET .../deployment, which the run detail does not carry. Before one has answered,
// the station says what the stage waits for; afterwards it says not computed, computed (a decision is due),
// STALE, approved (provisional or not), gone on without a style (4.6) or rejected. One tone per state: done is muted, what needs the user is
// `wait`, a rejection is `bad`.

export type StageLine = [status: StationStatus, sub: string, tone: SubTone];

/** A status about the revision on screen; one of an older revision (or none) counts as not loaded. */
export function forRevision<T extends { revision: number | null }>(detail: RunDetail | null, status: T | null | undefined): T | null {
  const revision = detail?.model?.revision;
  return status && revision !== undefined && status.revision === revision ? status : null;
}

interface Decided { decision: 'HUMAN_APPROVED' | 'HUMAN_REJECTED'; provisional: boolean; current: boolean }

/** The latest decision on the current result, as a station line; null when none was made on it. */
function decisionLine(decisions: Decided[]): StageLine | null {
  const latest = decisions.filter((d) => d.current).at(-1);
  if (!latest) return null;
  if (latest.decision === 'HUMAN_REJECTED') return ['failed', 'rejected', 'bad'];
  return latest.provisional ? ['done', 'approved (provisional)', 'muted'] : ['done', 'approved', 'muted'];
}

const STALE: StageLine = ['waiting', 'STALE · compute again', 'wait'];
const DECIDE: StageLine = ['waiting', 'computed · decide', 'wait'];
const COMPUTE: StageLine = ['available', 'not computed', 'wait'];
const QUANTA_FIRST: StageLine = ['idle', 'confirm quanta in 4.5 first', 'muted'];

/** Stage 4.6 on an accepted revision. A result that no longer rests on the confirmed quanta is not done, whatever was decided on it. */
export function styleLine(p: QuantumProgress, status: StyleStatus | null): StageLine {
  if (!status?.accepted) return p.selection === 'CURRENT' ? ['available', 'quanta confirmed · compute', 'wait'] : ['available', 'group quanta, compute', 'wait'];
  if (!status.recommendation) return COMPUTE;
  if (status.outdated !== null) return status.profile?.groupsFrom === 'given' ? ['waiting', 'not on the 4.5 quanta', 'wait'] : STALE;
  const latest = status.decisions.filter((d) => d.current).at(-1);
  // A result without a style leaves nothing to approve: the decision is to go on without one, or to reject it.
  if (!latest) return status.recommendation.state === 'INCOMPATIBLE' ? ['waiting', 'no style · decide', 'wait'] : DECIDE;
  if (latest.decision === 'HUMAN_NO_STYLE') return ['done', 'no style', 'muted'];
  return latest.decision === 'HUMAN_REJECTED' ? ['failed', 'rejected', 'bad'] : ['done', 'approved', 'muted'];
}

/** Stage 4.7 on an accepted revision. */
export function integrationLine(p: QuantumProgress, status: IntegrationStatus | null): StageLine {
  if (!status?.accepted) return p.selection === 'CURRENT' ? ['available', 'quanta confirmed · integrate', 'wait'] : QUANTA_FIRST;
  if (!status.output) return status.readiness.selectionId ? COMPUTE : QUANTA_FIRST;
  if (status.stale) return STALE;
  return decisionLine(status.decisions) ?? DECIDE;
}

/** Stage 4.8 on an accepted revision. */
export function deploymentLine(status: DeploymentStatus | null): StageLine {
  if (!status?.accepted) return ['idle', 'after 4.7', 'muted'];
  if (status.computedAt === null) return status.integration.computed ? COMPUTE : ['idle', 'compute 4.7 first', 'muted'];
  if (status.stale) return STALE;
  // The model was derived from a 4.7 result whose own input changed since: its decision rests on an old 4.7.
  if (status.integration.stale) return ['waiting', 'STALE · 4.7 changed', 'wait'];
  return decisionLine(status.decisions) ?? DECIDE;
}
