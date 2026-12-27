import type { Finding } from '../../contracts/finding.js';
import type { DeploymentArtifact, DeploymentFact, DeploymentInput, DeploymentModel } from './contract.js';
import { activeFacts } from './derive.js';
import { finding, RULES } from './rules.js';

// The three check tiers of stage 4.8 on a derived model (ADR 0007): UML well-formedness (OCL of §19.5),
// consistency with the component model and reflexion with stage 4.7 (Murphy et al. 1995), deployment
// constraints. Most are invariants of derive.ts that a placement edit or a changed 4.7 can still break.
// Only NO_NODES blocks.

export function checkModel(input: DeploymentInput, facts: readonly DeploymentFact[], model: DeploymentModel): Finding[] {
  return [...wellFormed(input, model), ...consistency(input, model), ...constraints(input, facts, model)];
}

function wellFormed(input: DeploymentInput, model: DeploymentModel): Finding[] {
  const out: Finding[] = [];
  const nodes = new Map(model.nodes.map((n) => [n.id, n]));
  const artifacts = new Set(model.artifacts.map((a) => a.id));
  const components = new Set(input.components.map((c) => c.id));
  const quanta = new Set(input.quanta.map((q) => q.id));
  const connectors = new Set(input.connectors.map((c) => c.id));
  if (model.nodes.length === 0) out.push(finding(RULES.NO_NODES, 'blocking', '/nodes', 'The deployment model has no node; there is nothing to draw.'));

  for (const n of model.nodes) {
    if (n.parentId === null) continue;
    if (!nodes.has(n.parentId)) { out.push(finding(RULES.DANGLING_REF, 'warning', `/nodes/${n.id}/parentId`, `Node ${n.id} is nested in ${n.parentId}, which is not a node.`, n.id)); continue; }
    const seen = new Set([n.id]);
    for (let p = nodes.get(n.parentId); p; p = p.parentId ? nodes.get(p.parentId) : undefined) {
      if (seen.has(p.id)) { out.push(finding(RULES.NOT_WELL_FORMED, 'warning', `/nodes/${n.id}/parentId`, `Node ${n.id} is nested in itself through ${[...seen].join(' → ')}.`, n.id)); break; }
      seen.add(p.id);
    }
  }
  const deployed = new Set<string>();
  for (const d of model.deployments) {
    if (!artifacts.has(d.artifactId)) out.push(finding(RULES.DANGLING_REF, 'warning', `/deployments/${d.artifactId}`, `A deployment names artifact ${d.artifactId}, which does not exist.`, d.artifactId));
    if (!nodes.has(d.nodeId)) out.push(finding(RULES.DANGLING_REF, 'warning', `/deployments/${d.artifactId}/nodeId`, `Artifact ${d.artifactId} is deployed on ${d.nodeId}, which is not a node.`, d.artifactId));
    if (deployed.has(d.artifactId)) out.push(finding(RULES.NOT_WELL_FORMED, 'warning', `/deployments/${d.artifactId}`, `Artifact ${d.artifactId} is deployed more than once; a deployment has exactly one target.`, d.artifactId));
    deployed.add(d.artifactId);
  }
  for (const p of model.paths) {
    for (const end of [p.fromNodeId, p.toNodeId]) {
      if (!nodes.has(end)) out.push(finding(RULES.DANGLING_REF, 'warning', `/paths/${p.id}`, `Path ${p.id} ends at ${end}, which is not a node.`, p.id));
    }
    if (p.fromNodeId === p.toNodeId) out.push(finding(RULES.NOT_WELL_FORMED, 'warning', `/paths/${p.id}`, `Path ${p.id} links node ${p.fromNodeId} to itself.`, p.id));
    for (const c of p.connectorIds) if (!connectors.has(c)) out.push(finding(RULES.DANGLING_REF, 'warning', `/paths/${p.id}/connectorIds`, `Path ${p.id} carries connector ${c}, which stage 4.7 does not have.`, p.id));
  }
  for (const a of model.artifacts) {
    for (const c of a.manifests) if (!components.has(c)) out.push(finding(RULES.DANGLING_REF, 'warning', `/artifacts/${a.id}/manifests`, `Artifact ${a.id} manifests ${c}, which is not a component of the accepted revision.`, a.id));
  }
  for (const c of input.connectors) {
    for (const q of [c.fromQuantum, c.toQuantum]) if (!quanta.has(q)) out.push(finding(RULES.DANGLING_REF, 'warning', `/connectors/${c.id}`, `Connector ${c.id} joins ${q}, which is not a quantum of stage 4.7.`, c.id));
  }
  return out;
}

function consistency(input: DeploymentInput, model: DeploymentModel): Finding[] {
  const out: Finding[] = [];
  const deployed = new Map(model.deployments.map((d) => [d.artifactId, d.nodeId]));
  const holders = new Map<string, string[]>();
  for (const a of model.artifacts) for (const c of a.manifests) holders.set(c, [...(holders.get(c) ?? []), a.id]);
  for (const c of input.components) {
    const by = (holders.get(c.id) ?? []).filter((a) => deployed.has(a));
    if (by.length === 0) out.push(finding(RULES.COMPONENT_NOT_DEPLOYED, 'warning', `/components/${c.id}`, `Component ${c.id} (${c.name}) is manifested by no deployed artifact${c.kind === 'external_system' ? '' : '; it is in no quantum of stage 4.7'}.`, c.id));
    if ((holders.get(c.id) ?? []).length > 1) out.push(finding(RULES.COMPONENT_IN_SEVERAL_ARTIFACTS, 'warning', `/components/${c.id}`, `Component ${c.id} is manifested by ${holders.get(c.id)!.join(', ')}; a component belongs to one artifact.`, c.id));
  }
  for (const a of model.artifacts) {
    if (!deployed.has(a.id)) out.push(finding(RULES.UNPLACED_ARTIFACT, 'warning', `/artifacts/${a.id}`, `Artifact ${a.id} (${a.name}) is deployed on no node.`, a.id));
  }
  const unit = new Map(model.artifacts.filter((a) => a.kind === 'deployable_unit').map((a) => [a.quantumId!, a.id]));
  for (const c of input.connectors) {
    const [from, to] = [deployed.get(unit.get(c.fromQuantum) ?? ''), deployed.get(unit.get(c.toQuantum) ?? '')];
    if (!from || !to || from === to || c.kind === 'shared_data') continue;
    if (!model.paths.some((p) => p.connectorIds.includes(c.id))) {
      out.push(finding(RULES.CONNECTOR_WITHOUT_PATH, 'warning', `/connectors/${c.id}`, `Connector ${c.id} (${c.fromQuantum} → ${c.toQuantum}) joins nodes ${from} and ${to}, but no communication path carries it.`, c.id));
    }
  }
  // 4.7 joins quanta only, so a path that serves an external system or a client never has a connector: nothing to report.
  for (const p of model.paths.filter((x) => x.connectorIds.length === 0 && (x.storeIds.length > 0 || x.relationshipIds.length + x.factIds.length === 0))) {
    out.push(finding(RULES.PATH_WITHOUT_CONNECTOR, 'info', `/paths/${p.id}`, `Path ${p.id} (${p.fromNodeId} – ${p.toNodeId}) carries no stage 4.7 connector, only ${p.storeIds.map((s) => `store ${s}`).join(', ') || 'nothing'}; 4.7 did not check it.`, p.id));
  }
  return out;
}

/** Whether a fact is reflected by the environment, a node or an artifact. `none`/`unknown` kinds need nothing. */
function reflected(f: DeploymentFact, model: DeploymentModel, isolated: (a: DeploymentArtifact) => boolean): boolean {
  const onNode = model.nodes.some((n) => n.factIds.includes(f.id));
  const onArtifact = model.artifacts.some((a) => a.factIds.includes(f.id));
  switch (f.kind) {
    case 'location': case 'data_residency': return model.environment.factIds.includes(f.id);
    case 'isolation': {
      const nodes = new Set(model.nodes.filter((n) => n.factIds.includes(f.id)).map((n) => n.id));
      const targets = model.artifacts.filter(isolated);
      return nodes.size > 0 && targets.length > 0 && targets.every((a) => nodes.has(model.deployments.find((d) => d.artifactId === a.id)?.nodeId ?? ''));
    }
    case 'runtime': case 'operating_system': case 'client': return onNode;
    case 'database_product': case 'scaling': case 'availability': case 'load': return onArtifact;
    default: return true;
  }
}

function constraints(input: DeploymentInput, facts: readonly DeploymentFact[], model: DeploymentModel): Finding[] {
  const out: Finding[] = [];
  const active = activeFacts(facts);
  const requirements = [...input.input.functional_requirements, ...input.input.non_functional_requirements, ...input.input.constraints];
  const priority = new Map(requirements.map((r) => [r.id, r.priority]));
  const assumedOn = new Set(input.laterQuestions.filter((q) => q.answer === null && q.assumedAnswer !== null).flatMap((q) => q.requirementIds));
  const reviewed = (f: DeploymentFact) => f.review === 'accepted' || f.review === 'edited';
  const provisional = (f: DeploymentFact) => !reviewed(f) && (f.basis === 'unknown' || f.kind === 'unknown' || (f.basis !== 'explicit' && assumedOn.has(f.requirementId ?? '')));
  const storesOf = (f: DeploymentFact) => f.appliesTo === 'system' ? input.stores.map((s) => s.id)
    : input.quanta.some((q) => q.id === f.appliesTo) ? input.stores.filter((s) => s.componentIds.some((c) => input.quanta.find((q) => q.id === f.appliesTo)!.componentIds.includes(c))).map((s) => s.id)
    : [f.appliesTo];

  for (const f of facts) {
    if (f.requirementId === null && f.review !== 'rejected') out.push(finding(RULES.FACT_WITHOUT_SOURCE, 'warning', `/facts/${f.id}`, `Fact ${f.id} (${f.kind}) has no source requirement: "${f.statement}".`, f.id));
  }
  for (const f of active) {
    const isolated = (a: DeploymentArtifact) => a.kind !== 'external' && a.kind !== 'client_app'
      && (f.appliesTo === 'system' || a.quantumId === f.appliesTo || a.dataIds.includes(f.appliesTo));
    if (priority.get(f.requirementId ?? '') === 'must' && !reflected(f, model, isolated)) {
      out.push(finding(RULES.CONSTRAINT_UNRESOLVED, 'warning', `/facts/${f.id}`, `Fact ${f.id} of must requirement ${f.requirementId} (${f.kind}: "${f.statement}") is reflected by no environment, node or artifact.`, f.id));
    }
    if (provisional(f)) {
      const why = f.kind === 'unknown' ? 'its kind is unknown' : f.basis === 'unknown' ? 'its basis is unknown' : `requirement ${f.requirementId} has a question answered only by assumption`;
      out.push(finding(RULES.PROVISIONAL, 'warning', `/facts/${f.id}`, `Fact ${f.id} is provisional: ${why}; accept or edit it once the Solution Architect confirms it.`, f.id));
    }
  }
  const byId = new Map(active.map((f) => [f.id, f]));
  const rests = (ids: readonly string[]) => ids.length > 0 && ids.every((id) => { const f = byId.get(id); return f !== undefined && provisional(f); });
  if (rests(model.environment.factIds)) out.push(finding(RULES.PROVISIONAL, 'warning', '/environment', `The ${model.environment.kind} environment rests only on provisional facts (${model.environment.factIds.join(', ')}).`, 'ENV1'));
  for (const n of model.nodes) {
    if (n.origin !== 'reviewer' && n.basis !== 'explicit' && rests(n.factIds)) out.push(finding(RULES.PROVISIONAL, 'warning', `/nodes/${n.id}`, `Node ${n.id} (${n.name}) rests only on provisional facts (${n.factIds.join(', ')}).`, n.id));
  }

  const assumed = model.deployments.filter((d) => d.basis === 'unknown' && model.nodes.find((n) => n.id === d.nodeId)?.origin === 'default');
  if (assumed.length) {
    const node = assumed[0]!.nodeId;
    out.push(finding(RULES.PLACEMENT_ASSUMED, 'warning', `/nodes/${node}`, `${assumed.map((d) => d.artifactId).join(', ')} share node ${node} only because no fact separates them; confirm or edit the placement.`, node));
  }

  const residency = active.filter((f) => f.kind === 'data_residency');
  if (residency.length) {
    const nodeOf = new Map(model.deployments.map((d) => [d.artifactId, d.nodeId]));
    const quantumOf = new Map(input.quanta.flatMap((q) => q.componentIds.map((c) => [c, q.id] as const)));
    const kinds = new Map(model.nodes.map((n) => [n.id, n.kind]));
    for (const f of residency) {
      const covered = new Set(storesOf(f));
      const users = new Set(input.stores.filter((s) => covered.has(s.id)).flatMap((s) => s.componentIds.map((c) => quantumOf.get(c))).filter(Boolean));
      const holding = new Set(model.artifacts.filter((a) => a.dataIds.some((d) => covered.has(d)) || (a.quantumId !== null && a.kind === 'deployable_unit' && users.has(a.quantumId))).map((a) => nodeOf.get(a.id)));
      for (const p of model.paths.filter((x) => x.crossesBoundary)) {
        const inside = kinds.get(p.fromNodeId) === 'external_node' ? p.toNodeId : p.fromNodeId;
        if (holding.has(inside) || p.storeIds.some((s) => covered.has(s))) {
          out.push(finding(RULES.DATA_LEAVES_ENVIRONMENT, 'warning', `/paths/${p.id}`, `Path ${p.id} leaves the environment from node ${inside}, which holds or uses data under residency fact ${f.id} ("${f.statement}").`, p.id));
        }
      }
    }
  }
  return out;
}
