import type { Finding, Severity } from '../src/contracts/finding.js';
import type { SystemInput } from '../src/contracts/input.js';
import { Basis, type Component, ComponentKind, type ComponentModel, type Relationship, RelationshipMode } from '../src/contracts/model.js';
import {
  type CommunicationPath, type Deployment, type DeploymentArtifact, type DeploymentFact, type DeploymentInput, type DeploymentModel, type DeploymentNode, FactKind, NodeKind,
} from '../src/steps/14-deployment/contract.js';
import { basisOf, derive } from '../src/steps/14-deployment/derive.js';
import { ARTIFACT_KINDS } from './baseline-prompt.js';

// The answer of the baseline (baseline-prompt.ts) → the records the pipeline stores, checked one by one as its steps do:
// names and ids are matched whatever their case and spacing, a reference to nothing is dropped, a record that says nothing
// without it goes with it, the rest stays, and every change is a finding. Pure: no file, no database, no LLM.
//
// Code adds what it adds for the pipeline too: ids, the environment read from the facts, the facts an artifact carries,
// what a path carries. A deployable unit gets a quantum id and a data store a data id, because that is how the renderer,
// the checks and the judge name them.

export const RULES = {
  /** A list is missing, or a record lacks a text it cannot do without, or it joins a thing to itself. The record is dropped. */
  SCHEMA: 'BASELINE-SCHEMA',
  /** A name, a key or a requirement id that stands for nothing. The reference is dropped; a record that needs it goes with it. */
  UNKNOWN_REF: 'BASELINE-UNKNOWN-REF',
  /** A value outside its list, replaced by the cautious one. */
  UNKNOWN_VALUE: 'BASELINE-UNKNOWN-VALUE',
  /** A record that repeats an earlier one, or an artifact that is already on another node. The later one is dropped. */
  DUPLICATE: 'BASELINE-DUPLICATE',
} as const;

export interface BaselineRecords {
  model: ComponentModel;
  /** `input` is what stage 4.8 would have been given: the deployable units as quanta, the data stores as data. */
  deployment: { input: DeploymentInput; facts: DeploymentFact[]; model: DeploymentModel };
  findings: Finding[];
}

type Row = Record<string, unknown>;
/** Folded name, key or id → the id code gave it. */
type Names = Map<string, string>;

const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const fold = (name: string) => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
const word = (value: unknown) => fold(text(value)).replace(/[ -]/g, '_');

/** Reads the lists of an answer and keeps a finding for everything that is not as asked. */
function reader(answer: unknown, input: SystemInput) {
  const findings: Finding[] = [];
  const report = (ruleId: string, path: string, message: string, severity: Severity = 'warning') => void findings.push({ ruleId, severity, path, message });
  const lists = isRow(answer) ? answer : {};
  const requirements: Names = new Map([...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints].map((r) => [fold(r.id), r.id]));
  const read = {
    findings,
    report,
    requirements,
    /** The records of a list that have a text in every field of `needed`. */
    rows(list: string, needed: readonly string[]): { at: string; row: Row }[] {
      const rows = lists[list];
      if (!Array.isArray(rows)) {
        report(RULES.SCHEMA, `/${list}`, `The answer has no list '${list}'.`);
        return [];
      }
      return rows.flatMap((row: unknown, i) => {
        const at = `/${list}/${i}`;
        const missing = isRow(row) ? needed.filter((field) => !text(row[field])) : needed;
        if (missing.length > 0) report(RULES.SCHEMA, at, `The record has no text in ${missing.join(', ')}; dropped.`);
        return missing.length > 0 ? [] : [{ at, row: row as Row }];
      });
    },
    choice<T extends string>(at: string, row: Row, field: string, options: readonly T[], otherwise: T): T {
      const found = options.find((o) => o === word(row[field]));
      if (found === undefined) report(RULES.UNKNOWN_VALUE, `${at}/${field}`, `Field '${field}' holds ${JSON.stringify(row[field])}, which is not in its list; read as ${otherwise}.`);
      return found ?? otherwise;
    },
    /** The id a field names; null, with a finding, when it names nothing. */
    one(at: string, row: Row, field: string, names: Names, then: string): string | null {
      const id = names.get(fold(text(row[field])));
      if (id === undefined) report(RULES.UNKNOWN_REF, `${at}/${field}`, `Field '${field}' names ${JSON.stringify(row[field])}, which the answer does not have; ${then}.`);
      return id ?? null;
    },
    /** The ids a list of names stands for, each once; one finding for those that stand for nothing. */
    many(at: string, row: Row, field: string, names: Names): string[] {
      const given = (Array.isArray(row[field]) ? row[field] : [row[field]]).filter((n): n is string => text(n) !== '');
      const unknown = given.filter((n) => !names.has(fold(n)));
      if (unknown.length > 0) report(RULES.UNKNOWN_REF, `${at}/${field}`, `Field '${field}' names ${unknown.map((n) => JSON.stringify(n)).join(', ')}, which does not exist; removed.`);
      return [...new Set(given.flatMap((n) => names.get(fold(n)) ?? []))];
    },
    /** Gives a named record its id; false when the name is taken. */
    claim(at: string, row: Row, names: Names, id: string): boolean {
      const name = text(row.name);
      if (names.has(fold(name))) {
        report(RULES.DUPLICATE, at, `${JSON.stringify(name)} is already the name of an earlier record of this list; dropped.`, 'info');
        return false;
      }
      names.set(fold(name), id);
      return true;
    },
    repeats: (at: string, what: string) => report(RULES.DUPLICATE, at, `The record repeats ${what}; dropped.`, 'info'),
    basis: (at: string, row: Row) => read.choice(at, row, 'basis', Basis.options, 'unknown'),
    sources: (at: string, row: Row) => read.many(at, row, 'requirementIds', requirements),
  };
  return read;
}
type Reader = ReturnType<typeof reader>;

/** `names`: component name → id, for the artifacts that hold them. */
interface ComponentView { model: ComponentModel; names: Names }

function componentModel({ rows, choice, one, basis, sources, claim, repeats, report }: Reader): ComponentView {
  const components: Component[] = [];
  const componentNames: Names = new Map();
  for (const { at, row } of rows('components', ['name', 'purpose'])) {
    const id = `C${components.length + 1}`;
    if (!claim(at, row, componentNames, id)) continue;
    components.push({ id, name: text(row.name), kind: choice(at, row, 'kind', ComponentKind.options, 'component'), purpose: text(row.purpose), responsibilities: [], boundaryRationale: text(row.boundaryRationale) || null });
  }

  for (const { at, row } of rows('responsibilities', ['component', 'text'])) {
    const id = one(at, row, 'component', componentNames, 'the responsibility is dropped');
    const owner = components.find((c) => c.id === id);
    if (!owner) continue;
    if (owner.responsibilities.some((r) => fold(r.text) === fold(text(row.text)))) {
      repeats(at, `a responsibility of ${owner.id}`);
      continue;
    }
    owner.responsibilities.push({ id: `${owner.id}.R${owner.responsibilities.length + 1}`, text: text(row.text), sourceRequirementIds: sources(at, row), basis: basis(at, row) });
  }

  const relationships: Relationship[] = [];
  for (const { at, row } of rows('relationships', ['from', 'to', 'capability'])) {
    const [from, to] = [one(at, row, 'from', componentNames, 'the dependency is dropped'), one(at, row, 'to', componentNames, 'the dependency is dropped')];
    if (from === null || to === null) continue;
    if (from === to) {
      report(RULES.SCHEMA, at, `${from} depends on itself; dropped.`);
      continue;
    }
    if (relationships.some((r) => r.from === from && r.to === to)) {
      repeats(at, `the dependency of ${from} on ${to}`);
      continue;
    }
    relationships.push({
      id: `REL${relationships.length + 1}`, from, to, capability: text(row.capability), sourceRequirementIds: sources(at, row), basis: basis(at, row),
      mode: choice(at, row, 'mode', RelationshipMode.options, 'unknown'), rationale: text(row.rationale) || null,
    });
  }
  return { model: { components, relationships }, names: componentNames };
}

function deploymentModel(read: Reader, view: ComponentView, input: SystemInput): BaselineRecords['deployment'] {
  const { rows, choice, one, many, basis, sources, claim, repeats, report, requirements } = read;
  const { model: { components, relationships }, names: componentNames } = view;

  const artifacts: DeploymentArtifact[] = [];
  const artifactNames: Names = new Map();
  const quanta: DeploymentInput['quanta'] = [];
  const stores: DeploymentInput['stores'] = [];
  /** Artifact name → what a fact on it applies to: its quantum, its data, or the system for a client and an external system. */
  const scopes: Names = new Map();
  for (const { at, row } of rows('artifacts', ['name'])) {
    const id = `A${artifacts.length + 1}`;
    if (!claim(at, row, artifactNames, id)) continue;
    const name = text(row.name);
    const kind = choice(at, row, 'kind', ARTIFACT_KINDS, 'deployable_unit');
    const componentIds = many(at, row, 'components', componentNames);
    const artifact: DeploymentArtifact = { id, name, kind, manifests: kind === 'data_store' ? [] : componentIds, dataIds: [], quantumId: null, factIds: [] };
    if (kind === 'deployable_unit') {
      artifact.quantumId = `Q${quanta.length + 1}`;
      quanta.push({ id: artifact.quantumId, componentIds, name, style: 'unknown', distribution: 'unknown' });
    }
    if (kind === 'data_store') {
      artifact.dataIds = [`D${stores.length + 1}`];
      stores.push({ id: artifact.dataIds[0]!, name, componentIds, policy: 'unknown' });
    }
    scopes.set(fold(name), artifact.quantumId ?? artifact.dataIds[0] ?? 'system');
    artifacts.push(artifact);
  }
  scopes.set('system', 'system');
  for (const a of artifacts.filter((x) => x.kind === 'data_store')) {
    const users = quanta.filter((q) => q.componentIds.some((c) => stores.find((s) => s.id === a.dataIds[0])!.componentIds.includes(c)));
    a.quantumId = users.length === 1 ? users[0]!.id : null;
  }

  const facts: DeploymentFact[] = [];
  const factKeys: Names = new Map();
  for (const { at, row } of rows('facts', ['statement'])) {
    const fact: DeploymentFact = {
      id: `F${facts.length + 1}`,
      requirementId: one(at, row, 'requirementId', requirements, 'the fact stays without a source'),
      kind: choice(at, row, 'kind', FactKind.options, 'unknown'),
      appliesTo: one(at, row, 'appliesTo', scopes, 'read as the whole system') ?? 'system',
      statement: text(row.statement),
      basis: basis(at, row),
      review: 'proposed',
    };
    if (facts.some((f) => f.requirementId === fact.requirementId && f.kind === fact.kind && f.appliesTo === fact.appliesTo && fold(f.statement) === fold(fact.statement))) {
      repeats(at, 'an earlier fact');
      continue;
    }
    if (text(row.key) && !factKeys.has(fold(text(row.key)))) factKeys.set(fold(text(row.key)), fact.id);
    facts.push(fact);
  }
  const factsOf = (ids: readonly string[], kind: FactKind) => facts.filter((f) => f.kind === kind && ids.includes(f.id)).map((f) => f.id);

  const nodes: DeploymentNode[] = [];
  const nodeNames: Names = new Map();
  const deployments: Deployment[] = [];
  for (const { at, row } of rows('nodes', ['name'])) {
    const id = `N${nodes.length + 1}`;
    if (!claim(at, row, nodeNames, id)) continue;
    const kind = choice(at, row, 'kind', NodeKind.options, 'unknown');
    const factIds = many(at, row, 'facts', factKeys);
    const origin = kind === 'client_device' ? 'client' : kind === 'external_node' ? 'external' : factsOf(factIds, 'isolation').length > 0 ? 'isolation' : 'default';
    const node: DeploymentNode = { id, name: text(row.name), kind, parentId: null, factIds, basis: basis(at, row), origin, reason: text(row.reason) };
    nodes.push(node);
    const taken = many(at, row, 'artifacts', artifactNames).filter((artifactId) => {
      if (deployments.some((d) => d.artifactId === artifactId)) return true;
      deployments.push({ artifactId, nodeId: id, basis: node.basis, reason: node.reason, factIds });
      return false;
    });
    if (taken.length > 0) report(RULES.DUPLICATE, `${at}/artifacts`, `${taken.join(', ')} is already on another node, and an artifact runs on one; it stays there.`);
  }
  const nodeOf = (artifactId: string) => deployments.find((d) => d.artifactId === artifactId)?.nodeId;
  /** A node as a path sees it: the components and the data on it, and the client facts it rests on. */
  const endOf = (nodeId: string) => {
    const on = artifacts.filter((a) => nodeOf(a.id) === nodeId);
    const node = nodes.find((n) => n.id === nodeId)!;
    return { components: on.flatMap((a) => a.manifests), data: on.flatMap((a) => a.dataIds), clientFacts: node.kind === 'client_device' ? factsOf(node.factIds, 'client') : [], external: node.kind === 'external_node' };
  };

  const paths: CommunicationPath[] = [];
  for (const { at, row } of rows('paths', ['from', 'to'])) {
    const [from, to] = [one(at, row, 'from', nodeNames, 'the path is dropped'), one(at, row, 'to', nodeNames, 'the path is dropped')];
    if (from === null || to === null) continue;
    if (from === to) {
      report(RULES.SCHEMA, at, `The path links ${from} to itself; dropped.`);
      continue;
    }
    const protocol = /^(unknown|none|n\/a)?$/i.test(text(row.protocol)) ? 'unknown' : text(row.protocol);
    if (paths.some((p) => p.protocol === protocol && [p.fromNodeId, p.toNodeId].includes(from) && [p.fromNodeId, p.toNodeId].includes(to))) {
      repeats(at, `the path between ${from} and ${to}`);
      continue;
    }
    const cited = sources(at, row);
    const [a, b] = [endOf(from), endOf(to)];
    const across = (x: string, y: string) => (a.components.includes(x) && b.components.includes(y)) || (b.components.includes(x) && a.components.includes(y));
    const reads = (s: (typeof stores)[number], store: typeof a, user: typeof a) => store.data.includes(s.id) && s.componentIds.some((c) => user.components.includes(c));
    paths.push({
      id: `P${paths.length + 1}`, fromNodeId: from, toNodeId: to, connectorIds: [], protocol, protocolSources: protocol === 'unknown' ? [] : cited,
      relationshipIds: relationships.filter((r) => across(r.from, r.to)).map((r) => r.id),
      storeIds: stores.filter((s) => reads(s, a, b) || reads(s, b, a)).map((s) => s.id),
      factIds: [...a.clientFacts, ...b.clientFacts],
      crossesBoundary: a.external !== b.external,
    });
  }

  const stage: DeploymentInput = {
    input,
    components: components.map((c) => ({
      id: c.id, name: c.name, kind: c.kind, basis: basisOf([...c.responsibilities, ...relationships.filter((r) => r.from === c.id || r.to === c.id)]),
      requirementIds: [...new Set(c.responsibilities.flatMap((r) => r.sourceRequirementIds))].sort(),
    })),
    relationships: relationships.map((r) => ({ id: r.id, from: r.from, to: r.to, capability: r.capability, requirementIds: r.sourceRequirementIds, basis: r.basis })),
    characteristics: [], laterQuestions: [], quanta, connectors: [], stores,
  };

  // What the facts alone decide comes from the code of stage 4.8: the environment, and the facts an artifact carries (what sizes
  // it, the product its data is kept in, a backup). That code keeps the data of the same quanta in one store, so a fact on the data
  // of one store here is taken off the others.
  const derived = derive(stage, facts).model;
  const isOf = (id: string, a: DeploymentArtifact) => { const scope = facts.find((f) => f.id === id)!.appliesTo; return a.dataIds.includes(scope) || !stores.some((s) => s.id === scope); };
  for (const a of artifacts) {
    const same = derived.artifacts.find((d) => d.kind === a.kind && (a.kind === 'data_store' ? d.dataIds.includes(a.dataIds[0]!) : d.quantumId === a.quantumId));
    a.factIds = a.kind === 'client_app' ? factsOf(nodes.find((n) => n.id === nodeOf(a.id))?.factIds ?? [], 'client') : same!.factIds.filter((id) => isOf(id, a));
  }
  return { input: stage, facts, model: { environment: derived.environment, nodes, artifacts, deployments, paths } };
}

/** Never throws: an answer that is no object, or lacks its lists, gives empty ones and a finding for each. */
export function readAnswer(answer: unknown, input: SystemInput): BaselineRecords {
  const read = reader(answer, input);
  const view = componentModel(read);
  return { model: view.model, deployment: deploymentModel(read, view, input), findings: read.findings };
}
