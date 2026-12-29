import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BOUNDARY_CRITERIA, TERMS } from '../src/contracts/glossary.js';
import { SystemInput } from '../src/contracts/input.js';
import { toProviderSchema } from '../src/llm/schema.js';
import type { StructuredCall, StructuredResult } from '../src/llm/structured.js';
import { MemoryRunStore } from '../src/store/memory-run-store.js';
import { runOf } from '../src/store/run-store.js';
import { parseArgs, runBaseline } from './baseline.js';
import { readAnswer, RULES } from './baseline-model.js';
import { buildBaselineMessages, buildBaselineSchema } from './baseline-prompt.js';
import { column, toMarkdown } from './compare.js';
import { material } from './judge.js';
import { FACT_KINDS } from './judge-rubric.js';
import { buildTasks } from './judge-units.js';
import { load, toTable } from './pipeline-report.js';

const readJson = (path: string): any => JSON.parse(readFileSync(new URL(`../cases/${path}`, import.meta.url), 'utf8'));
const caseInput = (name: string) => SystemInput.parse(readJson(`${name}/input.json`));
const idsOf = (input: SystemInput) => [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints].map((r) => r.id);

/** The example system of the judge rubric, as an input. */
const requirement = (id: string, text: string, priority: 'must' | null = null) => ({ id, text, priority, acceptance_criteria: [] });
const library = SystemInput.parse({
  title: 'Library', context: 'A library lends copies of books.', actors: ['Member', 'Librarian'],
  functional_requirements: [requirement('L1', 'A copy is on loan to at most one member at a time.'), requirement('L6', 'Book records are imported every night from the national catalogue service.')],
  non_functional_requirements: [requirement('L3', 'Search returns within 1 second with 100 concurrent users.')],
  constraints: [requirement('L4', "The system runs on the library's own server; member data must not leave its network.", 'must'), requirement('L5', 'Staff use the system from a web browser.', 'must')],
  design_preferences: { metric_priorities: ['response_time_p95', 'sustainable_throughput', 'cpu_utilisation', 'scaling_gain'] },
  operating_conditions: { critical_scenarios: null, expected_load: null, peak_load: null, data_volume: null, growth: null, resource_budget: null },
});

describe('the baseline call', () => {
  /** What a grammar compiler has to hold: the lists of records, their fields and the fields with a list of values. */
  const size = (schema: any) => {
    const lists = Object.values<any>(schema.properties);
    const fields = lists.flatMap((l) => Object.values<any>(l.items.properties));
    return { lists: lists.length, fields: fields.length, enums: fields.filter((f) => f.enum ?? f.items?.enum).length, chars: JSON.stringify(schema).length };
  };

  /**
   * The patch call of step 7 in run cmp-opus56-mama-crm-r2, the largest schema a stored run sent and Claude answered. A list or an enum
   * more was refused (PATCH_LISTS and buildPatchSchema in its contract.ts), so the baseline stays below it on every count.
   */
  const COMPILED = { lists: 8, fields: 38, enums: 23, chars: 8515 };

  it('asks for both views in one flat schema, smaller than the largest one Claude is known to compile', () => {
    for (const name of ['clinic', 'biking2', 'mama-crm']) {
      const schema: any = toProviderSchema(buildBaselineSchema(idsOf(caseInput(name))));
      expect(Object.keys(schema.properties)).toEqual(['components', 'responsibilities', 'relationships', 'artifacts', 'facts', 'nodes', 'paths']);
      for (const list of Object.values<any>(schema.properties)) for (const field of Object.values<any>(list.items.properties)) expect(['string', 'array']).toContain(field.type);
      const own = size(schema);
      for (const [count, most] of Object.entries(COMPILED)) expect(own[count as keyof typeof own], `${name} ${count}`).toBeLessThan(most);
    }
  });

  it('ends no record on a free text: Claude may stop a list after its first item when it does', () => {
    const schema: any = toProviderSchema(buildBaselineSchema(['L1']));
    for (const [name, list] of Object.entries<any>(schema.properties)) {
      const last = Object.values<any>(list.items.properties).at(-1);
      expect(last.type === 'array' || last.enum !== undefined, name).toBe(true);
    }
  });

  it('gives the definitions, the boundaries and the fact kinds of the pipeline, and the whole input with its answers', () => {
    for (const name of ['clinic', 'mama-crm', 'biking2']) {
      const input = caseInput(name);
      const [system, user] = buildBaselineMessages(input, [{ question: 'Who may cancel?', requirementIds: [idsOf(input)[0]!], answer: 'Only the owner.' }]).map((m) => m.content) as [string, string];
      for (const term of ['component', 'operation', 'responsibility', 'dependency', 'basis', 'mode', 'qualityNeed'] as const) expect(system).toContain(TERMS[term]);
      expect(system).toContain(BOUNDARY_CRITERIA);
      for (const [kind, text] of Object.entries(FACT_KINDS)) expect(system).toContain(`\`${kind}\`: ${text}`);
      expect(system).toContain('Do not invent business facts, technologies or deployment');
      const words = [input.context, ...input.actors, ...[...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints].flatMap((r) => [r.id, r.text, ...r.acceptance_criteria])];
      expect(words.filter((w) => !user.includes(w))).toEqual([]);
      expect(user).toContain('Question: Who may cancel?\n   Answer: Only the owner.');
      // Step 1's own instruction about the language names fields this answer does not have.
      expect(user).not.toContain('every summary, affects, question');
      expect(user.trimEnd().endsWith('Do not translate.')).toBe(true);
    }
  });

  it('holds nothing the pipeline worked out, and no word of a case in its instructions', () => {
    const texts = (value: unknown): string[] => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(texts) : []);
    for (const name of ['clinic', 'mama-crm']) {
      const input = caseInput(name);
      const given = JSON.stringify(input);
      const results = ['2-workflows', '3-components', '4-mapping', '5-interactions', '6-characteristics'].flatMap((step) => {
        const gold = readJson(`${name}/gold/${step}.json`);
        return texts(gold.output ?? gold.analysis);
      });
      // Names and sentences only: ids and enum values are short words that a prompt may well hold.
      const told = results.filter((t) => t.length > 12 && /\s/.test(t) && !given.includes(t));
      expect(told.length).toBeGreaterThan(50);
      const prompt = buildBaselineMessages(input, []).map((m) => m.content).join('\n');
      expect(told.filter((t) => prompt.includes(t))).toEqual([]);
      expect(prompt).not.toMatch(/assumed answers/i);
    }
    const system = buildBaselineMessages(library, [])[0]!.content;
    expect(system).not.toMatch(/clinic|patient|appointment|phòng khám|bệnh nhân|bicycle|biker|odometer|gallery|campaign|mandator|auditor|eclipse|oracle/i);
    expect(system).not.toMatch(/baseline|pipeline/i);
  });
});

/** An answer with a mistake of every kind in it. */
const messy = {
  components: [
    { name: ' Loans ', purpose: 'Lend copies.', boundaryRationale: '', kind: 'Component' },
    { name: 'loans', purpose: 'Lend copies again.', boundaryRationale: 'Same name.', kind: 'component' },
    { name: 'National catalogue', purpose: 'Supplies book records.', boundaryRationale: 'Outside.', kind: 'External-System' },
    { name: 'Reports', purpose: '  ', boundaryRationale: 'No purpose.', kind: 'component' },
    'not a record',
    { name: 'Catalogue', purpose: 'Keep book records.', boundaryRationale: 'Own data.', kind: 'service' },
  ],
  responsibilities: [
    { component: 'LOANS', text: 'Keep one loan per copy.', requirementIds: ['L1', 'l1', 'L99'], basis: 'Explicit' },
    { component: 'Loans', text: 'keep one loan  per copy.', requirementIds: ['L1'], basis: 'explicit' },
    { component: 'Fines', text: 'Record a fine.', requirementIds: [], basis: 'inferred' },
    { component: 'Catalogue', text: 'Import book records every night.', requirementIds: 'L6', basis: 'certain' },
  ],
  relationships: [
    { from: 'Catalogue', to: 'National catalogue', capability: 'book records', rationale: '', mode: 'batch', requirementIds: ['L6'], basis: 'explicit' },
    { from: 'Catalogue', to: 'national  catalogue', capability: 'the same again', rationale: 'x', mode: 'async', requirementIds: ['L6'], basis: 'explicit' },
    { from: 'Loans', to: 'Loans', capability: 'itself', rationale: 'x', mode: 'sync', requirementIds: ['L1'], basis: 'explicit' },
    { from: 'Loans', to: 'Members', capability: 'members', rationale: 'x', mode: 'sync', requirementIds: ['L1'], basis: 'explicit' },
  ],
  artifacts: [
    { name: 'Library application', kind: 'deployable_unit', components: ['Loans', 'Catalogue', 'Fines'] },
    { name: 'Loans, Members', kind: 'data_store', components: ['Loans'] },
    { name: 'Staff client', kind: 'client_app', components: [] },
    { name: 'National catalogue service', kind: 'external', components: ['National catalogue'] },
  ],
  facts: [
    { key: 'F1', requirementId: 'L4', kind: 'location', appliesTo: 'System', statement: "Runs on the library's own server.", basis: 'explicit' },
    { key: 'F2', requirementId: 'L4', kind: 'data_residency', appliesTo: 'Loans, Members', statement: 'Member data stays in the network.', basis: 'explicit' },
    { key: 'F3', requirementId: 'L5', kind: 'client', appliesTo: 'Staff client', statement: 'Staff use a web browser.', basis: 'explicit' },
    { key: 'F4', requirementId: 'L3', kind: 'load', appliesTo: 'system', statement: '', basis: 'explicit' },
    { key: 'F5', requirementId: 'L99', kind: 'speed', appliesTo: 'Everything', statement: 'Search answers within 1 second.', basis: 'explicit' },
    { key: 'F6', requirementId: 'L3', kind: 'load', appliesTo: 'library application', statement: '100 users search at once.', basis: 'explicit' },
  ],
  nodes: [
    { name: 'Library server', kind: 'physical_host', artifacts: ['Library application', 'Loans, Members'], facts: ['F1', 'F9'], reason: 'L4 names it.', basis: 'explicit' },
    { name: 'Staff browser', kind: 'client_device', artifacts: ['Staff client', 'Library application'], facts: ['F3'], reason: 'Staff use a browser.', basis: 'explicit' },
    { name: 'Catalogue host', kind: 'external_node', artifacts: ['National catalogue service'], facts: [], reason: 'Outside the library.', basis: 'inferred' },
  ],
  paths: [
    { from: 'Staff browser', to: 'Library server', protocol: 'unknown', requirementIds: ['L5'] },
    { from: 'Library server', to: 'Catalogue host', protocol: 'HTTPS', requirementIds: ['L6'] },
    { from: 'Library server', to: 'Library server', protocol: 'unknown', requirementIds: [] },
    { from: 'Library server', to: 'Cloud', protocol: 'unknown', requirementIds: [] },
  ],
};

describe('the records of an answer', () => {
  const { model, deployment, findings } = readAnswer(messy, library);
  const at = (rule: string) => findings.filter((f) => f.ruleId === rule).map((f) => f.path);

  it('keeps every component record it can use and gives it an id; what is wrong with one leaves the others alone', () => {
    expect(model.components.map((c) => [c.id, c.name, c.kind, c.boundaryRationale])).toEqual([
      ['C1', 'Loans', 'component', null], ['C2', 'National catalogue', 'external_system', 'Outside.'], ['C3', 'Catalogue', 'component', 'Own data.'],
    ]);
    expect(model.components.flatMap((c) => c.responsibilities)).toEqual([
      { id: 'C1.R1', text: 'Keep one loan per copy.', sourceRequirementIds: ['L1'], basis: 'explicit' },
      { id: 'C3.R1', text: 'Import book records every night.', sourceRequirementIds: ['L6'], basis: 'unknown' },
    ]);
    expect(model.relationships).toEqual([
      { id: 'REL1', from: 'C3', to: 'C2', capability: 'book records', sourceRequirementIds: ['L6'], basis: 'explicit', mode: 'unknown', rationale: null },
    ]);
  });

  it('writes the deployment records the pipeline has, with the scopes, links and paths that code can work out', () => {
    const m = deployment.model;
    expect(deployment.facts.map((f) => [f.id, f.requirementId, f.kind, f.appliesTo])).toEqual([
      ['F1', 'L4', 'location', 'system'], ['F2', 'L4', 'data_residency', 'D1'], ['F3', 'L5', 'client', 'system'], ['F4', null, 'unknown', 'system'], ['F5', 'L3', 'load', 'Q1'],
    ]);
    expect(m.artifacts.map((a) => [a.id, a.kind, a.manifests, a.dataIds, a.quantumId, a.factIds])).toEqual([
      ['A1', 'deployable_unit', ['C1', 'C3'], [], 'Q1', ['F5']], ['A2', 'data_store', [], ['D1'], 'Q1', []],
      ['A3', 'client_app', [], [], null, ['F3']], ['A4', 'external', ['C2'], [], null, []],
    ]);
    expect(m.nodes.map((n) => [n.id, n.kind, n.origin, n.factIds])).toEqual([['N1', 'physical_host', 'default', ['F1']], ['N2', 'client_device', 'client', ['F3']], ['N3', 'external_node', 'external', []]]);
    expect(m.deployments.map((d) => [d.artifactId, d.nodeId, d.basis])).toEqual([['A1', 'N1', 'explicit'], ['A2', 'N1', 'explicit'], ['A3', 'N2', 'explicit'], ['A4', 'N3', 'inferred']]);
    expect(m.paths).toMatchObject([
      { id: 'P1', fromNodeId: 'N2', toNodeId: 'N1', protocol: 'unknown', protocolSources: [], relationshipIds: [], factIds: ['F3'], crossesBoundary: false },
      { id: 'P2', fromNodeId: 'N1', toNodeId: 'N3', protocol: 'HTTPS', protocolSources: ['L6'], relationshipIds: ['REL1'], crossesBoundary: true },
    ]);
    expect(m.environment).toMatchObject({ id: 'ENV1', factIds: ['F1', 'F2'] });
    expect(deployment.input.quanta).toMatchObject([{ id: 'Q1', componentIds: ['C1', 'C3'], style: 'unknown' }]);
    expect(deployment.input.stores).toEqual([{ id: 'D1', name: 'Loans, Members', componentIds: ['C1'], policy: 'unknown' }]);
  });

  it('puts a fact on the artifacts stage 4.8 puts it on: a backup on the data, sizing on the application, a product on all data', () => {
    const facts = [
      { key: 'F1', requirementId: 'L4', kind: 'availability', appliesTo: 'system', statement: 'Data is recovered from regular backups.', basis: 'explicit' },
      { key: 'F2', requirementId: 'L3', kind: 'load', appliesTo: 'system', statement: '100 users search at once.', basis: 'explicit' },
      { key: 'F3', requirementId: 'L4', kind: 'database_product', appliesTo: 'system', statement: 'PostgreSQL holds the data.', basis: 'explicit' },
      { key: 'F4', requirementId: 'L4', kind: 'load', appliesTo: 'Books', statement: 'A million book records.', basis: 'explicit' },
    ];
    const artifacts = [messy.artifacts[0], { name: 'Loans', kind: 'data_store', components: ['Loans'] }, { name: 'Books', kind: 'data_store', components: ['Catalogue'] }];
    const carried = readAnswer({ ...messy, artifacts, facts }, library).deployment.model.artifacts.map((a) => [a.name, a.factIds]);
    expect(carried).toEqual([['Library application', ['F2']], ['Loans', ['F3', 'F1']], ['Books', ['F3', 'F1', 'F4']]]);
  });

  it('keeps `system` for the whole system, also when an artifact has that name', () => {
    const { deployment: d } = readAnswer({ ...messy, artifacts: [{ name: 'System', kind: 'deployable_unit', components: ['Loans'] }] }, library);
    expect(d.model.artifacts[0]).toMatchObject({ quantumId: 'Q1' });
    expect(d.facts[0]!.appliesTo).toBe('system');
  });

  it('says what it dropped or changed, and where', () => {
    expect(at(RULES.SCHEMA)).toEqual(['/components/3', '/components/4', '/relationships/2', '/facts/3', '/paths/2']);
    expect(at(RULES.DUPLICATE)).toEqual(['/components/1', '/responsibilities/1', '/relationships/1', '/nodes/1/artifacts']);
    expect(at(RULES.UNKNOWN_VALUE)).toEqual(['/components/5/kind', '/responsibilities/3/basis', '/relationships/0/mode', '/facts/4/kind']);
    expect(at(RULES.UNKNOWN_REF)).toEqual([
      '/responsibilities/0/requirementIds', '/responsibilities/2/component', '/relationships/3/to', '/artifacts/0/components', '/facts/4/requirementId', '/facts/4/appliesTo', '/nodes/0/facts', '/paths/3/to',
    ]);
    expect(findings.every((f) => f.message.length > 10)).toBe(true);
  });

  it('reads an answer without its lists as an empty one, never throwing', () => {
    for (const answer of [undefined, null, [], 'text', { components: 'none' }]) {
      const read = readAnswer(answer, library);
      expect(read.model).toEqual({ components: [], relationships: [] });
      expect(read.deployment.model.nodes).toEqual([]);
      expect(read.findings.length).toBe(7);
    }
  });
});

/** A plain answer for clinic, written by hand. */
const clinicAnswer = {
  components: [
    { name: 'Lịch hẹn', purpose: 'Đặt và hủy lịch hẹn theo slot.', boundaryRationale: 'Đặt và hủy cùng đổi trạng thái của slot.', kind: 'component' },
    { name: 'Phạm vi truy cập', purpose: 'Quyết định ai được xem dữ liệu nào.', boundaryRationale: 'Một luật mà mọi thao tác xem phải theo.', kind: 'component' },
  ],
  responsibilities: [
    { component: 'Lịch hẹn', text: 'Xác nhận tối đa một lịch cho một slot.', requirementIds: ['R1'], basis: 'explicit' },
    { component: 'Lịch hẹn', text: 'Giải phóng slot khi hủy lịch.', requirementIds: ['R2'], basis: 'explicit' },
    { component: 'Phạm vi truy cập', text: 'Chặn xem hồ sơ của bệnh nhân khác.', requirementIds: ['R4'], basis: 'explicit' },
  ],
  relationships: [{ from: 'Lịch hẹn', to: 'Phạm vi truy cập', capability: 'quyền trên lịch của chính mình', rationale: 'Bệnh nhân chỉ hủy lịch của mình.', mode: 'sync', requirementIds: ['R2'], basis: 'inferred' }],
  artifacts: [
    { name: 'Ứng dụng phòng khám', kind: 'deployable_unit', components: ['Lịch hẹn', 'Phạm vi truy cập'] },
    { name: 'Lịch hẹn, Hồ sơ', kind: 'data_store', components: ['Lịch hẹn', 'Phạm vi truy cập'] },
  ],
  facts: [
    { key: 'F1', requirementId: 'R5', kind: 'location', appliesTo: 'system', statement: 'App và database chạy local.', basis: 'explicit' },
    { key: 'F2', requirementId: 'R3', kind: 'load', appliesTo: 'system', statement: 'Server p95 không quá 2 giây với 50 người dùng trong 30 phút.', basis: 'explicit' },
    { key: 'F3', requirementId: 'R4', kind: 'none', appliesTo: 'system', statement: 'Không nói về nơi chạy.', basis: 'explicit' },
  ],
  nodes: [{ name: 'Máy local', kind: 'unknown', artifacts: ['Ứng dụng phòng khám', 'Lịch hẹn, Hồ sơ'], facts: ['F1'], reason: 'R5 nói app và database chạy local.', basis: 'inferred' }],
  paths: [],
};

const USAGE = { promptTokens: 6000, completionTokens: 2000, totalTokens: 8000, reasoningTokens: null, cachedTokens: null };
const ATTEMPT = `${JSON.stringify({ attempt: 1, ms: 30_000, promptTokens: 6000, completionTokens: 2000 })}\n`;
const ANSWERS = readJson('clinic/answers.json').answers;
/** The wrapper, without the provider: it writes what the wrapper writes and answers with `data`. */
function fakeLlm(data: unknown, extra: Partial<StructuredResult> = {}) {
  const calls: StructuredCall[] = [];
  const callStructured = async (call: StructuredCall): Promise<StructuredResult> => {
    calls.push(call);
    mkdirSync(call.artefactDir, { recursive: true });
    writeFileSync(`${call.artefactDir}/raw.json`, JSON.stringify({ status: 200, body: 'as sent' }));
    writeFileSync(`${call.artefactDir}/attempts.jsonl`, ATTEMPT);
    return { ok: true, data: data as Record<string, unknown>, findings: [], usage: USAGE, latencyMs: 30_000, attempts: 1, cached: false, ...extra };
  };
  return { calls, callStructured };
}
const CONFIG = { baseUrl: 'http://127.0.0.1:1', apiKey: 'test', model: 'stub', timeoutMs: 1000, maxRetries: 0, reasoningEffort: null, maxOutputTokens: 1000, maxCalls: 1 };
const JAR = new URL('../tools/plantuml.jar', import.meta.url);

describe('a stored baseline', () => {
  const stored = async (data: unknown, extra: Partial<StructuredResult> = {}, draw = false) => {
    const run = runOf(new MemoryRunStore(), 'clinic', '2026-12-29T00-00-00-000Z');
    const llm = fakeLlm(data, extra);
    const ok = await runBaseline(run, readJson('clinic/input.json'), { answers: ANSWERS, sample: 2, useCache: false }, { callStructured: llm.callStructured, config: CONFIG, draw });
    return { run, ok, calls: llm.calls };
  };

  it('is one call that gets room for the whole answer, and says in its summary what it is', async () => {
    const { run, ok, calls } = await stored(clinicAnswer);
    expect(ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ sample: 2, useCache: false, reasoningEffort: 'low' });
    expect(calls[0]!.maxOutputTokens).toBeGreaterThan(32_768);
    expect(calls[0]!.messages[1]!.content).toContain(ANSWERS[0].answer);
    const summary = await run.summary();
    expect(summary).toMatchObject({ case: 'clinic', phase: 'baseline', status: 'done', useCache: false, loop: null, rows: [{ step: 'baseline', ok: true, calls: 1, prompt: 6000, completion: 2000, ms: 30_000 }] });
    expect(await run.json('answers.json')).toEqual({ answers: ANSWERS });
    expect(await run.json('0-input/output.json')).toMatchObject({ title: 'Hệ thống đặt lịch phòng khám' });
    for (const path of ['baseline/input.json', 'baseline/raw.json', 'baseline/output.json', 'baseline/findings.json']) expect(await run.has(path), path).toBe(true);
  });

  it('is read by the judge as any run is, and nothing in a task tells what it is', async () => {
    const { run } = await stored(clinicAnswer);
    const tasks = buildTasks((await material(run))!);
    expect(tasks.map((t) => [t.task, t.units.length])).toEqual([
      ['C1', 4], ['C2', 4], ['C3', 2], ['C4', 2], ['C5', 1], ['C6', 1], ['C7', 2], ['D1', 2], ['D2', 3], ['D3', 2], ['D4', 1], ['D5', 2],
    ]);
    expect(JSON.stringify(tasks)).not.toMatch(/baseline/i);
    const c1 = tasks.find((t) => t.task === 'C1')!;
    expect(c1.units[0]).toEqual({ id: 'C1.R1', record: 'Responsibility C1.R1 of component C1 "Lịch hẹn" (purpose: Đặt và hủy lịch hẹn theo slot.): Xác nhận tối đa một lịch cho một slot.', see: ['requirement:R1'] });
    expect(c1.sources['requirement:R2']).toContain(`Answer: ${ANSWERS[0].answer}`);
    expect(tasks.find((t) => t.task === 'D5')!.units[0]!.record).toContain('artifact A1 "Ứng dụng phòng khám" (kind deployable_unit; quantum Q1; components Lịch hẹn, Phạm vi truy cập');
  });

  it('is read by the metrics and the comparison: its model, its nodes and its one call; no number for the steps it does not have', async () => {
    const { run } = await stored(clinicAnswer);
    const c = column({ label: 'One prompt', runIds: [run.runId], price: { input: 2, output: 10 } }, [await load(run)], null);
    const [m] = c.runs;
    expect(m).toMatchObject({
      questions: null, coverageStep4: null, coverageFinal: null, loop: null, quantum: null, style: null, integration: null,
      model: { components: 2, responsibilities: 3, relationships: 1, unsupportedRelationships: 0, revision: 0 },
      deployment: { facts: 3, nodes: 1, artifacts: 2 },
      calls: { calls: 1, promptTokens: 6000, completionTokens: 2000, seconds: 30 },
    });
    expect(m!.cost.total).toEqual({ calls: 1, cached: 0, tokens: 8000, seconds: 30 });
    const row = (name: string) => toMarkdown('clinic', [c]).split('\n').find((l) => l.startsWith(`| ${name}`))?.split(' | ')[1]?.replace(' |', '');
    expect(row('Components, without')).toBe('2');
    // It has no step 1, 4 or 7, so no number of theirs: not a 0, and not "no gold".
    for (const name of ['4.2 questions', '4.2 gold: must-raise', 'Requirements mapped', 'Issues open when', 'Loop stopped']) expect(row(name), name).toBe('–');
    expect(row('4.8 nodes')).toBe('1');
    expect(toTable([m!])).toMatch(/\| Requirements, final revision[^|]*\| – \|/);
    expect(row('Cost per run')).toBe('$0.03');
    expect(toMarkdown('clinic', [c])).not.toContain('replayed');
    const again = await stored(clinicAnswer, { cached: true, attempts: 0 });
    expect(toMarkdown('clinic', [column({ label: 'x', runIds: [], price: null }, [await load(again.run)], null)])).toContain('replayed');
  });

  it('checks the deployment as stage 4.8 does, without the check on the connectors of 4.7', async () => {
    const { run } = await stored({ ...clinicAnswer, artifacts: [clinicAnswer.artifacts[0]], nodes: [] });
    const rules = (await run.json<{ ruleId: string }[]>('14-deployment/rev-0/findings.json'))!.map((f) => f.ruleId);
    expect(rules).toContain('STEP14-NO-NODES');
    expect(rules).toContain('STEP14-UNPLACED-ARTIFACT');
    const split = await stored({
      ...clinicAnswer,
      nodes: [{ ...clinicAnswer.nodes[0], artifacts: ['Ứng dụng phòng khám'] }, { name: 'Máy dữ liệu', kind: 'unknown', artifacts: ['Lịch hẹn, Hồ sơ'], facts: [], reason: 'x', basis: 'unknown' }],
      paths: [{ from: 'Máy local', to: 'Máy dữ liệu', protocol: 'unknown', requirementIds: [] }],
    });
    expect(await split.run.json('14-deployment/rev-0/model.json')).toMatchObject({ paths: [{ storeIds: ['D1'] }] });
    expect((await split.run.json<{ ruleId: string }[]>('14-deployment/rev-0/findings.json'))!.map((f) => f.ruleId)).not.toContain('STEP14-PATH-WITHOUT-CONNECTOR');
  });

  it('keeps what came back when the call fails or holds no component, and has no model then', async () => {
    const failed = await stored(undefined, { ok: false, findings: [{ ruleId: 'LLM-TRUNCATED', severity: 'blocking', path: '', message: 'Cut at the limit.' }] });
    expect(failed.ok).toBe(false);
    expect(await failed.run.summary()).toMatchObject({ status: 'failed', error: 'Cut at the limit.', rows: [{ ok: false }] });
    expect(await failed.run.has('baseline/raw.json')).toBe(true);
    expect(await failed.run.has('model.json')).toBe(false);
    const empty = await stored({ ...clinicAnswer, components: [] });
    expect(empty.ok).toBe(false);
    expect(await empty.run.has('model.json')).toBe(false);
  });

  it.skipIf(!existsSync(JAR))('is drawn by the renderers of steps 8 and 4.8', { timeout: 60_000 }, async () => {
    const { run } = await stored(clinicAnswer, {}, true);
    expect(await run.text('diagram.svg')).toContain('Phạm vi truy cập');
    expect(await run.json('8-render/findings.json')).toEqual([]);
    const deployment = await run.text('14-deployment/rev-0/deployment.svg');
    for (const words of ['Máy local', 'Quantum Q1', 'Phạm vi truy cập']) expect(deployment).toContain(words);
    const mismatch = (await run.json<{ ruleId: string }[]>('14-deployment/rev-0/findings.json'))!.filter((f) => f.ruleId.includes('RENDER'));
    expect(mismatch).toEqual([]);
  });
});

describe('arguments', () => {
  it('names one run per sample, by the time when no id is given', () => {
    expect(parseArgs(['clinic', '--run', 'cmp-a'])).toEqual({ caseName: 'clinic', runIds: ['cmp-a'], useCache: true });
    expect(parseArgs(['clinic', '--samples', '3', '--run', 'cmp-a', '--fresh'])).toEqual({ caseName: 'clinic', runIds: ['cmp-a-r1', 'cmp-a-r2', 'cmp-a-r3'], useCache: false });
    expect(parseArgs(['clinic'], new Date('2026-12-29T01:02:03.004Z')).runIds).toEqual(['2026-12-29T01-02-03-004Z']);
  });

  it('refuses what makes no sense, and an id that would tell the judge what the run is', () => {
    const wrong: [string[], RegExp][] = [
      [[], /case/], [['../x'], /case/], [['clinic', '--samples', '0'], /samples/], [['clinic', '--samples', 'two'], /samples/], [['clinic', '--run', 'a/b'], /run/],
      [['clinic', '--run', 'baseline-clinic'], /judge/], [['clinic', '--run', 'one-prompt'], /judge/], [['clinic', '--all'], /--all/],
    ];
    for (const [argv, message] of wrong) expect(() => parseArgs(argv), argv.join(' ')).toThrow(message);
  });
});
