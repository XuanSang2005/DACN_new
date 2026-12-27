import type { Finding } from '../../contracts/finding.js';
import type {
  Basis, CommunicationPath, DeploymentArtifact, DeploymentFact, DeploymentInput, DeploymentModel, DeploymentNode, Deployment, Environment,
  EnvironmentKind, NodeKind, PlacementEdit, PlacementName, PlacementRequest,
} from './contract.js';
import { finding, RULES } from './rules.js';

// Facts + the 4.7 quanta and connectors → the deployment model, by code (ADR 0007 point 2). Placement is
// conservative (Malek et al., TSE 2012, loc/colloc): every artifact on ONE node of kind `unknown` unless an
// `isolation` fact or a quantum whose L2 style has `distribution: multiple_nodes` asks to separate. The
// reviewer's placement edits are applied last. Nothing is chosen by an LLM.

/** Text that says "local / on premises" (English and Vietnamese). */
const LOCAL = /\b(local(ly)?|on[- ]?prem(ise|ises)?|in[- ]house)\b|cục bộ|tại chỗ|nội bộ/i;
/** Text that names the production environment; any other stated place makes it one only by reading. */
const PRODUCTION = /\bproduction\b|môi trường (vận hành|sản xuất)/i;
/** Text about a backup of the stored data. */
const BACKUP = /\bback(ed|ing|s)?[- ]?ups?\b|sao lưu/i;
/** Protocol names as texts write them. Case counts: "the rest" is not REST. */
const PROTOCOL = /\b(HTTPS?|SFTP|FTPS?|AMQP|MQTT|gRPC|REST|SOAP|JDBC|SMTP|TCP|UDP|WebSocket)\b/g;
const protocolsIn = (text: string): string[] => text.match(PROTOCOL) ?? [];

/** The node kind an isolation statement names; `unknown` when it names none. */
export function kindFromText(text: string): NodeKind {
  if (/virtual machine|\bVMs?\b|máy ảo/i.test(text)) return 'virtual_machine';
  if (/container|docker/i.test(text)) return 'container';
  if (/physical|bare[- ]metal|máy chủ vật lý|máy vật lý/i.test(text)) return 'physical_host';
  return 'unknown';
}

const EACH = [
  // "every campaign instance shall be operable in its own virtual machine"
  /\b(?:every|each)\s+([^,.;:]{2,60}?)\s+(?:shall|must|should|has|have|needs?|is|are|will|can|may|runs?|gets?|operates?)\b[^.;]*?\b(?:(?:its|their) own|separate|dedicated)\b/i,
  // "one container per tenant"
  /\b(?:one|a|separate|dedicated)\s+[\w -]{2,40}?\s+(?:per|for (?:every|each))\s+([^,.;:]{2,60}?)\s*(?:[,.;]|$)/i,
  // "mỗi chi nhánh chạy trên một máy chủ riêng"
  /(?<!\p{L})mỗi\s+([^,.;:]{2,60}?)\s+(?:phải|cần|nên|sẽ|được|có|chạy|đặt|dùng)(?!\p{L})[^.;]*?(?<!\p{L})(?:riêng|độc lập|tách biệt)(?!\p{L})/iu,
];
/** What has a node of its own each, when the text says that every one of them does; null when it speaks of one thing. */
export function repeatedIn(text: string): string | null {
  for (const pattern of EACH) {
    const what = pattern.exec(text)?.[1];
    if (what) return what.trim();
  }
  return null;
}

/** The strongest basis of the records something rests on (`explicit` wins); `unknown` with none. */
export function basisOf(records: readonly { basis: Basis }[]): Basis {
  if (records.some((r) => r.basis === 'explicit')) return 'explicit';
  if (records.some((r) => r.basis === 'inferred')) return 'inferred';
  return 'unknown';
}

/** Facts the derivation uses: not rejected and not `none`. */
export const activeFacts = (facts: readonly DeploymentFact[]) => facts.filter((f) => f.review !== 'rejected' && f.kind !== 'none');

const isBackup = (f: DeploymentFact) => f.kind === 'availability' && BACKUP.test(f.statement);
/** A statement as it was recorded, inside a sentence of code. */
const quoted = (f: DeploymentFact) => `“${f.statement.replace(/[.\s]+$/, '')}”`;

const KIND_NAME: Record<NodeKind, string> = {
  virtual_machine: 'Virtual machine', container: 'Container', physical_host: 'Physical host', unknown: 'Isolated node',
  client_device: 'Client device', external_node: 'External node', managed_database_service: 'Managed database',
};
const ENV_NAME: Record<EnvironmentKind, string> = { local: 'Local environment', production: 'Production environment', unspecified: 'Unspecified environment' };

function environmentOf(facts: readonly DeploymentFact[], requirementText: (id: string | null) => string): Environment {
  const saying = (among: readonly DeploymentFact[], what: RegExp) => among.filter((f) => what.test(f.statement) || what.test(requirementText(f.requirementId)));
  const placeFacts = facts.filter((f) => f.kind === 'location' || f.kind === 'data_residency');
  const local = saying(placeFacts, LOCAL);
  const kind: EnvironmentKind = local.length ? 'local' : facts.some((f) => f.kind === 'location') ? 'production' : 'unspecified';
  const used = kind === 'unspecified' ? [] : placeFacts;
  // A place stated without naming the environment (an operator, a cloud host) makes it production only by reading.
  const basis = kind === 'local' ? basisOf(local) : basisOf(saying(used, PRODUCTION)) === 'explicit' ? 'explicit' : basisOf(used) === 'unknown' ? 'unknown' : 'inferred';
  return { id: 'ENV1', name: ENV_NAME[kind], kind, factIds: used.map((f) => f.id), basis };
}

/** How many data items a store names itself. */
export const NAMED_STORES = 3;

/**
 * Artifacts: one per quantum, one per group of stores used by the same quanta (a store with an isolation fact of its own
 * is a group of its own, so isolating it moves nothing else), one per client fact, one per external system.
 */
function artifactsOf(input: DeploymentInput, facts: readonly DeploymentFact[]): DeploymentArtifact[] {
  const quantumOf = new Map(input.quanta.flatMap((q) => q.componentIds.map((c) => [c, q.id] as const)));
  const factsOn = (target: (f: DeploymentFact) => boolean, kinds: readonly string[]) => facts.filter((f) => kinds.includes(f.kind) && target(f)).map((f) => f.id);
  const sizing = ['scaling', 'availability', 'load'];
  const artifacts: DeploymentArtifact[] = [];
  const add = (a: Omit<DeploymentArtifact, 'id'>) => artifacts.push({ id: `A${artifacts.length + 1}`, ...a });

  for (const q of input.quanta) {
    add({ name: q.name, kind: 'deployable_unit', manifests: [...q.componentIds], dataIds: [], quantumId: q.id,
      factIds: factsOn((f) => f.appliesTo === 'system' || f.appliesTo === q.id, sizing) });
  }
  const isolated = new Set(facts.filter((f) => f.kind === 'isolation').map((f) => f.appliesTo));
  const groups = new Map<string, { quanta: string[]; stores: DeploymentInput['stores'] }>();
  for (const s of input.stores) {
    const quanta = [...new Set(s.componentIds.map((c) => quantumOf.get(c)).filter((q): q is string => q !== undefined))].sort();
    const key = isolated.has(s.id) ? `store ${s.id}` : quanta.join('+');
    const group = groups.get(key) ?? { quanta, stores: [] };
    group.stores.push(s);
    groups.set(key, group);
  }
  for (const { quanta, stores } of groups.values()) {
    const ids = new Set(stores.map((s) => s.id));
    const quantumId = quanta.length === 1 ? quanta[0]! : null;
    // A database product and a backup reach the stores of the system or of their quantum; other sizing facts only through a store's own id.
    const reaches = (f: DeploymentFact) => f.appliesTo === 'system' || ids.has(f.appliesTo) || (quantumId !== null && f.appliesTo === quantumId);
    const names = stores.map((s) => s.name);
    // More names than fit the store are listed in the legend of the drawing and on the screen, not cut off here.
    const whose = quanta.length === 0 ? '' : ` of ${quanta.length === 1 ? quanta[0] : `${quanta.slice(0, -1).join(', ')} and ${quanta.at(-1)}`}`;
    add({ name: names.length <= NAMED_STORES ? names.join(', ') : `Data${whose} (${names.length} items)`, kind: 'data_store', manifests: [], dataIds: [...ids], quantumId,
      factIds: [...factsOn(reaches, ['database_product']), ...factsOn((f) => ids.has(f.appliesTo) || (reaches(f) && isBackup(f)), sizing)] });
  }
  // A backup is of the data, so it leaves the applications once a store carries it.
  const backedUp = new Set(artifacts.filter((a) => a.kind === 'data_store').flatMap((a) => a.factIds));
  const backups = new Set(facts.filter(isBackup).map((f) => f.id));
  for (const a of artifacts) if (a.kind === 'deployable_unit') a.factIds = a.factIds.filter((id) => !(backups.has(id) && backedUp.has(id)));
  for (const f of facts.filter((x) => x.kind === 'client')) {
    add({ name: `Client · ${f.requirementId ?? f.id}`, kind: 'client_app', manifests: [], dataIds: [], quantumId: input.quanta.some((q) => q.id === f.appliesTo) ? f.appliesTo : null, factIds: [f.id] });
  }
  for (const c of input.components.filter((x) => x.kind === 'external_system')) {
    add({ name: c.name, kind: 'external', manifests: [c.id], dataIds: [], quantumId: null, factIds: [] });
  }
  return artifacts;
}

/** What an artifact is, whatever its number: its quantum, its stores, its client fact or its external component. */
function artifactKey(a: DeploymentArtifact): string {
  switch (a.kind) {
    case 'deployable_unit': return `quantum ${a.quantumId}`;
    case 'data_store': return `stores ${a.dataIds.join(', ')}`;
    case 'client_app': return `client fact ${a.factIds[0]}`;
    case 'external': return `external system ${a.manifests[0]}`;
  }
}

interface Slot { key: string; name: string; kind: NodeKind; origin: DeploymentNode['origin']; facts: DeploymentFact[]; reason: string; basis: Basis; repeatedFor?: string }

export interface Derived {
  model: DeploymentModel;
  findings: Finding[];
  /** What each node is, whatever its number: the key of its slot, or the edit that added it → its id. */
  nodeOf: ReadonlyMap<string, string>;
}

/** What the ids of a request stand for in the model it is made on; stored with the edit. */
export function aboutOf({ model, nodeOf }: Derived, request: PlacementRequest): NonNullable<PlacementEdit['about']> {
  const artifact = 'artifactId' in request ? model.artifacts.find((a) => a.id === request.artifactId) : undefined;
  const node = model.nodes.find((n) => n.id === nodeIdOf(request));
  const key = [...nodeOf].find(([, id]) => id === node?.id)?.[0];
  return { ...(artifact ? { artifact: { key: artifactKey(artifact), name: artifact.name } } : {}), ...(node && key ? { node: { key, name: node.name } } : {}) };
}

export function derive(input: DeploymentInput, allFacts: readonly DeploymentFact[], edits: readonly PlacementEdit[] = []): Derived {
  const findings: Finding[] = [];
  const facts = activeFacts(allFacts);
  const requirements = [...input.input.functional_requirements, ...input.input.non_functional_requirements, ...input.input.constraints];
  const requirementText = (id: string | null) => requirements.find((r) => r.id === id)?.text ?? '';
  const environment = environmentOf(facts, requirementText);
  const artifacts = artifactsOf(input, facts);

  // Placement keys: 'default', 'isolation of <appliesTo>', 'style of <quantum>', 'client fact <fact>' and
  // 'external system <component>'. Edits are stored with them and findings show them, so none may hold a position (A3, N2).
  const slots = new Map<string, Slot>();
  const placement = new Map<string, string>();
  const isolation = facts.filter((f) => f.kind === 'isolation');
  const isolatedBy = new Map<string, DeploymentFact[]>();
  for (const f of isolation) isolatedBy.set(f.appliesTo, [...(isolatedBy.get(f.appliesTo) ?? []), f]);
  const quantum = new Map(input.quanta.map((q) => [q.id, q]));

  const isoSlot = (target: string): string => {
    const own = isolatedBy.get(target)!;
    const key = `isolation of ${target}`;
    if (!slots.has(key)) {
      // The statement first: a reviewer may have edited it to another kind than the requirement names.
      const kind = own.map((f) => kindFromText(f.statement)).find((k) => k !== 'unknown') ?? kindFromText(own.map((f) => requirementText(f.requirementId)).join(' '));
      // A quantum by its id: the artifact on the node names its components.
      const what = input.stores.find((s) => s.id === target)?.name ?? target;
      const sources = [...new Set(own.map((f) => f.requirementId ?? f.id))].join(', ');
      // Read from the statement alone: a requirement may say more than this fact does, and a reviewer's edit of the fact has the last word.
      const repeatedFor = own.map((f) => repeatedIn(f.statement)).find((x) => x !== null);
      // The statement is quoted, not retold.
      slots.set(key, { key, name: `${KIND_NAME[kind]} · ${target === 'system' ? sources : what}`, kind, origin: 'isolation', facts: own, basis: basisOf(own),
        reason: `Isolation ${own.map((f) => `${f.id} (${f.requirementId ?? 'no source'}): ${quoted(f)}`).join('; ')}.${kind === 'unknown' ? ' It names no node kind.' : ''}${repeatedFor ? ` So there is one such node for each ${repeatedFor}.` : ''}`,
        ...(repeatedFor ? { repeatedFor } : {}) });
    }
    return key;
  };

  for (const a of artifacts) {
    if (a.kind === 'external') {
      const basis = input.components.find((c) => c.id === a.manifests[0])?.basis ?? 'unknown';
      const key = `external system ${a.manifests[0]}`;
      slots.set(key, { key, name: a.name, kind: 'external_node', origin: 'external', facts: [], basis,
        reason: `An external system of the component model runs outside the environment.${basis === 'unknown' ? ' Every record about it still needs confirmation.' : ''}` });
      placement.set(a.id, key);
      continue;
    }
    if (a.kind === 'client_app') {
      const f = facts.find((x) => x.id === a.factIds[0])!;
      const key = `client fact ${f.id}`;
      slots.set(key, { key, name: `Client device · ${f.requirementId ?? f.id}`, kind: 'client_device', origin: 'client', facts: [f], basis: f.basis, reason: `Client fact ${f.id}: ${f.statement}` });
      placement.set(a.id, key);
      continue;
    }
    const ownStore = a.kind === 'data_store' ? a.dataIds.find((d) => isolatedBy.has(d)) : undefined;
    const q = a.quantumId ? quantum.get(a.quantumId) : undefined;
    let key = 'default';
    if (ownStore) key = isoSlot(ownStore);
    else if (q && isolatedBy.has(q.id)) key = isoSlot(q.id);
    else if (isolatedBy.has('system')) key = isoSlot('system');
    else if (q?.distribution === 'multiple_nodes') {
      key = `style of ${q.id}`;
      if (!slots.has(key)) slots.set(key, { key, name: `Node · ${q.id}`, kind: 'unknown', origin: 'style', facts: [], basis: 'inferred',
        reason: `The L2 style of ${q.id} (${q.style}) runs on multiple nodes, so it gets nodes of its own; the kind is not stated.` });
    }
    if (key === 'default' && !slots.has(key)) {
      slots.set(key, { key, name: 'Host', kind: 'unknown', origin: 'default', facts: [], basis: 'unknown',
        reason: 'No fact separates these artifacts, so they share one node of unstated kind (conservative co-location).' });
    }
    placement.set(a.id, key);
  }

  // Nodes in a stable order: default, isolation, style, client, external.
  const order: DeploymentNode['origin'][] = ['default', 'isolation', 'style', 'client', 'external'];
  const nodes: DeploymentNode[] = [];
  const nodeOfSlot = new Map<string, string>();
  for (const origin of order) {
    for (const s of slots.values()) {
      if (s.origin !== origin) continue;
      const id = `N${nodes.length + 1}`;
      nodeOfSlot.set(s.key, id);
      nodes.push({ id, name: s.name, kind: s.kind, parentId: null, factIds: s.facts.map((f) => f.id), basis: s.basis, origin: s.origin, reason: s.reason, ...(s.repeatedFor ? { repeatedFor: s.repeatedFor } : {}) });
    }
  }
  const deployments: Deployment[] = artifacts.map((a) => {
    const slot = slots.get(placement.get(a.id)!)!;
    return { artifactId: a.id, nodeId: nodeOfSlot.get(slot.key)!, basis: slot.basis, reason: slot.reason, factIds: slot.facts.map((f) => f.id) };
  });

  applyEdits(edits, artifacts, nodes, nodeOfSlot, deployments, findings);
  const kept = nodes.filter((n) => n.origin === 'reviewer' || n.origin === 'isolation' || n.origin === 'client' || deployments.some((d) => d.nodeId === n.id) || nodes.some((m) => m.parentId === n.id));

  // Runtime and operating system facts on the nodes hosting the deployable units they apply to.
  for (const f of facts.filter((x) => x.kind === 'runtime' || x.kind === 'operating_system')) {
    for (const d of deployments) {
      const a = artifacts.find((x) => x.id === d.artifactId)!;
      if (a.kind !== 'deployable_unit' || (f.appliesTo !== 'system' && f.appliesTo !== a.quantumId)) continue;
      const node = kept.find((n) => n.id === d.nodeId);
      if (node && !node.factIds.includes(f.id)) node.factIds.push(f.id);
    }
  }
  const model: DeploymentModel = { environment, nodes: kept, artifacts, deployments, paths: pathsOf(input, facts, artifacts, kept, deployments) };
  return { model, findings, nodeOf: nodeOfSlot };
}

/** A reviewer's comment as the end of a sentence. */
const note = (comment?: string) => (comment ? `: ${comment.trim().replace(/[.\s]+$/, '')}` : '');

/** The node a request names: the one to place on or to change, or the one a new node is nested in. */
const nodeIdOf = (e: PlacementRequest): string | null => ('nodeId' in e ? e.nodeId : e.newNode.parentId ?? null);
/** The id a record has now: found by what the edit is about. Only an edit stored without that goes by the id it names. */
const idNow = (e: PlacementEdit, id: string, about: PlacementName | undefined, byKey: ReadonlyMap<string, string>) => (e.about ? byKey.get(about?.key ?? '') : id);
const called = (id: string, about: PlacementName | undefined) => (about ? `${about.name} (${about.key})` : id);

/** The reviewer's edits in order. One about a record that is gone is ignored with a finding that says which, never given to another. */
function applyEdits(edits: readonly PlacementEdit[], artifacts: readonly DeploymentArtifact[], nodes: DeploymentNode[], nodeOf: Map<string, string>, deployments: Deployment[], findings: Finding[]) {
  const artifactOf = new Map(artifacts.map((a) => [artifactKey(a), a.id]));
  for (const e of edits) {
    const ignored = (what: string) => findings.push(finding(RULES.DANGLING_REF, 'warning', `/placements/${e.id}`, `Placement edit ${e.id} ${what}, which is no longer in the model; ignored.`, e.id));
    const nodeId = nodeIdOf(e);
    const node = nodeId === null ? undefined : nodes.find((n) => n.id === idNow(e, nodeId, e.about?.node, nodeOf));
    const theNode = called(nodeId ?? '', e.about?.node);
    if (!('artifactId' in e)) {
      if (!node) { ignored(`sets the kind of node ${theNode}`); continue; }
      node.kind = e.kind;
      node.basis = 'explicit';
      node.reason = `${node.reason} Kind set to ${e.kind} by the reviewer (${e.id})${note(e.comment)}.`;
      continue;
    }
    const theArtifact = called(e.artifactId, e.about?.artifact);
    const deployment = deployments.find((d) => d.artifactId === idNow(e, e.artifactId, e.about?.artifact, artifactOf));
    if (!deployment) { ignored(`places artifact ${theArtifact}`); continue; }
    if (nodeId !== null && !node) { ignored('newNode' in e ? `nests a new node in ${theNode}` : `places ${theArtifact} on node ${theNode}`); continue; }
    let target: string;
    if ('newNode' in e) {
      target = `N${Math.max(0, ...nodes.map((n) => Number(n.id.slice(1)) || 0)) + 1}`;
      nodes.push({ id: target, name: e.newNode.name, kind: e.newNode.kind, parentId: node?.id ?? null, factIds: [], basis: 'explicit', origin: 'reviewer', reason: `Added by the reviewer (${e.id})${note(e.comment)}.` });
      nodeOf.set(`edit ${e.id}`, target);
    } else target = node!.id;
    if (target === deployment.nodeId) { // confirmed where it is: what put it there still holds
      deployment.basis = 'explicit';
      deployment.reason = `${deployment.reason} Confirmed by the reviewer (${e.id})${note(e.comment)}.`;
      continue;
    }
    deployment.nodeId = target;
    deployment.basis = 'explicit';
    deployment.factIds = [];
    deployment.reason = `Placed by the reviewer (${e.id})${note(e.comment)}.`;
  }
}

/** Communication paths: 4.7 connectors projected through placement (same node: no path), store access, external systems, clients. */
function pathsOf(input: DeploymentInput, facts: readonly DeploymentFact[], artifacts: DeploymentArtifact[], nodes: DeploymentNode[], deployments: Deployment[]): CommunicationPath[] {
  const nodeOf = new Map(deployments.map((d) => [d.artifactId, d.nodeId]));
  const unitOf = new Map(artifacts.filter((a) => a.kind === 'deployable_unit').map((a) => [a.quantumId!, a.id]));
  const nodeOfQuantum = (q: string) => nodeOf.get(unitOf.get(q) ?? '');
  const storeArtifact = new Map(artifacts.filter((a) => a.kind === 'data_store').flatMap((a) => a.dataIds.map((d) => [d, a] as const)));
  const quantumOf = new Map(input.quanta.flatMap((q) => q.componentIds.map((c) => [c, q.id] as const)));
  const external = new Map(artifacts.filter((a) => a.kind === 'external').map((a) => [a.manifests[0]!, a.id]));
  const kindOf = new Map(nodes.map((n) => [n.id, n.kind]));
  const paths: CommunicationPath[] = [];

  const link = (from: string | undefined, to: string | undefined, part: Partial<Pick<CommunicationPath, 'connectorIds' | 'relationshipIds' | 'storeIds' | 'factIds'>>) => {
    if (!from || !to || from === to) return;
    let p = paths.find((x) => (x.fromNodeId === from && x.toNodeId === to) || (x.fromNodeId === to && x.toNodeId === from));
    if (!p) {
      p = { id: `P${paths.length + 1}`, fromNodeId: from, toNodeId: to, connectorIds: [], relationshipIds: [], storeIds: [], factIds: [], protocol: 'unknown', protocolSources: [],
        crossesBoundary: (kindOf.get(from) === 'external_node') !== (kindOf.get(to) === 'external_node') };
      paths.push(p);
    }
    for (const field of ['connectorIds', 'relationshipIds', 'storeIds', 'factIds'] as const) {
      for (const id of part[field] ?? []) if (!p[field].includes(id)) p[field].push(id);
    }
  };

  for (const c of input.connectors) {
    if (c.kind === 'shared_data' && c.storeIds.length) {
      for (const s of c.storeIds) {
        const store = storeArtifact.get(s);
        link(nodeOfQuantum(c.fromQuantum), store && nodeOf.get(store.id), { connectorIds: [c.id], storeIds: [s] });
        link(nodeOfQuantum(c.toQuantum), store && nodeOf.get(store.id), { connectorIds: [c.id], storeIds: [s] });
      }
    } else {
      link(nodeOfQuantum(c.fromQuantum), nodeOfQuantum(c.toQuantum), { connectorIds: [c.id] });
    }
  }
  for (const s of input.stores) {
    const store = storeArtifact.get(s.id);
    for (const q of new Set(s.componentIds.map((c) => quantumOf.get(c)).filter((x): x is string => !!x))) {
      link(nodeOfQuantum(q), store && nodeOf.get(store.id), { storeIds: [s.id] });
    }
  }
  for (const r of input.relationships) {
    const [ext, internal] = external.has(r.from) ? [r.from, r.to] : external.has(r.to) ? [r.to, r.from] : [];
    if (!ext || !internal || external.has(internal)) continue;
    const q = quantumOf.get(internal);
    const [a, b] = [nodeOf.get(external.get(ext)!), q ? nodeOfQuantum(q) : undefined];
    if (r.from === ext) link(a, b, { relationshipIds: [r.id] }); else link(b, a, { relationshipIds: [r.id] });
  }
  for (const a of artifacts.filter((x) => x.kind === 'client_app')) {
    const targets = a.quantumId ? [nodeOfQuantum(a.quantumId)] : [...new Set(artifacts.filter((x) => x.kind === 'deployable_unit').map((x) => nodeOf.get(x.id)))];
    for (const t of targets) link(nodeOf.get(a.id), t, { factIds: a.factIds });
  }

  // A protocol only where something names it: a fact on a quantum at one end or, for a path to an external system, a
  // requirement cited by the components of the quantum that uses it (no fact kind is about protocols).
  const requirements = [...input.input.functional_requirements, ...input.input.non_functional_requirements, ...input.input.constraints];
  for (const p of paths) {
    const ends = new Set(artifacts.filter((a) => a.quantumId && [p.fromNodeId, p.toNodeId].includes(nodeOf.get(a.id) ?? '')).map((a) => a.quantumId!));
    const inner = new Set(input.relationships.filter((r) => p.relationshipIds.includes(r.id)).flatMap((r) => [quantumOf.get(r.from), quantumOf.get(r.to)]).filter((q) => q !== undefined));
    const cited = new Set(input.components.filter((c) => inner.has(quantumOf.get(c.id)!)).flatMap((c) => c.requirementIds ?? []));
    const named = [
      ...facts.filter((f) => ends.has(f.appliesTo)).map((f) => ({ id: f.id, protocols: protocolsIn(f.statement) })),
      ...requirements.filter((r) => cited.has(r.id)).map((r) => ({ id: r.id, protocols: protocolsIn([r.title, r.text, ...r.acceptance_criteria].join(' ')) })),
    ].filter((n) => n.protocols.length > 0);
    if (!named.length) continue;
    p.protocol = [...new Set(named.flatMap((n) => n.protocols))].join('|');
    p.protocolSources = [...new Set(named.map((n) => n.id))];
  }
  return paths;
}
