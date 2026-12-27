import type { DeploymentStatus } from '../../api/types';
import { RecomputeButton } from '../../layout/RecomputeButton';
import { plural } from '../../pipeline/format';
import { Sheet } from '../../ui';
import { isStale } from './stale';
import type { DeploymentApi } from './useDeployment';

/** Computes the deployment model (again) and says why it cannot: the same small sheet as the 4.7 compute panel. */
export function DeploymentComputePanel({ status, deployment }: { status: DeploymentStatus; deployment: DeploymentApi }) {
  const model = status.model;
  const error = deployment.error?.action === 'compute' ? deployment.error : null;
  // From an outdated 4.7 it would only derive the old model again.
  const canCompute = status.accepted && status.integration.computed && !status.integration.stale && !deployment.running;
  const stale = isStale(status);
  const reviewed = status.facts.filter((f) => f.review !== 'proposed').length;
  const decided = status.decisions.some((d) => d.current);
  /** What computing again throws away: the facts are read anew, so everything done on the old ones goes. */
  const lost = [
    ...(reviewed > 0 ? [plural(reviewed, 'reviewed fact')] : []), ...(status.placements.length > 0 ? [plural(status.placements.length, 'placement edit')] : []),
    ...(decided ? ['the decision'] : []),
  ];
  return (
    <Sheet strip={['Compute', model ? (stale ? 'STALE' : 'current') : 'not yet']}>
      <div className="grid gap-2 px-3.5 py-3 text-meta">
        <p className="m-0 text-ink-2">One LLM call reads the deployment facts from the requirements; the rest is code.</p>
        {status.reason && <p className="m-0 text-wait">{status.reason}</p>}
        {status.integration.note && <p className="m-0 text-ink-2">{status.integration.note}</p>}
        <span className="flex">
          <RecomputeButton first="Compute the deployment model" again={deployment.busy === 'compute' ? 'Reading deployment facts…' : 'Compute again (new LLM call)'}
            computed={!!model} stale={stale} atStake={lost.length > 0}
            busy={deployment.busy === 'compute'} disabled={!canCompute || deployment.busy !== null}
            warning={`Computing again makes a new LLM call for the facts and replaces the model. It drops ${lost.join(', ')}.`}
            onCompute={() => void deployment.compute()} />
        </span>
        {error && <p role="alert" className="m-0 text-bad">{error.message}</p>}
      </div>
    </Sheet>
  );
}
