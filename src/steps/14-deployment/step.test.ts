import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bare, legendRows } from '../../core/read-puml.js';
import type { StructuredDeps, StructuredResult } from '../../llm/structured.js';
import { checkModel } from './check.js';
import { buildFactsSchema, type DeploymentFact, type DeploymentInput, type DeploymentModel, deployedElements, type PlacementEdit, type PlacementRequest } from './contract.js';
import { aboutOf, derive, kindFromText, repeatedIn } from './derive.js';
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

  it('says that an answer without a value states no fact, and lists the external systems as no clients', () => {
    const [system, user] = buildFactsMessages(mamaInput()).map((m) => m.content);
    expect(system).toContain('An answer that says a value is not known or not set gives no fact about that value.');
    expect(system).toContain('An external system listed below is not a client.');
    expect(user).toContain('## External systems (not clients)\n- Mandator\n- Partner');
    expect(buildFactsMessages(clinicInput())[1]!.content).toContain('## External systems (not clients)\n(none)');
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

  it('keeping an artifact on its node confirms the placement and still says why it is there', () => {
    const input = clinicInput();
    const keep = (id: string, artifactId: string) => edit({ id, artifactId, nodeId: 'N1' });
    const one = derive(input, clinicFacts(), [edit({ id: 'E1', artifactId: 'A1', nodeId: 'N1', comment: 'one machine.' })]).model;
    expect(one.deployments[0]).toMatchObject({ nodeId: 'N1', basis: 'explicit', reason: 'No fact separates these artifacts, so they share one node of unstated kind (conservative co-location). Confirmed by the reviewer (E1): one machine.' });
    expect(checkModel(input, clinicFacts(), one).find((f) => f.ruleId === RULES.PLACEMENT_ASSUMED)!.message).toMatch(/^A2, A3, A4, A5 share node N1/);
    const all = derive(input, clinicFacts(), ['A1', 'A2', 'A3', 'A4', 'A5'].map((a, i) => keep(`E${i + 1}`, a))).model;
    expect(rules(checkModel(input, clinicFacts(), all))).toEqual([RULES.PROVISIONAL]);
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
    expect(rules(found)).not.toContain(RULES.PATH_WITHOUT_CONNECTOR); // an external system never has a 4.7 connector
    const rejected = clinicFacts().map((f) => (f.id === 'F2' ? { ...f, review: 'rejected' as const } : f));
    expect(rules(checkModel(input, rejected, derive(input, rejected).model))).not.toContain(RULES.DATA_LEAVES_ENVIRONMENT);
  });
});

describe('derivation on mama-crm', () => {
  it('one VM from the isolation fact holds the runtime units and the Oracle store; a client device; external nodes outside', () => {
    const input = mamaInput();
    const { model } = derive(input, mamaFacts());
    expect(model.environment).toMatchObject({ kind: 'production', factIds: ['F6'], basis: 'inferred' }); // CON-013 names an operator, not production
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
    expect(rules(checkModel(input, mamaFacts(), model))).toEqual([]);
  });

  it('a path to an external system takes the protocols of the requirements its quantum cites, and names them; a client path stays unknown', () => {
    const { model } = derive(mamaInput(), mamaFacts());
    expect(model.paths.map((p) => [p.toNodeId, p.protocol, p.protocolSources])).toEqual([
      ['N3', 'FTP|SFTP|HTTP|HTTPS', ['FR-015']], ['N4', 'FTP|SFTP|HTTP|HTTPS', ['FR-015']], ['N1', 'unknown', []],
    ]);
  });

  it('gives no protocol to the quantum that cites none', () => {
    const input = mamaInput();
    // C6 cites FR-015 and stays with C3 (Mandator); C4 (Partner) moves to Q1, where nothing names a protocol.
    input.quanta = [{ ...input.quanta[0]!, componentIds: ['C1', 'C4'] }, { ...input.quanta[1]!, componentIds: ['C2', 'C3', 'C5', 'C6', 'C7', 'C8'] }];
    const { model } = derive(input, [fact({ id: 'F1', kind: 'isolation', appliesTo: 'Q1', statement: 'Configuration runs in a container.' })]);
    expect(model.paths.filter((p) => p.crossesBoundary).map((p) => [p.relationshipIds, p.protocol])).toEqual([[['REL8'], 'FTP|SFTP|HTTP|HTTPS'], [['REL9'], 'unknown']]);
  });

  it('reads protocol names as they are written: "the rest" is not REST, a fact on a quantum may name one', () => {
    const paths = (statement: string) => derive(mamaInput(), [fact({ id: 'F1', kind: 'isolation', appliesTo: 'Q1', statement })]).model.paths.find((p) => p.connectorIds.includes('X1'))!;
    expect(paths('Configuration runs separated from the rest of the system.')).toMatchObject({ protocol: 'unknown', protocolSources: [] });
    expect(paths('Configuration runs apart and offers a REST interface over HTTPS.')).toMatchObject({ protocol: 'REST|HTTPS', protocolSources: ['F1'] });
  });

  it('quotes the isolation statement instead of saying what it asks for', () => {
    const { model } = derive(mamaInput(), mamaFacts());
    expect(model.nodes[0]!.reason).toBe('Isolation F1 (CON-010): “Every campaign instance runs in its own virtual machine”. So there is one such node for each campaign instance.');
    const unnamed = derive(mamaInput(), [fact({ id: 'F1', requirementId: null, kind: 'isolation', appliesTo: 'Q1', statement: 'Configuration runs apart' })]).model;
    expect(unnamed.nodes.find((n) => n.origin === 'isolation')!.reason).toBe('Isolation F1 (no source): “Configuration runs apart”. It names no node kind.');
  });

  it('calls the production environment inferred unless a fact names it, and unknown when only assumptions place the system', () => {
    const basis = (over: Partial<DeploymentFact>) => derive(mamaInput(), [fact({ requirementId: 'CON-013', ...over })]).model.environment.basis;
    expect(basis({ statement: 'The operator runs the system on a cloud host.' })).toBe('inferred');
    expect(basis({ statement: 'The system runs in the production environment of the operator.' })).toBe('explicit');
    expect(basis({ statement: 'The system runs on a cloud host.', basis: 'unknown' })).toBe('unknown');
    expect(derive(clinicInput(), clinicFacts()).model.environment.basis).toBe('explicit'); // R5 says local
  });

  it('gives the node of an external system the basis of the records about it', () => {
    const input = mamaInput();
    input.components = input.components.map((c) => (c.id === 'C10' ? { ...c, basis: 'unknown' } : c));
    const { model } = derive(input, mamaFacts());
    const external = model.nodes.filter((n) => n.origin === 'external');
    expect(external.map((n) => [n.name, n.basis])).toEqual([['Mandator', 'explicit'], ['Partner', 'unknown']]);
    expect(external[1]!.reason).toBe('An external system of the component model runs outside the environment. Every record about it still needs confirmation.');
    expect(model.deployments.at(-1)).toMatchObject({ basis: 'unknown' });
  });

  it('puts a backup on the stores it is about, and other availability facts on the applications', () => {
    const input = mamaInput();
    const backup = (over: Partial<DeploymentFact> = {}) => fact({ id: 'F1', kind: 'availability', statement: 'Data is recoverable from regular backups after a host shutdown.', ...over });
    const uptime = fact({ id: 'F2', kind: 'availability', statement: 'The system is available 99.5% of the time.' });
    const on = (i: DeploymentInput, facts: DeploymentFact[], id: string) => derive(i, facts).model.artifacts.filter((a) => a.factIds.includes(id)).map((a) => a.kind);
    expect(new Set(on(input, [backup(), uptime], 'F1'))).toEqual(new Set(['data_store']));
    expect(new Set(on(input, [backup(), uptime], 'F2'))).toEqual(new Set(['deployable_unit']));
    expect(derive(input, [backup({ appliesTo: 'Q2' })]).model.artifacts.filter((a) => a.factIds.length).map((a) => [a.kind, a.quantumId])).toEqual([['data_store', 'Q2']]);
    // Nothing holds data: the fact stays where a reader can find it.
    expect(new Set(on({ ...input, stores: [] }, [backup()], 'F1'))).toEqual(new Set(['deployable_unit']));
  });

  it('isolating one store moves that store alone', () => {
    const input = clinicInput();
    const facts = [...clinicFacts(), fact({ id: 'F9', kind: 'isolation', appliesTo: 'D3', statement: 'Cancellation history is kept on its own virtual machine.' })];
    const { model } = derive(input, facts);
    const place = (id: string) => model.artifacts.filter((a) => a.dataIds.includes(id)).map((a) => [a.dataIds, model.nodes.find((n) => n.id === model.deployments.find((d) => d.artifactId === a.id)!.nodeId)!.origin]);
    expect(place('D3')).toEqual([[['D3'], 'isolation']]);
    expect(place('D1')).toEqual([[['D1', 'D2'], 'default']]);
    expect(rules(checkModel(input, facts, model))).not.toContain(RULES.CONSTRAINT_UNRESOLVED);
  });

  it('reports a path without a connector only where 4.7 could have had one: a store on another node', () => {
    const input = clinicInput();
    const { model } = derive(input, clinicFacts(), [edit({ id: 'E1', artifactId: 'A4', newNode: { name: 'DB server', kind: 'physical_host' } })]);
    expect(checkModel(input, clinicFacts(), model).filter((f) => f.ruleId === RULES.PATH_WITHOUT_CONNECTOR).map((f) => f.message)).toEqual([
      'Path P1 (N1 – N2) carries no stage 4.7 connector, only store D1, store D2, store D3; 4.7 did not check it.',
    ]);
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

describe('placement edits when a fact is reviewed after them', () => {
  /** Edits as the pipeline records them, each with what its ids stand for in the model it was made on. */
  const recorded = (input: DeploymentInput, facts: DeploymentFact[], requests: (PlacementRequest & { id: string })[]) =>
    requests.reduce<PlacementEdit[]>((edits, r) => [...edits, { ...edit(r), about: aboutOf(derive(input, facts, edits), r) }], []);
  /** Artifact name → the name of its node. */
  const places = (m: DeploymentModel) => Object.fromEntries(m.deployments.map((d) => [m.artifacts.find((a) => a.id === d.artifactId)!.name, m.nodes.find((n) => n.id === d.nodeId)!.name]));
  const reject = (facts: DeploymentFact[], id: string) => facts.map((f) => (f.id === id ? { ...f, review: 'rejected' as const } : f));
  /** Clients of F5 (A5 on N2) and of F7 (A6 on N3), then Mandator (A7 on N4) and Partner (A8 on N5). */
  const twoClients = () => [...mamaFacts(), fact({ id: 'F7', requirementId: 'FR-019', kind: 'client', statement: 'Administrators use a web console.' })];

  it('follow their artifact and node when a client before them is rejected, and say which one is gone', () => {
    const input = mamaInput();
    const edits = recorded(input, twoClients(), [
      { id: 'E1', artifactId: 'A6', newNode: { name: 'Admin desk', kind: 'client_device' } },
      { id: 'E2', nodeId: 'N4', kind: 'physical_host' },
      { id: 'E3', artifactId: 'A5', nodeId: 'N1' },
      { id: 'E4', artifactId: 'A1', nodeId: 'N2' },
    ]);
    expect(edits.map((e) => e.about)).toEqual([
      { artifact: { key: 'client fact F7', name: 'Client · FR-019' } },
      { node: { key: 'external system C9', name: 'Mandator' } },
      { artifact: { key: 'client fact F5', name: 'Client · CON-012' }, node: { key: 'isolation of system', name: 'Virtual machine · CON-010' } },
      { artifact: { key: 'quantum Q1', name: 'Campaign configuration' }, node: { key: 'client fact F5', name: 'Client device · CON-012' } },
    ]);
    const { model, findings } = derive(input, reject(twoClients(), 'F5'), edits);
    expect(places(model)).toMatchObject({ 'Client · FR-019': 'Admin desk', Mandator: 'Mandator', Partner: 'Partner', 'Campaign configuration': 'Virtual machine · CON-010' });
    expect(model.nodes.filter((n) => n.kind === 'physical_host').map((n) => n.name)).toEqual(['Mandator']);
    expect(findings.map((f) => [f.ruleId, f.recordId, f.message])).toEqual([
      [RULES.DANGLING_REF, 'E3', 'Placement edit E3 places artifact Client · CON-012 (client fact F5), which is no longer in the model; ignored.'],
      [RULES.DANGLING_REF, 'E4', 'Placement edit E4 places Campaign configuration (quantum Q1) on node Client device · CON-012 (client fact F5), which is no longer in the model; ignored.'],
    ]);
  });

  it('do not pass to another store group when a store is isolated: the group it was taken from is another artifact now', () => {
    const input = clinicInput();
    const edits = recorded(input, clinicFacts(), [
      { id: 'E1', artifactId: 'A4', newNode: { name: 'DB server', kind: 'physical_host' } }, // D1, D2, D3
      { id: 'E2', artifactId: 'A5', newNode: { name: 'File server', kind: 'physical_host' } }, // D4, D5, which become A6
    ]);
    const { model, findings } = derive(input, [...clinicFacts(), fact({ id: 'F9', kind: 'isolation', appliesTo: 'D3', statement: 'Cancellation history is kept on its own virtual machine.' })], edits);
    expect(places(model)).toMatchObject({ 'Slot, Lịch hẹn': 'Host', 'Lịch sử hủy': 'Virtual machine · Lịch sử hủy', 'Hồ sơ, Dữ liệu phòng khám': 'File server' });
    expect(findings.map((f) => f.message)).toEqual(['Placement edit E1 places artifact Slot, Lịch hẹn, Lịch sử hủy (stores D1, D2, D3), which is no longer in the model; ignored.']);
  });

  it('find a node by the edit that added it, whatever its number is now', () => {
    const input = mamaInput();
    const requests: (PlacementRequest & { id: string })[] = [
      { id: 'E1', artifactId: 'A3', newNode: { name: 'DB server', kind: 'unknown' } }, // N6
      { id: 'E2', artifactId: 'A4', nodeId: 'N6' },
      { id: 'E3', nodeId: 'N6', kind: 'physical_host' },
      { id: 'E4', artifactId: 'A2', newNode: { name: 'Runtime', kind: 'container', parentId: 'N6' } },
    ];
    const edits = recorded(input, twoClients(), requests);
    expect(edits.slice(1).map((e) => e.about!.node)).toEqual([1, 2, 3].map(() => ({ key: 'edit E1', name: 'DB server' })));
    const { model, findings } = derive(input, reject(twoClients(), 'F5'), edits);
    expect(findings).toEqual([]);
    const db = model.nodes.find((n) => n.name === 'DB server')!;
    expect(db).toMatchObject({ id: 'N5', kind: 'physical_host' });
    expect(model.deployments.filter((d) => d.nodeId === db.id).map((d) => d.artifactId)).toEqual(['A3', 'A4']);
    expect(model.nodes.find((n) => n.name === 'Runtime')).toMatchObject({ parentId: db.id });

    // The edit that added the node is about a client that is gone: no node, and the edits on it say so.
    const gone = derive(input, reject(twoClients(), 'F7'), recorded(input, twoClients(), [{ ...requests[0]!, artifactId: 'A6' } as (typeof requests)[number], requests[1]!, requests[3]!]));
    expect(gone.findings.map((f) => f.message)).toEqual([
      'Placement edit E1 places artifact Client · FR-019 (client fact F7), which is no longer in the model; ignored.',
      expect.stringMatching(/^Placement edit E2 places .* on node DB server \(edit E1\), which is no longer in the model; ignored\.$/),
      'Placement edit E4 nests a new node in DB server (edit E1), which is no longer in the model; ignored.',
    ]);
  });

  it('go by id when they were stored without names, also for a later edit on a node such an edit added', () => {
    const input = mamaInput();
    const old = edit({ id: 'E1', artifactId: 'A3', newNode: { name: 'DB server', kind: 'physical_host' } });
    expect(places(derive(input, twoClients(), [old]).model)).toMatchObject({ [derive(input, twoClients()).model.artifacts[2]!.name]: 'DB server' });
    const later = { ...edit({ id: 'E2', artifactId: 'A4', nodeId: 'N6' }), about: aboutOf(derive(input, twoClients(), [old]), { artifactId: 'A4', nodeId: 'N6' }) };
    expect(later.about!.node).toEqual({ key: 'edit E1', name: 'DB server' });
    const { model, findings } = derive(input, reject(twoClients(), 'F5'), [old, later, edit({ id: 'E3', artifactId: 'A8', nodeId: 'N1' })]);
    expect(model.deployments.filter((d) => model.nodes.find((n) => n.id === d.nodeId)!.name === 'DB server').map((d) => d.artifactId)).toEqual(['A3', 'A4']);
    expect(findings.map((f) => f.message)).toEqual(['Placement edit E3 places artifact A8, which is no longer in the model; ignored.']);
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
    broken.paths.push({ id: 'P1', fromNodeId: 'N1', toNodeId: 'N1', connectorIds: ['X9'], relationshipIds: [], storeIds: [], factIds: [], protocol: 'unknown', protocolSources: [], crossesBoundary: false });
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

  it('repeatedIn reads what has a node of its own each, in English and Vietnamese; one thing on its own is not repeated', () => {
    // The first three are how the stored mama-crm runs of 27/12/2026 word CON-010.
    for (const verb of ['is', 'must be', 'shall be']) expect(repeatedIn(`Every MaMa-CRM campaign instance ${verb} operable in its own virtual machine.`)).toBe('MaMa-CRM campaign instance');
    expect(repeatedIn('Each branch runs on a dedicated server.')).toBe('branch');
    expect(repeatedIn('There is one container per tenant.')).toBe('tenant');
    expect(repeatedIn('Mỗi chi nhánh chạy trên một máy chủ riêng.')).toBe('chi nhánh');
    for (const text of ['The archive runs in its own virtual machine.', 'Client data of one mandator is never accessible to another mandator.', 'Every request is logged.', 'Kho lưu trữ chạy trên máy chủ riêng.']) {
      expect(repeatedIn(text)).toBeNull();
    }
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
  const mama = () => {
    const input = mamaInput();
    const { model } = derive(input, mamaFacts());
    return { input, model, puml: generateDeployment(model, { title: 'MaMa-CRM', facts: mamaFacts(), input }) };
  };

  /** The table of the legend: where, mark, meaning, source. */
  const legendOf = (puml: string) => legendRows(puml).filter((r) => r.length === 4);

  it('nests artifacts in nodes inside one environment frame and puts external systems outside, each said once', () => {
    const puml = bare(mama().puml);
    expect(puml).toContain('frame "Production environment  (inferred) · {F6}" as ENV1 <<environment.production>> {');
    expect(puml).toContain('    artifact "Quantum Q2\\nCampaign runtime" as A2 <<instance-of:Q2>>');
    // The node of an external system says what the artifact on it would repeat.
    expect(puml).toContain('\nnode "Mandator\\nexternal system" as N3 <<node.external_node>>\n');
    expect(puml).not.toContain('<<external>>');
    expect(puml.indexOf('node "Mandator')).toBeGreaterThan(puml.indexOf('\n}\n'));
    // So does a client: one box that says in words what it is, with the requirement that says so, no id to look up.
    expect(puml).toContain('  node "Client device\\n<U+201C>Campaigns are configured through a\\ncustom Eclipse plug-in or a browser.<U+201D>\\nCON-012" as N2 <<node.client_device>>\n');
    expect(puml).not.toContain('<<client_app>>');
  });

  it('draws a client program as a box of its own on any other node, and on a client device that holds more', () => {
    const at = (nodeId: string | null, artifactId: string) => derive(mamaInput(), mamaFacts(), [edit({ id: 'E1', artifactId, ...(nodeId ? { nodeId } : { newNode: { name: 'Admin desk', kind: 'physical_host' as const } }) } as PlacementRequest & { id: string })]).model;
    expect(generateDeployment(at(null, 'A5'), { facts: mamaFacts() })).toContain('    artifact "<b>Client program</b>');
    expect(generateDeployment(at('N2', 'A1'), { facts: mamaFacts() })).toContain('    artifact "<b>Client program</b>');
  });

  it('declares the boxes of a node from the bottom up and links them, so Graphviz keeps their order: quanta, then stores', () => {
    const lines = generateDeployment(derive(clinicInput(), clinicFacts()).model).split('\n').map((l) => l.trim());
    expect(lines.flatMap((l) => / as (A\d+) </.exec(l)?.[1] ?? [])).toEqual(['A5', 'A4', 'A3', 'A2', 'A1']);
    expect(lines.filter((l) => l.includes('[hidden]>'))).toEqual(['A5 -[hidden]> A4', 'A4 -[hidden]> A3', 'A3 -[hidden]> A2', 'A2 -[hidden]> A1']);
  });

  it('puts clients on the left and external systems on the right, each beside the middle of its node', () => {
    const { model, puml } = mama();
    const turned = generateDeployment({ ...model, paths: model.paths.map((p) => ({ ...p, fromNodeId: p.toNodeId, toNodeId: p.fromNodeId })) });
    for (const text of [puml, turned]) {
      expect(text).toMatch(/^N1 -- N3 : .*\nA2 -\[hidden\]- N3$/m);
      expect(text).toMatch(/^N2 -- N1 : .*\nN2 -\[hidden\]- A2$/m);
    }
  });

  it('says on a node how many of it there are and which platforms its facts name, not the requirement it comes from', () => {
    const { model, puml } = mama();
    expect(model.nodes[0]).toMatchObject({ name: 'Virtual machine · CON-010', repeatedFor: 'campaign instance' });
    expect(bare(puml)).toContain('  node "Virtual machine\\none for each campaign instance\\nJava, Linux\\n{F1, F3, F4}" as N1 <<node.virtual_machine>> {');
    // A node for one thing keeps the statement that sets it apart. CON-010 says "every … virtual machine": a reviewer who edits the fact has the last word.
    const facts = [fact({ id: 'F1', requirementId: 'CON-010', kind: 'isolation', appliesTo: 'Q1', statement: 'The configuration runs in a container.', review: 'edited' })];
    const one = derive(mamaInput(), facts).model;
    expect(one.nodes.every((n) => n.repeatedFor === undefined)).toBe(true);
    expect(generateDeployment(one, { facts })).toContain('<b>Container · Q1</b>\\n<$gap>\\n<size:12><U+201C>The configuration runs in a container.<U+201D></size>\\n');
    // A style that spreads a quantum over nodes does not say over how many.
    const spread = clinicInput();
    spread.quanta[0]!.distribution = 'multiple_nodes';
    expect(bare(generateDeployment(derive(spread, []).model))).toContain('node "Nodes of Q1 (inferred)\\nnumber, kind and platform not stated" as N2');
  });

  it('names the product of a store and its items: in the box when they fit, else in the legend', () => {
    const product = fact({ id: 'F9', requirementId: 'CON-003', kind: 'database_product', statement: 'Oracle Database 19 shall be used, or MySQL.' });
    const { input, model } = mama();
    const drawn = bare(generateDeployment(derive(input, [...mamaFacts().filter((f) => f.kind !== 'database_product'), product]).model, { facts: [product], input }));
    const store = model.artifacts.find((a) => a.kind === 'data_store')!;
    expect(drawn).toMatch(new RegExp(`database "Data of Q\\d( and Q\\d)?\\\\nOracle Database 19 · ${store.dataIds.length} items\\\\n\\{${store.id}, F9\\}" as ${store.id} `));
    // A product nothing confirms is not presented as one.
    expect(bare(generateDeployment(model, { facts: [{ ...product, id: 'F2', basis: 'unknown' }], input }))).not.toMatch(/database .*Oracle/);
    const clinic = bare(generateDeployment(derive(clinicInput(), []).model, { input: clinicInput() }));
    expect(clinic).toMatch(/database "Data of Q\d\\nSlot, Lịch hẹn, Lịch sử hủy" as A4 /);
    // Data two quanta use is named after both, data of none is just data.
    const input2 = clinicInput();
    const slot = input2.stores.find((s) => s.name === 'Slot')!;
    slot.componentIds = input2.quanta.slice(0, 2).map((q) => q.componentIds[0]!);
    expect(bare(generateDeployment(derive(input2, []).model, { input: input2 }))).toContain('database "Data of Q1 and Q2\\nSlot" as ');
    slot.componentIds = [];
    expect(bare(generateDeployment(derive(input2, []).model, { input: input2 }))).toContain('database "Data\\nSlot" as ');
  });

  it('labels a path with its number and its protocol, or (?) where none is stated, keeps the statement of the KB profile in the source, and hides its stereotypes', () => {
    const puml = bare(mama().puml);
    expect(puml).toContain("' [P1] NETWORK(protocols=FTP|SFTP|HTTP|HTTPS,logical=REL8)\nN1 -- N3 : P1 · FTP, SFTP, HTTP, HTTPS (FR-015)\n");
    expect(puml).toContain("' [P3] NETWORK(protocols=unknown,logical=F5)\nN2 -- N1 : P3 (?)\n");
    // Said once, under the picture, not on every such path.
    expect(puml.match(/protocol is not stated/g)).toHaveLength(1);
    expect(puml).toContain('\nhide stereotype\n');
    // Without its stereotype, a node whose name does not tell its kind says it, or that nobody has stated it.
    expect(bare(generateDeployment(derive(clinicInput(), clinicFacts()).model))).toContain('node "Host (?)\\nkind and platform not stated" as N1');
  });

  it('explains each mark under the box or path it is on: what it means and which requirement states it', () => {
    const { input, model, puml } = mama();
    const store = model.artifacts.find((a) => a.kind === 'data_store' && a.dataIds.length > 3)!;
    const rows = legendOf(puml);
    expect(rows[0]).toEqual(['Where', 'Mark', 'Meaning', 'Source']);
    expect(rows).toContainEqual(['Production environment', 'F6', 'The system is operated exclusively by InDAC.', 'CON-013']);
    // The facts of one box follow each other, its name on the first.
    const vm = rows.findIndex(([where]) => where === 'Virtual machine');
    expect(rows.slice(vm, vm + 3).map(([where, mark, , source]) => [where, mark, source])).toEqual([['Virtual machine', 'F1', 'CON-010'], ['', 'F3', 'CON-002'], ['', 'F4', 'CON-004']]);
    // Every item of a large store, broken between two names and never inside one.
    expect(store.name).toMatch(new RegExp(`^Data of Q\\d( and Q\\d)? \\(${store.dataIds.length} items\\)$`));
    expect(bare(puml)).toMatch(new RegExp(`\\{${store.id}, F\\d+[^}]*\\}" as ${store.id} `)); // a mark of the store, as its facts are
    expect(rows.find(([, mark]) => mark === store.id)![2]!.split('; ')).toEqual(store.dataIds.map((id) => input.stores.find((s) => s.id === id)!.name));
    const carried = input.relationships.find((r) => r.id === 'REL8')!;
    expect(rows).toContainEqual(['P1 · Mandator', 'REL8', carried.capability, carried.requirementIds!.join(', ')]);
    // A dependency nothing confirms is marked here as in the component diagram.
    const doubtful = { ...input, relationships: input.relationships.map((r) => ({ ...r, basis: 'unknown' as const })) };
    expect(legendOf(generateDeployment(model, { facts: mamaFacts(), input: doubtful })).some(([, mark]) => mark === 'REL8 (?)')).toBe(true);
    // What the picture says in full is not said again: the client's statement. The number on its path can still be looked up.
    expect(rows.some(([, mark]) => mark === 'F5')).toBe(false);
    expect(rows.at(-1)).toEqual(['P3', '(?)', 'How the clients reach the system: no requirement states a protocol.', '']);
    // Up to three names fit the store itself, and are not listed again.
    const clinic = derive(clinicInput(), clinicFacts()).model;
    expect(clinic.artifacts.filter((a) => a.kind === 'data_store').map((a) => a.name)).toContain('Slot, Lịch hẹn, Lịch sử hủy');
    expect(generateDeployment(clinic, { input: clinicInput() })).not.toMatch(/\{A\d/);
  });

  it('explains a fact that several boxes name once, under all of them', () => {
    const facts = [fact({ id: 'F1', requirementId: 'R3', kind: 'load', statement: 'Tối đa 50 người dùng.', basis: 'unknown' }), fact({ id: 'F2', requirementId: 'R3', kind: 'load', appliesTo: 'Q1', statement: 'Trong 30 phút.' })];
    const rows = legendOf(generateDeployment(derive(clinicInput(), facts).model, { facts }));
    expect(rows.slice(1)).toEqual([['Quantum Q1, Quantum Q2, Quantum Q3', 'F1 (?)', 'Tối đa 50 người dùng.', 'R3'], ['Quantum Q1', 'F2', 'Trong 30 phút.', 'R3']]);
  });

  it('says which 4.7 connector and which stores a path between quanta carries', () => {
    const input = clinicInput();
    const { model } = derive(input, clinicFacts(), [edit({ id: 'E1', artifactId: 'A3', newNode: { name: 'n', kind: 'unknown' } }), edit({ id: 'E2', artifactId: 'A4', nodeId: 'N2' })]);
    const puml = generateDeployment(model, { input, facts: clinicFacts() });
    const rows = legendOf(puml);
    expect(rows).toContainEqual(['P1', 'X1', 'Q2 <U+2192> Q3, sync call', 'R4']); // an arrow is escaped, and printed as one
    expect(rows).toContainEqual(['', 'A4', 'Slot, Lịch hẹn, Lịch sử hủy', '']); // the store by its box, not one row per data item
  });

  it('explains every fact it names, prints input text literally there too, and leaves out a fact no box rests on', () => {
    const facts = [...mamaFacts(), fact({ id: 'F7', requirementId: null, kind: 'load', statement: 'Peak load: 500 | 1000 <b>users</b>.', basis: 'unknown' }), fact({ id: 'F8', kind: 'none', statement: 'Says nothing.' })];
    const { model } = derive(mamaInput(), facts);
    const puml = generateDeployment(model, { facts });
    const rows = legendOf(puml);
    for (const id of [...bare(puml).matchAll(/\{([AF]\d[^}]*)\}/g)].flatMap((m) => m[1]!.match(/[AF]\d+/g)!)) expect(rows.some(([, mark]) => mark!.split(' ')[0] === id)).toBe(true);
    expect(puml).toContain('Peak load: 500 <U+007C> 1000 <U+003C>b<U+003E>users<U+003C>/b<U+003E>.');
    expect(rows.find(([, mark]) => mark === 'F7 (?)')![3]).toBe('none');
    expect(rows.some(([, mark]) => mark === 'F8')).toBe(false);
    expect(puml).toContain('(inferred): derived, not stated');
    expect(legendOf(generateDeployment(derive(clinicInput(), []).model))).toEqual([]);
  });

  it('marks what no requirement states, as the component diagram does', () => {
    const { model } = derive(clinicInput(), clinicFacts());
    const puml = generateDeployment(model, { facts: clinicFacts() });
    expect(puml).toContain('<b>Host</b> <size:11><color:#C2410C>(?)</color></size>\\n<size:11><color:#5C6887>kind and platform not stated</color></size>\\n<$wide>" as N1');
    expect(bare(puml)).toContain('frame "Local environment  {F1, F2}"');
    // A fact nothing confirms is marked on the box that rests on it, not in the legend only.
    const doubtful = clinicFacts().map((f) => ({ ...f, basis: 'unknown' as const }));
    expect(bare(generateDeployment(derive(clinicInput(), doubtful).model, { facts: doubtful }))).toContain('{F1 (?), F2 (?)}');
  });

  it('explains only the signs that are in the picture', () => {
    const notes = (puml: string) => Object.fromEntries(legendRows(puml).filter((r) => r.length === 2) as [string, string][]);
    expect(notes(mama().puml)).toMatchObject({ Boxes: 'cube: node · page: artifact · cylinder: stored data', Quantum: 'components that are built and deployed together' });
    expect(notes(mama().puml).Marks).toContain('REL: dependency with that number in the component diagram');
    const none = notes(generateDeployment(derive(clinicInput(), []).model));
    expect(none.Marks).toBeUndefined();
    expect(none.Basis).toBe('(?): unknown, needs Solution Architect confirmation');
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
    // The components of a quantum, one per line.
    expect(bare(line)).toContain('"Quantum Q2\\nCampaign Instance Management\\nData Deletion and Campaign Closure\\nMandator Data Isolation"');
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

  it('checkRendered does not look for the artifact an external node or a client device stands for', () => {
    const { model } = mama();
    const tag = (cls: string, name: string) => `<g class="${cls}" data-qualified-name="${name}" id="x">`;
    const outside = new Set(model.nodes.filter((n) => n.kind === 'external_node' || n.kind === 'client_device').map((n) => n.id));
    const svg = [...['ENV1', ...model.nodes.map((n) => n.id)].map((id) => tag('cluster', id)),
      ...model.deployments.filter((d) => !outside.has(d.nodeId)).map((d) => tag('entity', `ENV1.${d.nodeId}.${d.artifactId}`)), ...model.paths.map(() => '<g class="link">')].join('\n');
    expect(checkRendered(svg, model)).toEqual([]);
  });
});

const JAR = new URL('../../../tools/plantuml.jar', import.meta.url);

describe.skipIf(!existsSync(JAR))('the diagram with the real plantuml.jar', { timeout: 120_000 }, () => {
  it('renders clinic (with a reviewer node) and mama-crm with no render finding', async () => {
    const clinic = await buildDeployment(clinicInput(), clinicFacts(), [edit({ id: 'E1', artifactId: 'A3', newNode: { name: 'Auth host', kind: 'unknown' } })]);
    expect(clinic.svg).toContain('data-qualified-name="ENV1.N2.A3"');
    expect(rules(clinic.findings).filter((r) => r.startsWith('STEP14-RENDER'))).toEqual([]);
    const mama = await buildDeployment(mamaInput(), mamaFacts(), []);
    // The hairlines of the legend are drawn; the transparent spacers that held its rows open are gone.
    expect(mama.svg).toMatch(/<rect [^>]*fill="#D5DCE8"/i);
    expect(mama.svg).not.toContain('<image');
    expect(rules(mama.findings).filter((r) => r.startsWith('STEP14-RENDER'))).toEqual([]);
  });

  it('a PlantUML failure is STEP14-RENDER-FAILED, blocking', async () => {
    const built = await buildDeployment(clinicInput(), clinicFacts(), [], { render: { jarPath: '/nonexistent/plantuml.jar' } });
    expect(built.findings.find((f) => f.ruleId === RULES.RENDER_FAILED)?.severity).toBe('blocking');
    expect(built.svg).toBeUndefined();
    expect(readFileSync(JAR).length).toBeGreaterThan(0);
  });
});
