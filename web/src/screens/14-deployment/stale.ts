import type { DeploymentStatus } from '../../api/types';

/**
 * The model on screen no longer stands: its own input changed, or stage 4.7, which it was derived from, did. Either
 * way it is not the current output (PFR-09): it is marked, and it cannot be decided.
 */
export const isStale = (status: Pick<DeploymentStatus, 'stale' | 'computedAt' | 'integration'>): boolean =>
  status.computedAt !== null && (status.stale || status.integration.stale);
