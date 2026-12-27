import type { DeploymentModel } from '../../api/types';

// What the placement editor offers. The server takes the node an artifact is already on too: that confirms the placement
// (steps/14-deployment/derive.ts), which is how an assumed one is answered when it is right.

type Placed = Pick<DeploymentModel, 'artifacts' | 'deployments'>;

export const nodeOf = (model: Placed, artifactId: string) => model.deployments.find((d) => d.artifactId === artifactId)?.nodeId;

/**
 * The box of the drawing that shows a record (standsForItsNode in steps/14-deployment/generate.ts): an external system is one box, that
 * of its node, not a second one for its artifact, and so is a client that has its device for itself.
 */
export function drawnAs(model: Placed & Pick<DeploymentModel, 'nodes'>, id: string): string {
  const kind = model.artifacts.find((a) => a.id === id)?.kind;
  const node = model.nodes.find((n) => n.id === nodeOf(model, id));
  const alone = model.deployments.filter((d) => d.nodeId === node?.id).length === 1;
  return (kind === 'external' && node?.kind === 'external_node') || (kind === 'client_app' && node?.kind === 'client_device' && alone) ? node.id : id;
}

/** The artifact to start with: the first whose placement is only assumed, else the first. */
export const firstToPlace = (model: Placed): string =>
  model.deployments.find((d) => d.basis === 'unknown')?.artifactId ?? model.artifacts[0]?.id ?? '';

/** Move it to `target`, keep it there, or null: it is there already and nothing about that is assumed. */
export function placementAction(model: Placed, artifactId: string, target: string): 'move' | 'keep' | null {
  if (nodeOf(model, artifactId) !== target) return 'move';
  return model.deployments.find((d) => d.artifactId === artifactId)!.basis === 'explicit' ? null : 'keep';
}
