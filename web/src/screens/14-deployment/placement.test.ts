import { describe, expect, it } from 'vitest';
import type { Deployment, DeploymentArtifact, DeploymentNode } from '../../api/types';
import { drawnAs, firstToPlace, placementAction } from './placement';

const artifact = (id: string): DeploymentArtifact => ({ id, name: id, kind: 'deployable_unit', manifests: [], dataIds: [], quantumId: null, factIds: [] });
const on = (artifactId: string, nodeId: string, basis: Deployment['basis']): Deployment => ({ artifactId, nodeId, basis, reason: '', factIds: [] });
const model = (...deployments: Deployment[]) => ({ artifacts: deployments.map((d) => artifact(d.artifactId)), deployments });

describe('the placement editor', () => {
  it('offers to keep an artifact where it is while its placement is assumed or inferred', () => {
    const m = model(on('A1', 'N1', 'unknown'), on('A2', 'N2', 'inferred'), on('A3', 'N1', 'explicit'));
    expect(placementAction(m, 'A1', 'N1')).toBe('keep');
    expect(placementAction(m, 'A2', 'N2')).toBe('keep');
    expect(placementAction(m, 'A1', 'N2')).toBe('move');
  });

  it('has nothing to offer for the node of a stated or confirmed placement', () => {
    expect(placementAction(model(on('A3', 'N1', 'explicit')), 'A3', 'N1')).toBeNull();
  });

  it('starts with the first artifact whose placement is assumed, so one press after another confirms them all', () => {
    expect(firstToPlace(model(on('A1', 'N1', 'explicit'), on('A2', 'N1', 'unknown')))).toBe('A2');
    expect(firstToPlace(model(on('A1', 'N1', 'explicit')))).toBe('A1');
    expect(firstToPlace(model())).toBe('');
  });
});

describe('drawnAs', () => {
  const node = (id: string, kind: DeploymentNode['kind']) => ({ id, kind }) as DeploymentNode;
  const drawn = { ...model(on('A1', 'N1', 'explicit'), on('A2', 'N2', 'explicit'), on('A3', 'N1', 'explicit')), nodes: [node('N1', 'virtual_machine'), node('N2', 'external_node')] };
  drawn.artifacts = drawn.artifacts.map((a) => (a.id === 'A1' ? a : { ...a, kind: 'external' }));

  it('gives the node of an external system, which is drawn without a box for its artifact', () => {
    expect(drawnAs(drawn, 'A2')).toBe('N2');
    // One a reviewer moved onto another node has its own box there.
    expect(drawnAs(drawn, 'A3')).toBe('A3');
    expect([drawnAs(drawn, 'A1'), drawnAs(drawn, 'N1')]).toEqual(['A1', 'N1']);
  });

  it('gives the device of a client that has it for itself', () => {
    const clients = { ...model(on('A1', 'N1', 'explicit'), on('A2', 'N2', 'explicit'), on('A3', 'N2', 'explicit')), nodes: [node('N1', 'client_device'), node('N2', 'client_device')] };
    clients.artifacts = clients.artifacts.map((a) => ({ ...a, kind: 'client_app' }));
    expect(drawnAs(clients, 'A1')).toBe('N1');
    // Two programs on one device: each has its own box there.
    expect([drawnAs(clients, 'A2'), drawnAs(clients, 'A3')]).toEqual(['A2', 'A3']);
  });
});
