import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { StructuredDeps, StructuredResult } from '../../llm/structured.js';
import { checkModel } from './check.js';
import { buildFactsSchema, type DeploymentFact, type DeploymentInput, deployedElements, type PlacementEdit, type PlacementRequest } from './contract.js';
import { derive, kindFromText } from './derive.js';
import { clinicFacts, clinicInput, mamaFacts, mamaInput } from './fixtures.js';
import { checkRendered, generateDeployment } from './generate.js';
import { normalizeFacts } from './normalize.js';
import { buildFactsMessages, factRequirements } from './prompt.js';
import { RULES } from './rules.js';
import { buildDeployment, extractFacts, reviewedFacts } from './step.js';
import { toProviderSchema } from '../../llm/schema.js';

const rules = (findings: { ruleId: string }[]) => findings.map((f) => f.ruleId);
const edit = (e: PlacementRequest & { id: string }): PlacementEdit => ({ at: '2026-12-05T00:00:00Z', factsDigest: 'd', ...e } as PlacementEdit);
const fact = (over: Partial<DeploymentFact>): DeploymentFact =>
  ({ id: 'F9', requirementId: 'R5', kind: 'location', appliesTo: 'system', statement: 's', basis: 'explicit', review: 'proposed', ...over });

let dirs: string[] = [];
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'dacn-14-')); dirs.push(d); return d; };

describe('the facts call', () => {
  it('builds a schema inside the provider subset, with ids as enums', () => {
    const input = clinicInput();
    const schema = toProviderSchema(buildFactsSchema(factRequirements(input).map((r) => r.id), ['system', 'Q1']));
    const item = (schema as any).properties.facts.items;
    expect(Object.keys(item.properties)).toEqual(['requirementId', 'kind', 'appliesTo', 'statement', 'basis']);
    // NFRs and constraints, then R2, which a security characteristic of step 6 cites.
    expect(item.properties.requirementId.enum).toEqual(['R3', 'R4', 'R5', 'R2']);
    expect(item.properties.kind.enum).not.toContain('unknown');
  });

  it('defines data residency as a restriction on location only, not ownership or access', () => {
    const [system] = buildFactsMessages(clinicInput());
    expect(system!.content).toContain('Only a restriction on location is residency.');
    expect(system!.content).toMatch(/Who owns data, who may see or change it, confidentiality, retention and deletion are not `data_residency`/);
    expect(system!.content).not.toContain('must stay with an owner');
  });

  it('shows NFRs, constraints, later questions as assumptions, quanta and stores, and asks for the requirement language', () => {
    const text = buildFactsMessages(clinicInput()).map((m) => m.content).join('\n');
    expect(text).toContain('[R5] Triển khai local');
    expect(text).toContain('Assumed answers (not confirmed by the Solution Architect)');
    expect(text).toContain('Tải dự kiến khi vận hành là bao nhiêu?');
    expect(text).toContain('- Q3 Kiểm soát phạm vi truy cập: Kiểm soát phạm vi truy cập');
    expect(text).toContain('- D2 Lịch hẹn (used by Q1)');
    expect(text).toContain('## Output language');
    expect(text).not.toContain('[R1]');
  });

  it('normalizes record by record: unknown requirement removed, unknown appliesTo dropped, odd kind → unknown, duplicates dropped', () => {
    const { facts, findings } = normalizeFacts({ facts: [
      { requirementId: ' R5 ', kind: 'Location', appliesTo: 'system', statement: ' App chạy  local. ', basis: 'explicit' },
      { requirementId: 'R99', kind: 'load', appliesTo: 'system', statement: 'x', basis: 'inferred' },
      { requirementId: 'R5', kind: 'location', appliesTo: 'Q9', statement: 'y', basis: 'explicit' },
      { requirementId: 'R3', kind: 'performance', appliesTo: 'q1', statement: 'z', basis: 'maybe' },
      { requirementId: 'R5', kind: 'location', appliesTo: 'system', statement: 'App chạy local.', basis: 'explicit' },
      { requirementId: 'R5', kind: 'location', appliesTo: 'system', statement: '  ', basis: 'explicit' },
      'not a fact',
    ] }, { requirementIds: ['R3', 'R5'], appliesTo: ['system', 'Q1'] });
    expect(facts.map((f) => [f.id, f.requirementId, f.kind, f.appliesTo, f.basis])).toEqual([
      ['F1', 'R5', 'location', 'system', 'explicit'],
      ['F2', null, 'load', 'system', 'inferred'],
      ['F3', 'R3', 'unknown', 'Q1', 'unknown'],
    ]);
    expect(facts[0]!.statement).toBe('App chạy local.');
    expect(rules(findings)).toEqual([RULES.UNKNOWN_REF, RULES.UNKNOWN_REF, RULES.UNKNOWN_VALUE, RULES.UNKNOWN_VALUE, RULES.DUPLICATE_FACT, RULES.SCHEMA, RULES.SCHEMA]);
    expect(normalizeFacts({}, { requirementIds: [], appliesTo: [] }).findings[0]!.ruleId).toBe(RULES.SCHEMA);
  });

  it('extractFacts writes the call artefacts and returns normalized facts; a provider failure returns no facts', async () => {
    const dir = tmp();
    const ok: StructuredResult = { ok: true, data: { facts: [{ requirementId: 'R5', kind: 'location', appliesTo: 'system', statement: 'Chạy local.', basis: 'explicit' }] },
      findings: [], usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, reasoningTokens: null, cachedTokens: null }, latencyMs: 5, attempts: 1, cached: false };
    let asked: any;
    const result = await extractFacts(clinicInput(), { artefactDir: dir, useCache: false }, { callStructured: async (call) => { asked = call; return ok; } });
    expect(asked.name).toBe('deployment-facts');
    expect(asked.useCache).toBe(false);
    expect(result.facts).toHaveLength(1);
    for (const f of ['input.json', 'normalized.json', 'output.json', 'findings.json']) expect(existsSync(join(dir, f))).toBe(true);
    const failed = await extractFacts(clinicInput(), { artefactDir: tmp() }, { callStructured: async () => ({ ...ok, ok: false, data: undefined,
      findings: [{ ruleId: 'LLM-HTTP-ERROR', severity: 'blocking', path: '', message: 'HTTP 500' }] }) });
    expect(failed.facts).toEqual([]);
    expect(rules(failed.findings)).toEqual(['LLM-HTTP-ERROR']);
  });

  it('has a call budget of its own each time, so a server that stays up never uses LLM_MAX_CALLS up', async () => {
    const budgets: unknown[] = [];
    const callStructured = async (_call: unknown, deps?: Partial<StructuredDeps>): Promise<StructuredResult> => {
      budgets.push(deps?.budget);
      return { ok: true, data: { facts: [] }, findings: [], usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, reasoningTokens: null, cachedTokens: null }, latencyMs: 5, attempts: 1, cached: false };
    };
    for (let i = 0; i < 2; i++) await extractFacts(clinicInput(), { artefactDir: tmp() }, { callStructured });
    expect(budgets).toEqual([{ used: 0 }, { used: 0 }]);
    expect(budgets[0]).not.toBe(budgets[1]);
  });

  it('makes no call when the input has no NFR or constraint', async () => {
    const input = clinicInput();
    input.input = { ...input.input, non_functional_requirements: [], constraints: [] };
    input.laterQuestions = [];
    input.characteristics = [];
    const result = await extractFacts(input, { artefactDir: tmp() }, { callStructured: async () => { throw new Error('no call expected'); } });
    expect(rules(result.findings)).toEqual([RULES.NO_FACT_SOURCES]);
  });
});

describe('derivation on clinic', () => {
  it('local environment from R5, one unknown node with one artifact per quantum and store group, no path for X1', () => {
    const { model } = derive(clinicInput(), clinicFacts());
    expect(model.environment).toMatchObject({ kind: 'local', factIds: ['F1', 'F2'], basis: 'explicit' });
    expect(model.nodes.map((n) => [n.id, n.kind, n.origin])).toEqual([['N1', 'unknown', 'default']]);
    expect(model.artifacts.map((a) => [a.id, a.kind, a.quantumId, a.manifests, a.dataIds])).toEqual([
      ['A1', 'deployable_unit', 'Q1', ['C1'], []],
      ['A2', 'deployable_unit', 'Q2', ['C2', 'C3'], []],
      ['A3', 'deployable_unit', 'Q3', ['C4'], []],
      ['A4', 'data_store', 'Q1', [], ['D1', 'D2', 'D3']],
      ['A5', 'data_store', 'Q2', [], ['D4', 'D5']],
    ]);
    expect(model.deployments.every((d) => d.nodeId === 'N1' && d.basis === 'unknown')).toBe(true);
    expect(model.paths).toEqual([]);
    expect(deployedElements(model)).toEqual([{ nodeId: 'N1', componentIds: ['C1', 'C2', 'C3', 'C4'] }]);
  });

  it('checks: placement assumed and the unknown-basis fact provisional; nothing else', () => {
    const input = clinicInput();
    const facts = clinicFacts();
    expect(rules(checkModel(input, facts, derive(input, facts).model))).toEqual([RULES.PROVISIONAL, RULES.PLACEMENT_ASSUMED]);
  });

  it('a reviewer move of Q3 to a new node brings the X1 path, and the reviewer basis removes the assumption on it', () => {
    const input = clinicInput();
    const { model, findings } = derive(input, clinicFacts(), [edit({ id: 'E1', artifactId: 'A3', newNode: { name: 'Auth host', kind: 'physical_host' } })]);
    expect(findings).toEqual([]);
    expect(model.nodes.map((n) => [n.id, n.kind, n.origin])).toEqual([['N1', 'unknown', 'default'], ['N2', 'physical_host', 'reviewer']]);
    expect(model.paths).toEqual([expect.objectContaining({ id: 'P1', fromNodeId: 'N1', toNodeId: 'N2', connectorIds: ['X1'], protocol: 'unknown', crossesBoundary: false })]);
    expect(model.deployments.find((d) => d.artifactId === 'A3')).toMatchObject({ nodeId: 'N2', basis: 'explicit' });
    expect(rules(checkModel(input, clinicFacts(), model))).toEqual([RULES.PROVISIONAL, RULES.PLACEMENT_ASSUMED]);
  });

  it('edits naming things that do not exist are ignored with STEP14-DANGLING-REF; a kind edit sets the node kind', () => {
    const { model, findings } = derive(clinicInput(), clinicFacts(), [
      edit({ id: 'E1', artifactId: 'A9', nodeId: 'N1' }),
      edit({ id: 'E2', artifactId: 'A1', nodeId: 'N7' }),
      edit({ id: 'E3', nodeId: 'N8', kind: 'container' }),
      edit({ id: 'E4', artifactId: 'A1', newNode: { name: 'x', kind: 'unknown', parentId: 'N5' } }),
      edit({ id: 'E5', nodeId: 'N1', kind: 'physical_host' }),
    ]);
    expect(findings.map((f) => [f.ruleId, f.recordId])).toEqual([[RULES.DANGLING_REF, 'E1'], [RULES.DANGLING_REF, 'E2'], [RULES.DANGLING_REF, 'E3'], [RULES.DANGLING_REF, 'E4']]);
    expect(model.nodes[0]).toMatchObject({ kind: 'physical_host', basis: 'explicit' });
  });

  it('a data residency path leaving the environment is flagged; rejected facts are not used', () => {
    const input = clinicInput();
    input.components.push({ id: 'C9', name: 'SMS gateway', kind: 'external_system' });
    input.relationships.push({ id: 'REL9', from: 'C1', to: 'C9' });
    const { model } = derive(input, clinicFacts());
    expect(model.paths).toEqual([expect.objectContaining({ fromNodeId: 'N1', toNodeId: 'N2', relationshipIds: ['REL9'], crossesBoundary: true })]);
    const found = checkModel(input, clinicFacts(), model);
    expect(rules(found)).toContain(RULES.DATA_LEAVES_ENVIRONMENT);
    expect(rules(found)).toContain(RULES.PATH_WITHOUT_CONNECTOR);
    const rejected = clinicFacts().map((f) => (f.id === 'F2' ? { ...f, review: 'rejected' as const } : f));
    expect(rules(checkModel(input, rejected, derive(input, rejected).model))).not.toContain(RULES.DATA_LEAVES_ENVIRONMENT);
  });
});

describe('derivation on mama-crm', () => {
  it('one VM from the isolation fact holds the runtime units and the Oracle store; a client device; external nodes outside', () => {
    const input = mamaInput();
    const { model } = derive(input, mamaFacts());
    expect(model.environment).toMatchObject({ kind: 'production', factIds: ['F6'] });
    expect(model.nodes.map((n) => [n.id, n.kind, n.origin, n.factIds])).toEqual([
      ['N1', 'virtual_machine', 'isolation', ['F1', 'F3', 'F4']],
      ['N2', 'client_device', 'client', ['F5']],
      ['N3', 'external_node', 'external', []],
      ['N4', 'external_node', 'external', []],
    ]);
    expect(model.nodes[0]!.name).toBe('Virtual machine · CON-010');
    const stores = model.artifacts.filter((a) => a.kind === 'data_store');
    expect(stores.every((a) => a.factIds.includes('F2'))).toBe(true);
    expect(stores.every((a) => model.deployments.find((d) => d.artifactId === a.id)!.nodeId === 'N1')).toBe(true);
    expect(model.paths.map((p) => [p.fromNodeId, p.toNodeId, p.crossesBoundary])).toEqual([['N1', 'N3', true], ['N1', 'N4', true], ['N2', 'N1', false]]);
    expect(rules(checkModel(input, mamaFacts(), model))).toEqual([RULES.PATH_WITHOUT_CONNECTOR, RULES.PATH_WITHOUT_CONNECTOR, RULES.PATH_WITHOUT_CONNECTOR]);
  });

  it('moving a store off the isolated VM leaves the must constraint CON-010 unresolved', () => {
    const input = mamaInput();
    const { model } = derive(input, mamaFacts(), [edit({ id: 'E1', artifactId: 'A3', newNode: { name: 'DB server', kind: 'managed_database_service' } })]);
    const found = checkModel(input, mamaFacts(), model);
    expect(found.find((f) => f.ruleId === RULES.CONSTRAINT_UNRESOLVED)?.recordId).toBe('F1');
    expect(model.paths.some((p) => p.storeIds.length > 0)).toBe(true);
  });

  it('isolation per quantum and a multiple_nodes style separate only that quantum; its own stores follow it', () => {
    const input = mamaInput();
    const { model } = derive(input, [fact({ id: 'F1', requirementId: 'CON-011', kind: 'isolation', appliesTo: 'Q1', statement: 'Configuration runs in a container.' })]);
    expect(model.nodes.slice(0, 2).map((n) => [n.kind, n.origin])).toEqual([['unknown', 'default'], ['container', 'isolation']]);
    expect(model.paths.find((p) => p.connectorIds.includes('X1'))).toBeTruthy();
    const styled = mamaInput();
    styled.quanta[1] = { ...styled.quanta[1]!, distribution: 'multiple_nodes', style: 'microservices' };
    const s = derive(styled, []).model;
    expect(s.nodes.slice(0, 2).map((n) => n.origin)).toEqual(['default', 'style']);
    const q2Store = s.artifacts.find((a) => a.kind === 'data_store' && a.quantumId === 'Q2')!;
    expect(s.deployments.find((d) => d.artifactId === q2Store.id)!.nodeId).toBe(s.nodes[1]!.id);
  });
});

describe('the other rules', () => {
  const base = (): DeploymentInput => clinicInput();

  it('STEP14-NO-NODES blocks; dangling and ill-formed records are reported', () => {
    const input = base();
    const { model } = derive(input, clinicFacts());
    expect(rules(checkModel(input, [], { ...model, nodes: [], deployments: [] }))).toContain(RULES.NO_NODES);
    const broken = structuredClone(model);
    broken.nodes.push({ id: 'N2', name: 'a', kind: 'unknown', parentId: 'N3', factIds: [], basis: 'unknown', origin: 'reviewer', reason: '' },
      { id: 'N3', name: 'b', kind: 'unknown', parentId: 'N2', factIds: [], basis: 'unknown', origin: 'reviewer', reason: '' },
      { id: 'N4', name: 'c', kind: 'unknown', parentId: 'N9', factIds: [], basis: 'unknown', origin: 'reviewer', reason: '' });
    broken.deployments.push({ artifactId: 'A1', nodeId: 'N9', basis: 'unknown', reason: '', factIds: [] });
    broken.paths.push({ id: 'P1', fromNodeId: 'N1', toNodeId: 'N1', connectorIds: ['X9'], relationshipIds: [], storeIds: [], factIds: [], protocol: 'unknown', crossesBoundary: false });
    broken.artifacts[0]!.manifests.push('C99');
    const found = rules(checkModel(input, clinicFacts(), broken));
    expect(found.filter((r) => r === RULES.NOT_WELL_FORMED)).toHaveLength(4);
    expect(found.filter((r) => r === RULES.DANGLING_REF)).toHaveLength(4);
  });

  it('components not deployed, in several artifacts, unplaced artifacts, connectors without a path', () => {
    const input = base();
    input.quanta[2] = { ...input.quanta[2]!, componentIds: ['C3'] };
    const { model } = derive(input, clinicFacts(), [edit({ id: 'E1', artifactId: 'A3', newNode: { name: 'n', kind: 'unknown' } })]);
    model.paths = [];
    model.deployments = model.deployments.filter((d) => d.artifactId !== 'A5');
    const found = checkModel(input, clinicFacts(), model);
    expect(found.filter((f) => f.ruleId === RULES.COMPONENT_NOT_DEPLOYED).map((f) => f.recordId)).toEqual(['C4']);
    expect(found.filter((f) => f.ruleId === RULES.COMPONENT_IN_SEVERAL_ARTIFACTS).map((f) => f.recordId)).toEqual(['C3']);
    expect(found.filter((f) => f.ruleId === RULES.UNPLACED_ARTIFACT).map((f) => f.recordId)).toEqual(['A5']);
    expect(found.filter((f) => f.ruleId === RULES.CONNECTOR_WITHOUT_PATH).map((f) => f.recordId)).toEqual(['X1']);
  });

  it('facts without a source, of unknown kind or resting on an assumed answer; accepted facts are no longer provisional', () => {
    const input = base();
    const facts = [fact({ id: 'F1', requirementId: null }), fact({ id: 'F2', kind: 'unknown' }), fact({ id: 'F3', requirementId: 'R3', kind: 'load', basis: 'inferred' })];
    const found = checkModel(input, facts, derive(input, facts).model);
    expect(found.filter((f) => f.ruleId === RULES.FACT_WITHOUT_SOURCE).map((f) => f.recordId)).toEqual(['F1']);
    expect(found.filter((f) => f.ruleId === RULES.PROVISIONAL).map((f) => f.recordId)).toEqual(['F2', 'F3']);
    const accepted = reviewedFacts(facts, [{ factId: 'F3', action: 'accept', at: '', factsDigest: '' }]);
    expect(checkModel(input, accepted, derive(input, accepted).model).filter((f) => f.ruleId === RULES.PROVISIONAL).map((f) => f.recordId)).toEqual(['F2']);
  });

  it('a must fact nothing reflects is unresolved: a database product with no store', () => {
    const input = base();
    input.stores = [];
    const facts = [fact({ id: 'F1', kind: 'database_product', statement: 'PostgreSQL' })];
    expect(rules(checkModel(input, facts, derive(input, facts).model))).toContain(RULES.CONSTRAINT_UNRESOLVED);
    expect(kindFromText('chạy trên máy ảo riêng')).toBe('virtual_machine');
    expect(kindFromText('own machine')).toBe('unknown');
  });

  it('reviewedFacts applies accept, reject and edit in order; an edit is explicit', () => {
    const out = reviewedFacts(clinicFacts(), [
      { factId: 'F4', action: 'edit', kind: 'scaling', statement: 'Tải tăng.', at: '', factsDigest: '' },
      { factId: 'F5', action: 'reject', at: '', factsDigest: '' },
      { factId: 'F1', action: 'accept', at: '', factsDigest: '' },
      { factId: 'F4', action: 'accept', at: '', factsDigest: '' },
    ]);
    expect(out.map((f) => [f.id, f.review])).toEqual([['F1', 'accepted'], ['F2', 'proposed'], ['F3', 'proposed'], ['F4', 'edited'], ['F5', 'rejected']]);
    expect(out[3]).toMatchObject({ kind: 'scaling', statement: 'Tải tăng.', basis: 'explicit' });
  });
});

describe('the diagram', () => {
  it('nests artifacts in nodes inside one environment frame, external nodes outside, paths labelled in the KB profile', () => {
    const { model } = derive(mamaInput(), mamaFacts());
    const puml = generateDeployment(model, { title: 'MaMa-CRM' });
    expect(puml).toContain('frame "Production environment\\n{F6}" as ENV1 <<environment.production>> {');
    expect(puml).toContain('  node "Virtual machine · CON-010\\n{F1, F3, F4}" as N1 <<node.virtual_machine>> {');
    expect(puml).toContain('    artifact "Campaign runtime" as A2 <<instance-of:Q2>>');
    expect(puml).toMatch(/ {4}database ".* \+\d+ more\\n\{F2\}" as A3 <<data_store>>/);
    expect(puml).toContain('N1 -- N3 : [P1] NETWORK(protocols=unknown,logical=REL8)');
    expect(puml.indexOf('node "Mandator"')).toBeGreaterThan(puml.indexOf('\n}\n'));
  });

  it('prints input text literally: a new line in the title or a creole image in a name adds no PlantUML line', () => {
    const { model } = derive(mamaInput(), mamaFacts());
    const evil = 'Runtime <img:/etc/hosts.png> "x"';
    const puml = generateDeployment({ ...model, artifacts: model.artifacts.map((a) => (a.id === 'A2' ? { ...a, name: evil } : a)) }, { title: 'MaMa\r\nskinparam backgroundColor red' });
    expect(puml).toContain('title MaMa skinparam backgroundColor red\n');
    expect(puml).not.toContain('<img:');
    const line = puml.split('\n').find((l) => l.includes(' as A2 '))!;
    expect(line).toContain('<U+003C>img:/etc/hosts.png<U+003E>');
    expect(line).toContain('<U+0022>x<U+0022>');
  });

  it('wraps a long joined name instead of drawing one box as wide as the diagram', () => {
    const { model } = derive(mamaInput(), mamaFacts());
    const long = 'Campaign Instance Management + Data Deletion and Campaign Closure + Mandator Data Isolation';
    const puml = generateDeployment({ ...model, artifacts: model.artifacts.map((a) => (a.id === 'A2' ? { ...a, name: long } : a)) });
    const line = puml.split('\n').find((l) => l.includes(' as A2 '))!;
    expect(line).toContain('"Campaign Instance Management +\\nData Deletion and Campaign\\nClosure +\\nMandator Data Isolation"');
  });

  it('checkRendered finds every element by its qualified name and counts the links', () => {
    const { model } = derive(clinicInput(), clinicFacts(), [edit({ id: 'E1', artifactId: 'A3', newNode: { name: 'n', kind: 'unknown' } })]);
    const tag = (cls: string, name: string) => `<g class="${cls}" data-qualified-name="${name}" id="x">`;
    const svg = [tag('cluster', 'ENV1'), tag('cluster', 'ENV1.N1'), tag('cluster', 'ENV1.N2'), ...['A1', 'A2', 'A4', 'A5'].map((a) => tag('entity', `ENV1.N1.${a}`)),
      tag('entity', 'ENV1.N2.A3'), '<g class="link" id="l">'].join('\n');
    expect(checkRendered(svg, model)).toEqual([]);
    expect(rules(checkRendered(svg.replace('ENV1.N2.A3', 'ENV1.N2.Z'), model))).toEqual([RULES.RENDER_MISMATCH]);
    expect(rules(checkRendered(svg.replace('<g class="link" id="l">', ''), model))).toEqual([RULES.RENDER_MISMATCH]);
  });
});

const JAR = new URL('../../../tools/plantuml.jar', import.meta.url);

describe.skipIf(!existsSync(JAR))('the diagram with the real plantuml.jar', { timeout: 120_000 }, () => {
  it('renders clinic (with a reviewer node) and mama-crm with no render finding', async () => {
    const clinic = await buildDeployment(clinicInput(), clinicFacts(), [edit({ id: 'E1', artifactId: 'A3', newNode: { name: 'Auth host', kind: 'unknown' } })]);
    expect(clinic.svg).toContain('data-qualified-name="ENV1.N2.A3"');
    expect(rules(clinic.findings).filter((r) => r.startsWith('STEP14-RENDER'))).toEqual([]);
    const mama = await buildDeployment(mamaInput(), mamaFacts(), []);
    expect(mama.svg).toBeTruthy();
    expect(rules(mama.findings).filter((r) => r.startsWith('STEP14-RENDER'))).toEqual([]);
  });

  it('a PlantUML failure is STEP14-RENDER-FAILED, blocking', async () => {
    const built = await buildDeployment(clinicInput(), clinicFacts(), [], { render: { jarPath: '/nonexistent/plantuml.jar' } });
    expect(built.findings.find((f) => f.ruleId === RULES.RENDER_FAILED)?.severity).toBe('blocking');
    expect(built.svg).toBeUndefined();
    expect(readFileSync(JAR).length).toBeGreaterThan(0);
  });
});
