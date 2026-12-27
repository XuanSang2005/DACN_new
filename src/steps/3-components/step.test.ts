import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnsweredClarification } from '../../contracts/clarification.js';
import { ComponentCandidate, ComponentsOutput } from '../../contracts/components.js';
import { Finding } from '../../contracts/finding.js';
import { SystemInput } from '../../contracts/input.js';
import { ASSUMED_ANSWERS_RULE, ASSUMED_ANSWERS_TITLE, OWN_DATA_RULE } from '../../contracts/glossary.js';
import { WorkflowAnalysis } from '../../contracts/workflows.js';
import { toProviderSchema } from '../../llm/schema.js';
import type { StructuredCall, StructuredResult } from '../../llm/structured.js';
import { buildComponentsSchema, buildResponsibilitiesSchema, type KeptComponent } from './contract.js';
import { normalizeComponent, normalizeComponents, normalizeResponsibilities, normalizeResponsibility } from './normalize.js';
import { buildComponentsMessages, buildResponsibilitiesMessages } from './prompt.js';
import { RULES } from './rules.js';
import { identifyComponents } from './step.js';

const readJson = (path: string): any => JSON.parse(readFileSync(new URL(`../../../cases/${path}`, import.meta.url), 'utf8'));
const clinic = SystemInput.parse(readJson('clinic/input.json'));
const mamaCrm = SystemInput.parse(readJson('mama-crm/input.json'));
const answered: AnsweredClarification[] = readJson('clinic/answers.json').answers;
const analysis = WorkflowAnalysis.parse(readJson('clinic/gold/2-workflows.json').analysis);
const mamaAnalysis = WorkflowAnalysis.parse(readJson('mama-crm/gold/2-workflows.json').analysis);
const EMPTY: WorkflowAnalysis = { operations: [], data: [], rules: [], workflows: [] };

const USAGE = { promptTokens: 100, completionTokens: 40, totalTokens: 140, reasoningTokens: 25, cachedTokens: null };
const requirementsOf = (input: SystemInput) => [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints];
const requirementIds = (input: SystemInput) => requirementsOf(input).map((r) => r.id);
const OPERATION_IDS = analysis.operations.map((o) => o.id);

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

function comp(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: 'Quản lý lịch hẹn', kind: 'component', purpose: 'Điều phối lịch hẹn.', operationIds: ['OP1', 'OP2'], boundaryRationale: 'Cùng vòng đời lịch hẹn.', ...overrides };
}
function resp(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { componentId: 'C1', text: 'Hủy lịch và ghi lịch sử.', requirementIds: ['R2'], basis: 'explicit', ...overrides };
}
const comps = (...records: unknown[]) => ({ components: records });
const resps = (...records: unknown[]) => ({ responsibilities: records });
const SECOND = comp({ name: 'Tra cứu dữ liệu', purpose: 'Cho xem dữ liệu.', operationIds: ['OP3', 'OP4'], boundaryRationale: 'Chỉ đọc.' });
const CLEAN_COMPONENTS = comps(comp(), SECOND);
const CLEAN_RESPONSIBILITIES = resps(resp(), resp({ componentId: 'C2', text: 'Cho xem dữ liệu trong phạm vi quyền.', requirementIds: ['R4'] }));
const CLEAN = [CLEAN_COMPONENTS, CLEAN_RESPONSIBILITIES];

type Script = Array<Record<string, unknown> | 'fail'>;
interface FakeOptions {
  findings?: Finding[];
  writeFiles?: boolean;
  track?: { inFlight: number; max: number };
}

/** Fake callStructured: call n gets script[n] (the last entry repeats); 'fail' is a timeout. */
function fakeLlm(script: Script, options: FakeOptions = {}) {
  const calls: StructuredCall[] = [];
  const callStructured = async (call: StructuredCall): Promise<StructuredResult> => {
    const entry = script[Math.min(calls.length, script.length - 1)]!;
    calls.push(call);
    if (options.track) {
      options.track.inFlight++;
      options.track.max = Math.max(options.track.max, options.track.inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      options.track.inFlight--;
    }
    if (options.writeFiles) {
      mkdirSync(call.artefactDir, { recursive: true });
      writeFileSync(join(call.artefactDir, 'raw.json'), JSON.stringify(entry));
      writeFileSync(join(call.artefactDir, 'request.json'), JSON.stringify({ name: call.name }));
    }
    if (entry === 'fail') {
      return { ok: false, findings: [{ ruleId: 'LLM-TIMEOUT', severity: 'blocking', path: '', message: 'Timed out.' }], usage: USAGE, latencyMs: 5, attempts: 1, cached: false };
    }
    return { ok: true, data: entry, findings: options.findings ?? [], usage: USAGE, latencyMs: 5, attempts: 1, cached: false };
  };
  return { calls, deps: { callStructured } };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'components-'));
});

const byRule = (findings: Finding[], ruleId: string) => findings.filter((f) => f.ruleId === ruleId);
const readOut = (name: string, from = dir) => JSON.parse(readFileSync(join(from, name), 'utf8'));
const run = (script: Script, fakeOptions: FakeOptions = {}) => {
  const fake = fakeLlm(script, fakeOptions);
  return identifyComponents(clinic, analysis, { answered, artefactDir: dir }, fake.deps).then((result) => ({ result, calls: fake.calls }));
};

// ---------------------------------------------------------------------------
describe('contracts/components.ts', () => {
  const candidate = {
    id: 'C1',
    name: 'Quản lý lịch hẹn',
    kind: 'component',
    purpose: 'Điều phối.',
    responsibilities: [{ id: 'C1.R1', text: 'Hủy lịch.', sourceRequirementIds: ['R2'], basis: 'explicit' }],
    boundaryRationale: null,
    operationIds: ['OP1'],
  };

  it('parses a candidate and an output; operationIds may be empty', () => {
    expect(ComponentCandidate.safeParse(candidate).success).toBe(true);
    expect(ComponentCandidate.safeParse({ ...candidate, operationIds: [] }).success).toBe(true);
    expect(ComponentsOutput.safeParse({ components: [candidate] }).success).toBe(true);
  });

  it('rejects a candidate without operationIds and any extra key', () => {
    const { operationIds: _omit, ...without } = candidate;
    expect(ComponentCandidate.safeParse(without).success).toBe(false);
    expect(ComponentCandidate.safeParse({ ...candidate, extra: 1 }).success).toBe(false);
    expect(ComponentsOutput.safeParse({ components: [candidate], extra: 1 }).success).toBe(false);
  });

  it.each(['id', 'name', 'purpose'])('rejects blank %s', (field) => {
    expect(ComponentCandidate.safeParse({ ...candidate, [field]: '' }).success).toBe(false);
    expect(ComponentCandidate.safeParse({ ...candidate, [field]: '  ' }).success).toBe(false);
  });

  it('imports only zod and ./model.js', () => {
    const text = readFileSync(new URL('../../contracts/components.ts', import.meta.url), 'utf8');
    expect([...text.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)].map((m) => m[1]).sort()).toEqual(['./model.js', 'zod']);
  });
});

// ---------------------------------------------------------------------------
describe('contract.ts: schemas sent to the provider', () => {
  describe.each([
    ['clinic', clinic, analysis],
    ['mama-crm', mamaCrm, mamaAnalysis],
  ])('%s', (_name, input, an) => {
    const ids = an.operations.map((o) => o.id);
    const reqIds = requirementIds(input);

    it('components schema', () => {
      const schema: any = toProviderSchema(buildComponentsSchema(ids));
      expect(Object.keys(schema.properties)).toEqual(['components']);
      const record = schema.properties.components.items;
      expect([...record.required].sort()).toEqual(['boundaryRationale', 'kind', 'name', 'operationIds', 'purpose']);
      expect(record.properties.kind.enum).toEqual(['component', 'external_system']);
      expect(record.properties.operationIds.items.enum).toEqual(ids);
      expect(record.properties.boundaryRationale).toEqual({ type: 'string' });
    });

    it('responsibilities schema', () => {
      const schema: any = toProviderSchema(buildResponsibilitiesSchema(['C1', 'C2'], reqIds));
      expect(Object.keys(schema.properties)).toEqual(['responsibilities']);
      const record = schema.properties.responsibilities.items;
      expect([...record.required].sort()).toEqual(['basis', 'componentId', 'requirementIds', 'text']);
      expect(record.properties.componentId.enum).toEqual(['C1', 'C2']);
      expect(record.properties.requirementIds.items.enum).toEqual(reqIds);
      expect(record.properties.basis.enum).toEqual(['explicit', 'inferred', 'unknown']);
    });
  });

  it('mama-crm offers all 51 requirement ids', () => {
    expect(requirementIds(mamaCrm)).toHaveLength(51);
  });

  it('the zod schemas reject values outside the enums and accept empty lists', () => {
    const c = buildComponentsSchema(['OP1']);
    const r = buildResponsibilitiesSchema(['C1'], ['R1']);
    const okComp = { name: 'a', kind: 'component', purpose: 'p', operationIds: [], boundaryRationale: 'b' };
    const okResp = { componentId: 'C1', text: 't', requirementIds: [], basis: 'explicit' };
    expect(c.safeParse({ components: [okComp] }).success).toBe(true);
    expect(c.safeParse({ components: [{ ...okComp, operationIds: ['OP9'] }] }).success).toBe(false);
    expect(r.safeParse({ responsibilities: [okResp] }).success).toBe(true);
    expect(r.safeParse({ responsibilities: [{ ...okResp, basis: 'unknown' }] }).success).toBe(true);
    expect(r.safeParse({ responsibilities: [{ ...okResp, basis: 'maybe' }] }).success).toBe(false);
    expect(r.safeParse({ responsibilities: [{ ...okResp, componentId: 'C9' }] }).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe('prompt.ts', () => {
  const kept: KeptComponent[] = [
    { id: 'C1', name: 'Quản lý lịch hẹn', kind: 'component', purpose: 'Điều phối lịch hẹn.', operationIds: ['OP1', 'OP2'], boundaryRationale: 'Cùng vòng đời lịch hẹn.' },
    { id: 'C2', name: 'Kiểm soát truy cập', kind: 'external_system', purpose: 'Quyết định quyền xem.', operationIds: [], boundaryRationale: null },
  ];
  const lastHeading = (text: string) => text.split('\n').filter((l) => l.startsWith('## ')).at(-1);
  const user = (messages: { role: string; content: string }[]) => messages[1]!.content;

  function expectsWholeInput(text: string, input: SystemInput, an: WorkflowAnalysis) {
    expect(text).toContain(input.title);
    expect(text).toContain(input.context);
    for (const actor of input.actors) expect(text).toContain(actor);
    for (const r of requirementsOf(input)) {
      expect(text).toContain(`[${r.id}]`);
      expect(text).toContain(r.text);
      for (const c of r.acceptance_criteria) expect(text).toContain(c);
    }
    for (const op of an.operations) {
      expect(text).toContain(op.id);
      expect(text).toContain(op.name);
    }
  }

  it('components messages: roles, whole input, answers, analysis, headings in order', () => {
    const messages = buildComponentsMessages(clinic, { answered }, analysis);
    expect(messages.map((m) => m.role)).toEqual(['system', 'user']);
    const text = user(messages);
    expectsWholeInput(text, clinic, analysis);
    for (const [key, value] of Object.entries(clinic.operating_conditions)) {
      expect(text).toContain(key);
      if (value !== null) expect(text).toContain(value);
    }
    expect(text).toContain(answered[0]!.question);
    expect(text).toContain(answered[0]!.answer);
    const dataName = (id: string) => analysis.data.find((d) => d.id === id)!.name;
    const ruleText = (id: string) => analysis.rules.find((r) => r.id === id)!.text;
    for (const op of analysis.operations) {
      for (const actor of op.actors) expect(text).toContain(actor);
      for (const s of op.sources) expect(text).toContain(s.requirementId);
      for (const id of [...op.reads, ...op.writes]) expect(text).toContain(dataName(id));
      for (const id of op.ruleIds) expect(text).toContain(ruleText(id));
    }
    for (const w of analysis.workflows) {
      for (const s of [w.id, w.name, ...w.steps, ...w.conditions, ...w.exceptions]) expect(text).toContain(s);
    }
    for (const d of analysis.data) {
      expect(text).toContain(d.name);
      for (const id of [...d.readBy, ...d.writtenBy]) expect(text).toContain(id);
    }
    const at = ['## Operations', '## Workflows', '## Data'].map((h) => text.indexOf(h));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(text).not.toContain('## Components');
  });

  it('leaves out answers when there are none, shows details and project details when present', () => {
    const without = user(buildComponentsMessages(clinic, { answered: [] }, analysis));
    expect(without).not.toContain(answered[0]!.question);
    expect(without).not.toContain('## Project details');
    const richer = clone(clinic);
    richer.project_details = { external_systems: 'Cổng SMS' };
    richer.functional_requirements[0]!.details = { trigger: 'Khi bệnh nhân bấm hủy' };
    const text = user(buildComponentsMessages(richer, { answered: [] }, analysis));
    expect(text).toContain('## Project details');
    expect(text).toContain('Cổng SMS');
    expect(text).toContain('Khi bệnh nhân bấm hủy');
  });

  it('mama-crm components message holds every requirement text and operation', () => {
    expectsWholeInput(user(buildComponentsMessages(mamaCrm, { answered: [] }, mamaAnalysis)), mamaCrm, mamaAnalysis);
  });

  it('responsibilities message adds the kept components after the data', () => {
    const text = user(buildResponsibilitiesMessages(clinic, { answered }, analysis, kept));
    expectsWholeInput(text, clinic, analysis);
    expect(text).toContain(answered[0]!.answer);
    expect(text.indexOf('## Components')).toBeGreaterThan(text.indexOf('## Data'));
    const section = text.slice(text.indexOf('## Components'));
    for (const c of kept) for (const s of [c.id, c.name, c.kind, c.purpose]) expect(section).toContain(s);
    expect(section).toContain('Cùng vòng đời lịch hẹn.');
    expect(section).toContain(analysis.operations[0]!.name);
    expect(section).toContain('(none)');
    expect(section).toContain('(not provided)');
  });

  it.each([
    ['components', () => buildComponentsMessages(clinic, { answered }, analysis)],
    ['responsibilities', () => buildResponsibilitiesMessages(clinic, { answered }, analysis, kept)],
  ])('%s message ends with the output language section', (_name, build) => {
    const text = user(build());
    expect(lastHeading(text)).toBe('## Output language');
    expect(text.slice(text.lastIndexOf('## Output language'))).toContain(`"${analysis.operations[0]!.name}"`);
  });

  const assumedSlot: AnsweredClarification[] = [{ question: 'Ai tạo slot khám?', requirementIds: ['R1'], answer: 'Nhân viên phòng khám tạo và quản lý slot trong hệ thống.' }];

  it.each([
    ['components', (assumed: AnsweredClarification[]) => buildComponentsMessages(clinic, { answered, assumed }, analysis)],
    ['responsibilities', (assumed: AnsweredClarification[]) => buildResponsibilitiesMessages(clinic, { answered, assumed }, analysis, kept)],
  ])('%s message shows assumed answers in their own section right after the Solution Architect answers, only when there are some', (_name, build) => {
    const text = user(build(assumedSlot));
    const heading = `## ${ASSUMED_ANSWERS_TITLE}`;
    expect(ASSUMED_ANSWERS_TITLE).toBe('Assumed answers (not confirmed by the Solution Architect)');
    const baAt = text.indexOf('## Questions already answered by the Solution Architect');
    const at = text.indexOf(heading);
    expect(baAt).toBeGreaterThan(0);
    expect(at).toBeGreaterThan(baAt);
    expect(text.slice(baAt, at)).not.toContain(assumedSlot[0]!.answer);
    expect(text.slice(baAt + 1).split('\n').find((l) => l.startsWith('## ')) ?? '').toBe(heading);
    expect(text).toContain(`${heading}\n1. [R1] Question: Ai tạo slot khám?\n   Answer: Nhân viên phòng khám tạo và quản lý slot trong hệ thống.`);
    expect(text.indexOf('## Operations')).toBeGreaterThan(at);
    expect(user(build([]))).not.toContain(heading);
  });

  it('system prompts say how to read assumed answers: basis unknown for responsibilities, not stated by the Solution Architect for components', () => {
    const [c] = buildComponentsMessages(clinic, { answered: [] }, analysis);
    expect(c!.content).toContain(ASSUMED_ANSWERS_RULE.plain);
    expect(c!.content).toContain("treat the Solution Architect's answers as part of the input");
    // biking2 benchmark (29/11/2026): purposes stated assumed answers as fact while the responsibilities said unknown.
    expect(c!.content).toContain('Keep details that come only from an assumed answer');
    const [r] = buildResponsibilitiesMessages(clinic, { answered: [] }, analysis, kept);
    expect(r!.content).toContain(ASSUMED_ANSWERS_RULE.basis);
    expect(r!.content).toContain('`unknown`, never `explicit`');
    expect(r!.content).toContain('`explicit`, `inferred` or `unknown`');
  });

  it('the step gives assumed answers to both calls and writes them into input.json', async () => {
    const fake = fakeLlm(CLEAN);
    await identifyComponents(clinic, analysis, { answered, assumed: assumedSlot, artefactDir: dir }, fake.deps);
    for (const c of fake.calls) expect(c.messages[1]!.content).toContain(`## ${ASSUMED_ANSWERS_TITLE}`);
    expect(readOut('input.json')).toEqual({ input: clinic, answered, assumed: assumedSlot, analysis });
  });

  it('system prompts name the fields and forbid invention', () => {
    const [c] = buildComponentsMessages(clinic, { answered: [] }, analysis);
    for (const word of ['`name`', '`kind`', '`purpose`', '`operationIds`', '`boundaryRationale`', '`external_system`', 'Do not invent']) expect(c!.content).toContain(word);
    const [r] = buildResponsibilitiesMessages(clinic, { answered: [] }, analysis, kept);
    for (const word of ['`componentId`', '`text`', '`requirementIds`', '`basis`', '`explicit`', '`inferred`', 'Do not invent']) expect(r!.content).toContain(word);
  });

  it('responsibilities: each owner for its own data, and what a requirement on quality names besides its target', () => {
    const [r] = buildResponsibilitiesMessages(clinic, { answered: [] }, analysis, kept);
    const rules = r!.content.slice(r!.content.indexOf('\nRules:\n')).split('\n');
    // mama-crm runs of 27/12/2026: in 9 of 10 most owners had no duty to delete their own data, and step 7 added up to seven.
    expect(rules).toContain(`- ${OWN_DATA_RULE}`);
    // In 7 of 10 biking2 models no responsibility states the API that NFR-INT-001 asks for: no operation leads to it.
    const quality = rules.find((l) => l.startsWith('- A requirement that states nothing but a quality target')) ?? '';
    for (const phrase of ['gives no responsibility', 'also names a business action', 'an interface the system must offer to other systems', 'states it without the target', 'even when no listed operation covers it']) expect(quality).toContain(phrase);
  });

  it('system prompts name no term of an evaluation case', () => {
    for (const m of [buildComponentsMessages(clinic, { answered: [] }, analysis), buildResponsibilitiesMessages(clinic, { answered: [] }, analysis, kept)]) {
      expect(m[0]!.content).not.toMatch(/campaign|mandator|biker|bicycle|odometer|auditor|clinic|patient|slot|booking|phòng khám|bệnh nhân/iu);
    }
  });
});

// ---------------------------------------------------------------------------
describe('normalize.ts', () => {
  const OPS = ['OP1', 'OP2'];
  const KNOWN = { componentIds: ['C1', 'C2'], requirementIds: ['R1', 'R2', 'FR-001'] };
  const nc = (raw: unknown) => normalizeComponent(raw, OPS) as Record<string, unknown>;
  const nr = (raw: unknown) => normalizeResponsibility(raw, KNOWN) as Record<string, unknown>;

  it('trims string fields', () => {
    const c = nc(comp({ name: ' a ', purpose: ' b ', boundaryRationale: ' c ' }));
    expect([c.name, c.purpose, c.boundaryRationale]).toEqual(['a', 'b', 'c']);
    const r = nr(resp({ text: ' t ', componentId: ' C1 ' }));
    expect([r.text, r.componentId]).toEqual(['t', 'C1']);
  });

  it('a single string list becomes a one-element list; whitespace-only becomes []', () => {
    expect(nc(comp({ operationIds: 'OP1' })).operationIds).toEqual(['OP1']);
    expect(nr(resp({ requirementIds: 'R1' })).requirementIds).toEqual(['R1']);
    expect(nc(comp({ operationIds: '  ' })).operationIds).toEqual([]);
  });

  it('missing and null lists become [] and no field of the other record kind appears', () => {
    const { operationIds: _a, ...noOps } = comp();
    expect(nc(noOps).operationIds).toEqual([]);
    expect(nc(comp({ operationIds: null })).operationIds).toEqual([]);
    expect('requirementIds' in nc(comp())).toBe(false);
    const { requirementIds: _b, ...noReqs } = resp();
    expect(nr(noReqs).requirementIds).toEqual([]);
    expect(nr(resp({ requirementIds: null })).requirementIds).toEqual([]);
    expect('operationIds' in nr(resp())).toBe(false);
  });

  it('removes empty strings and repeats, keeping first occurrence and order', () => {
    expect(nc(comp({ operationIds: ['OP2', '', 'OP1', 'OP2', '  '] })).operationIds).toEqual(['OP2', 'OP1']);
    expect(nc(comp({ operationIds: ['OP1', ' op1 '] })).operationIds).toEqual(['OP1']);
    expect(nr(resp({ requirementIds: ['R2', 'R1', 'R2'] })).requirementIds).toEqual(['R2', 'R1']);
  });

  it('replaces ids by the known spelling and keeps unknown ids trimmed', () => {
    expect(nc(comp({ operationIds: [' op1 ', 'OP1', 'OP9 ', '', 'op2'] })).operationIds).toEqual(['OP1', 'OP9', 'OP2']);
    expect(nr(resp({ componentId: ' c1 ' })).componentId).toBe('C1');
    expect(nr(resp({ requirementIds: ['fr-001'] })).requirementIds).toEqual(['FR-001']);
    expect(normalizeComponent(comp({ operationIds: ['op1'] }), ['op1', 'OP1']) as any).toMatchObject({ operationIds: ['op1'] });
  });

  it('boundaryRationale: empty, blank, missing and null become null; other types pass on', () => {
    expect(nc(comp({ boundaryRationale: '' })).boundaryRationale).toBeNull();
    expect(nc(comp({ boundaryRationale: '   ' })).boundaryRationale).toBeNull();
    expect(nc(comp({ boundaryRationale: null })).boundaryRationale).toBeNull();
    const { boundaryRationale: _x, ...missing } = comp();
    expect(nc(missing).boundaryRationale).toBeNull();
    expect(nc(comp({ boundaryRationale: 5 })).boundaryRationale).toBe(5);
  });

  it.each([' External-System ', 'EXTERNAL SYSTEM'])('kind %j folds to external_system without a mark', (kind) => {
    const c = nc(comp({ kind }));
    expect(c.kind).toBe('external_system');
    expect('replaced' in c).toBe(false);
  });

  it('an unknown kind becomes component and is marked; a non-string kind passes on', () => {
    const c = nc(comp({ kind: ' Service ' }));
    expect(c.kind).toBe('component');
    expect(c.replaced).toEqual({ kind: 'Service' });
    for (const kind of [7, undefined]) {
      const d = nc(comp({ kind }));
      expect(d.kind).toBe(kind);
      expect('replaced' in d).toBe(false);
    }
  });

  it('basis folds; an unknown word becomes unknown with a mark, the literal unknown stays without one', () => {
    expect(nr(resp({ basis: ' Explicit ' })).basis).toBe('explicit');
    expect(nr(resp({ basis: 'INFERRED' })).basis).toBe('inferred');
    expect('replaced' in nr(resp({ basis: 'INFERRED' }))).toBe(false);
    const m = nr(resp({ basis: 'maybe' }));
    expect(m.basis).toBe('unknown');
    expect(m.replaced).toEqual({ basis: 'maybe' });
    const u = nr(resp({ basis: 'unknown' }));
    expect(u.basis).toBe('unknown');
    expect('replaced' in u).toBe(false);
    const n = nr(resp({ basis: 5 }));
    expect(n.basis).toBe(5);
    expect('replaced' in n).toBe(false);
  });

  it('drops a raw replaced key and passes unknown keys on', () => {
    expect('replaced' in nc(comp({ replaced: { kind: 'x' } }))).toBe(false);
    expect(nc(comp({ replaced: { kind: 'x' }, kind: 'Service' })).replaced).toEqual({ kind: 'Service' });
    expect(nc(comp({ extra: 1 })).extra).toBe(1);
    expect(nr(resp({ extra: 1 })).extra).toBe(1);
  });

  it.each([['x'], [null], [undefined], [7], [[]]])('returns %j as the same value without throwing', (value) => {
    expect(normalizeComponent(value, OPS)).toBe(value);
    expect(normalizeResponsibility(value, KNOWN)).toBe(value);
  });

  it('passes on non-string list members and wrongly typed list fields', () => {
    expect(nc(comp({ operationIds: ['OP1', 5, null] })).operationIds).toEqual(['OP1', 5, null]);
    expect(nc(comp({ operationIds: 7 })).operationIds).toBe(7);
    expect(nr(resp({ requirementIds: { a: 1 } })).requirementIds).toEqual({ a: 1 });
  });

  it('does not mutate a deep-frozen record', () => {
    const raw = deepFreeze(comp({ name: ' x ', kind: 'Service' }));
    const before = clone(raw);
    const out = normalizeComponent(raw, OPS);
    expect(raw).toEqual(before);
    expect(out).not.toBe(raw);
    const rawR = deepFreeze(resp({ text: ' x ', basis: 'maybe' }));
    const beforeR = clone(rawR);
    normalizeResponsibility(rawR, KNOWN);
    expect(rawR).toEqual(beforeR);
  });

  it('list normalizers return null without a list and normalize each member', () => {
    expect(normalizeComponents(undefined, OPS)).toBeNull();
    expect(normalizeComponents({ components: 'x' }, OPS)).toBeNull();
    expect(normalizeResponsibilities({}, KNOWN)).toBeNull();
    expect(normalizeResponsibilities({ responsibilities: {} }, KNOWN)).toBeNull();
    expect((normalizeComponents(comps(comp({ name: ' a ' }), 'x'), OPS) as any[])[0].name).toBe('a');
    expect(normalizeComponents(comps(comp(), 'x'), OPS)).toHaveLength(2);
    expect((normalizeResponsibilities(resps(resp({ componentId: 'c2' })), KNOWN) as any[])[0].componentId).toBe('C2');
  });
});

// ---------------------------------------------------------------------------
describe('step: calls and inputs', () => {
  it('makes the two named calls in order with the generated schemas and messages', async () => {
    const { calls } = await run([comps(comp(), SECOND, { bad: true }), CLEAN_RESPONSIBILITIES]);
    expect(calls.map((c) => c.name)).toEqual(['components', 'responsibilities']);
    for (const c of calls) expect(c.step).toBe('3-components');
    expect(toProviderSchema(calls[0]!.schema)).toEqual(toProviderSchema(buildComponentsSchema(['OP1', 'OP2', 'OP3', 'OP4'])));
    expect(toProviderSchema(calls[1]!.schema)).toEqual(toProviderSchema(buildResponsibilitiesSchema(['C1', 'C2'], ['R1', 'R2', 'R3', 'R4', 'R5'])));
    expect(calls[0]!.messages).toEqual(buildComponentsMessages(clinic, { answered }, analysis));
    expect(calls[1]!.messages[1]!.content).toContain('Tra cứu dữ liệu');
    expect(calls[1]!.messages[1]!.content).toContain('Quản lý lịch hẹn');
  });

  it('passes sample, reasoningEffort and useCache only when given', async () => {
    const given = fakeLlm(CLEAN);
    await identifyComponents(clinic, analysis, { answered, artefactDir: dir, sample: 2, reasoningEffort: 'high', useCache: false }, given.deps);
    for (const c of given.calls) expect([c.sample, c.reasoningEffort, c.useCache]).toEqual([2, 'high', false]);
    const none = fakeLlm(CLEAN);
    await identifyComponents(clinic, analysis, { artefactDir: dir }, none.deps);
    for (const c of none.calls) for (const key of ['sample', 'reasoningEffort', 'useCache']) expect(key in c).toBe(false);
  });

  it('calls one after the other', async () => {
    const track = { inFlight: 0, max: 0 };
    await run(CLEAN, { track });
    expect(track.max).toBe(1);
  });

  it('does not mutate frozen arguments', async () => {
    const input = deepFreeze(clone(clinic));
    const an = deepFreeze(clone(analysis));
    const options = deepFreeze({ answered: clone(answered), artefactDir: dir });
    const result = await identifyComponents(input, an, options, fakeLlm(CLEAN).deps);
    expect(result.ok).toBe(true);
    expect(input).toEqual(clinic);
    expect(an).toEqual(analysis);
    expect(options.answered).toEqual(answered);
  });
});

// ---------------------------------------------------------------------------
describe('step: ids and output', () => {
  it('assigns C<n> in kept order, leaving no gap for a dropped record', async () => {
    const { result } = await run([comps(comp(), { name: ' ' }, SECOND), resps()]);
    expect(result.output.components.map((c) => c.id)).toEqual(['C1', 'C2']);
    expect(result.output.components.map((c) => c.name)).toEqual(['Quản lý lịch hẹn', 'Tra cứu dữ liệu']);
  });

  it('assigns <componentId>.R<n> per component in the order kept', async () => {
    const r = (componentId: string, text: string) => resp({ componentId, text, requirementIds: ['R1', 'R2'] });
    const { result } = await run([CLEAN_COMPONENTS, resps(r('C2', 'a'), r('C1', 'b'), r('C2', 'c'), r('C1', 'd'))]);
    const [c1, c2] = result.output.components;
    expect(c1!.responsibilities.map((x) => [x.id, x.text])).toEqual([['C1.R1', 'b'], ['C1.R2', 'd']]);
    expect(c2!.responsibilities.map((x) => [x.id, x.text])).toEqual([['C2.R1', 'a'], ['C2.R2', 'c']]);
  });

  it('keeps operation ids in order, kept requirement ids, rationale string or null; output parses and has no mark', async () => {
    const { result } = await run([comps(comp({ operationIds: ['OP2', 'OP1'], kind: 'Service' }), SECOND), resps(resp({ requirementIds: ['R2', 'R9', 'R1'], basis: 'maybe' }))]);
    const [c1, c2] = result.output.components;
    expect(c1!.operationIds).toEqual(['OP2', 'OP1']);
    expect(c1!.responsibilities[0]).toEqual({ id: 'C1.R1', text: 'Hủy lịch và ghi lịch sử.', sourceRequirementIds: ['R2', 'R1'], basis: 'unknown' });
    expect(c1!.boundaryRationale).toBe('Cùng vòng đời lịch hẹn.');
    expect(c2!.boundaryRationale).toBe('Chỉ đọc.');
    expect(ComponentsOutput.safeParse(result.output).success).toBe(true);
    expect(JSON.stringify(result.output)).not.toContain('replaced');
  });
});

// ---------------------------------------------------------------------------
describe('rules', () => {
  const find = (findings: Finding[], ruleId: string) => byRule(findings, ruleId);

  it('RULES has the fifteen ids', () => {
    const values = Object.values(RULES);
    expect(values).toHaveLength(15);
    for (const v of values) expect(v).toMatch(/^STEP3-[A-Z]+(-[A-Z]+)*$/);
    expect(new Set(values).size).toBe(15);
  });

  describe('STEP3-SCHEMA', () => {
    it('drops bad component records with a warning each and keeps a good neighbour', async () => {
      const { result } = await run([comps(comp({ name: '  ' }), comp({ purpose: 5 }), 'x', comp({ extra: 1 }), comp()), resps()]);
      const f = find(result.findings, RULES.SCHEMA);
      expect(f.map((x) => [x.path, x.severity, 'recordId' in x])).toEqual([
        ['/components/0', 'warning', false],
        ['/components/1', 'warning', false],
        ['/components/2', 'warning', false],
        ['/components/3', 'warning', false],
      ]);
      expect(f[0]!.message).toContain('name');
      expect(f[1]!.message).toContain('purpose');
      expect(result.output.components).toHaveLength(1);
      expect(result.output.components[0]!.id).toBe('C1');
    });

    it('drops a responsibility with blank text', async () => {
      const { result } = await run([CLEAN_COMPONENTS, resps(resp({ text: '  ' }), resp())]);
      const f = find(result.findings, RULES.SCHEMA);
      expect(f).toHaveLength(1);
      expect(f[0]).toMatchObject({ path: '/responsibilities/0', severity: 'warning' });
      expect('recordId' in f[0]!).toBe(false);
      expect(f[0]!.message).toContain('text');
      expect(result.output.components[0]!.responsibilities).toHaveLength(1);
    });

    it('components not a list is blocking and stops after one call', async () => {
      const { result, calls } = await run([{ components: 'x' }]);
      expect(calls).toHaveLength(1);
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]).toMatchObject({ ruleId: RULES.SCHEMA, severity: 'blocking', path: '/components' });
      expect(result.ok).toBe(false);
    });

    it('responsibilities not a list is blocking', async () => {
      const { result } = await run([CLEAN_COMPONENTS, { responsibilities: 'x' }]);
      expect(find(result.findings, RULES.SCHEMA)).toEqual([expect.objectContaining({ severity: 'blocking', path: '/responsibilities' })]);
    });
  });

  it('UNKNOWN-VALUE: kind', async () => {
    const { result } = await run([comps(comp({ kind: 'Service' })), resps()]);
    expect(result.output.components[0]!.kind).toBe('component');
    expect(find(result.findings, RULES.UNKNOWN_VALUE)).toEqual([
      { ruleId: RULES.UNKNOWN_VALUE, severity: 'warning', path: '/components/0/kind', message: expect.stringContaining('Service'), recordId: 'C1' },
    ]);
  });

  it('UNKNOWN-VALUE: basis', async () => {
    const { result } = await run([CLEAN_COMPONENTS, resps(resp({ basis: 'maybe' }))]);
    expect(result.output.components[0]!.responsibilities[0]!.basis).toBe('unknown');
    expect(find(result.findings, RULES.UNKNOWN_VALUE)).toEqual([
      { ruleId: RULES.UNKNOWN_VALUE, severity: 'warning', path: '/responsibilities/0/basis', message: expect.stringContaining('maybe'), recordId: 'C1.R1' },
    ]);
  });

  it('UNKNOWN-OPERATION removes the id and keeps the record', async () => {
    const { result } = await run([comps(comp({ operationIds: ['OP1', 'OP9'] })), resps()]);
    expect(result.output.components[0]!.operationIds).toEqual(['OP1']);
    expect(find(result.findings, RULES.UNKNOWN_OPERATION)).toEqual([
      { ruleId: RULES.UNKNOWN_OPERATION, severity: 'warning', path: '/components/0/operationIds/1', message: expect.stringContaining('OP9'), recordId: 'C1' },
    ]);
  });

  it('SHARED-OPERATION keeps the operation in both components', async () => {
    const { result } = await run([comps(comp(), comp({ name: 'Other', operationIds: ['OP3', 'OP1'] })), resps()]);
    expect(result.output.components.map((c) => c.operationIds)).toEqual([['OP1', 'OP2'], ['OP3', 'OP1']]);
    expect(find(result.findings, RULES.SHARED_OPERATION)).toEqual([
      { ruleId: RULES.SHARED_OPERATION, severity: 'info', path: '/components/1/operationIds/1', message: expect.stringContaining('OP1'), recordId: 'C2' },
    ]);
  });

  it('DUPLICATE-COMPONENT drops the later record with exactly one finding', async () => {
    const dup = comp({ name: '  quản lý  LỊCH hẹn ', operationIds: ['OP9'], boundaryRationale: null });
    const { result } = await run([comps(comp(), dup, SECOND), resps()]);
    const own = result.findings.filter((f) => f.path.startsWith('/components/1'));
    expect(own).toEqual([{ ruleId: RULES.DUPLICATE_COMPONENT, severity: 'info', path: '/components/1', message: expect.any(String) }]);
    expect(result.output.components.map((c) => c.id)).toEqual(['C1', 'C2']);
    expect(result.output.components[1]!.name).toBe('Tra cứu dữ liệu');
  });

  it('a dropped duplicate lists no operation (its operations stay unassigned)', async () => {
    const { result } = await run([comps(comp({ operationIds: ['OP1'] }), comp({ operationIds: ['OP2'] })), resps()]);
    const unassigned = find(result.findings, RULES.UNASSIGNED_OPERATION).map((f) => f.message);
    expect(unassigned.some((m) => m.includes('OP2'))).toBe(true);
  });

  it('NO-RATIONALE', async () => {
    const { result } = await run([comps(comp({ boundaryRationale: '' })), resps()]);
    expect(result.output.components[0]!.boundaryRationale).toBeNull();
    expect(find(result.findings, RULES.NO_RATIONALE)).toEqual([
      { ruleId: RULES.NO_RATIONALE, severity: 'warning', path: '/components/0/boundaryRationale', message: expect.any(String), recordId: 'C1' },
    ]);
  });

  it('NO-OPERATION: empty from the start and after removals', async () => {
    const { result } = await run([comps(comp({ operationIds: [] }), comp({ name: 'B', operationIds: ['OP9'] })), resps()]);
    expect(find(result.findings, RULES.NO_OPERATION).map((f) => [f.path, f.severity, f.recordId])).toEqual([
      ['/components/0/operationIds', 'info', 'C1'],
      ['/components/1/operationIds', 'info', 'C2'],
    ]);
    const order = result.findings.filter((f) => f.path.startsWith('/components/1') && f.ruleId !== RULES.NO_RESPONSIBILITY).map((f) => f.ruleId);
    expect(order).toEqual([RULES.UNKNOWN_OPERATION, RULES.NO_OPERATION]);
  });

  it('UNASSIGNED-OPERATION: one warning per operation in analysis order; none on a full cover', async () => {
    const { result } = await run([comps(comp()), resps()]);
    const f = find(result.findings, RULES.UNASSIGNED_OPERATION);
    expect(f.map((x) => [x.path, x.severity, 'recordId' in x])).toEqual([['/components', 'warning', false], ['/components', 'warning', false]]);
    expect(f[0]!.message).toContain('OP3');
    expect(f[1]!.message).toContain('OP4');
    const { result: full } = await run(CLEAN);
    expect(find(full.findings, RULES.UNASSIGNED_OPERATION)).toEqual([]);
  });

  it.each([[comps()], [comps('x', { name: '' })]])('EMPTY-RESULT: %j', async (answer) => {
    const { result, calls } = await run([answer]);
    expect(calls).toHaveLength(1);
    expect(find(result.findings, RULES.EMPTY_RESULT)).toEqual([expect.objectContaining({ severity: 'blocking', path: '/components' })]);
    expect(find(result.findings, RULES.UNASSIGNED_OPERATION)).toHaveLength(4);
    expect(result.ok).toBe(false);
  });

  it('UNKNOWN-COMPONENT drops the responsibility', async () => {
    const { result } = await run([CLEAN_COMPONENTS, resps(resp({ componentId: 'C9' }), resp())]);
    const f = find(result.findings, RULES.UNKNOWN_COMPONENT);
    expect(f).toEqual([{ ruleId: RULES.UNKNOWN_COMPONENT, severity: 'warning', path: '/responsibilities/0/componentId', message: expect.stringContaining('C9') }]);
    expect(result.output.components[0]!.responsibilities).toHaveLength(1);
  });

  it('UNKNOWN-REQ removes the id and keeps the record', async () => {
    const { result } = await run([CLEAN_COMPONENTS, resps(resp({ requirementIds: ['R2', 'R9'] }))]);
    expect(result.output.components[0]!.responsibilities[0]!.sourceRequirementIds).toEqual(['R2']);
    expect(find(result.findings, RULES.UNKNOWN_REQ)).toEqual([
      { ruleId: RULES.UNKNOWN_REQ, severity: 'warning', path: '/responsibilities/0/requirementIds/1', message: expect.stringContaining('R9'), recordId: 'C1.R1' },
    ]);
  });

  describe('NO-SOURCE', () => {
    it('explicit without a requirement id', async () => {
      const { result } = await run([CLEAN_COMPONENTS, resps(resp({ requirementIds: [] }))]);
      expect(find(result.findings, RULES.NO_SOURCE)).toEqual([
        { ruleId: RULES.NO_SOURCE, severity: 'warning', path: '/responsibilities/0/requirementIds', message: expect.any(String), recordId: 'C1.R1' },
      ]);
    });
    it('none for inferred and for a replaced basis', async () => {
      const { result } = await run([CLEAN_COMPONENTS, resps(resp({ requirementIds: [], basis: 'inferred' }), resp({ text: 'b', requirementIds: [], basis: 'maybe' }))]);
      expect(find(result.findings, RULES.NO_SOURCE)).toEqual([]);
    });
    it('explicit with only an unknown id gives UNKNOWN-REQ then NO-SOURCE', async () => {
      const { result } = await run([CLEAN_COMPONENTS, resps(resp({ requirementIds: ['R9'] }))]);
      expect(result.findings.filter((f) => f.path.startsWith('/responsibilities/0')).map((f) => f.ruleId)).toEqual([RULES.UNKNOWN_REQ, RULES.NO_SOURCE]);
    });
  });

  it('DUPLICATE-RESPONSIBILITY drops the repeat for the same component only', async () => {
    const { result } = await run([CLEAN_COMPONENTS, resps(resp(), resp({ text: '  hủy LỊCH và  ghi lịch sử. ' }), resp({ componentId: 'C2' }))]);
    const own = result.findings.filter((f) => f.path.startsWith('/responsibilities/1'));
    expect(own).toEqual([{ ruleId: RULES.DUPLICATE_RESPONSIBILITY, severity: 'info', path: '/responsibilities/1', message: expect.any(String) }]);
    expect(result.output.components.map((c) => c.responsibilities.length)).toEqual([1, 1]);
  });

  it('NO-RESPONSIBILITY: a kept component without one', async () => {
    const { result } = await run([CLEAN_COMPONENTS, resps(resp())]);
    expect(find(result.findings, RULES.NO_RESPONSIBILITY)).toEqual([
      { ruleId: RULES.NO_RESPONSIBILITY, severity: 'warning', path: '/components/1', message: expect.any(String), recordId: 'C2' },
    ]);
  });

  it('finding order for one component and one responsibility', async () => {
    const first = await run([comps(comp({ kind: 'Svc', operationIds: ['OP1', 'OP9', 'OP8'], boundaryRationale: '' })), resps()]);
    expect(first.result.findings.filter((f) => f.path.startsWith('/components/0') && f.ruleId !== RULES.NO_RESPONSIBILITY).map((f) => f.path)).toEqual([
      '/components/0/operationIds/1',
      '/components/0/operationIds/2',
      '/components/0/kind',
      '/components/0/boundaryRationale',
    ]);
    const second = await run([CLEAN_COMPONENTS, resps(resp({ requirementIds: ['R8', 'R9'], basis: 'maybe' }), resp({ text: 'x', requirementIds: ['R9'] }))]);
    expect(second.result.findings.filter((f) => f.path.startsWith('/responsibilities/0')).map((f) => f.path)).toEqual([
      '/responsibilities/0/requirementIds/0',
      '/responsibilities/0/requirementIds/1',
      '/responsibilities/0/basis',
    ]);
  });

  it('a mixed run stays ok, only uses known rule ids and well-formed findings', async () => {
    const { result } = await run([comps(comp({ kind: 'x', operationIds: ['OP1', 'OP9'] }), 'bad', comp({ name: 'B', operationIds: ['OP1'], boundaryRationale: '' })), resps(resp({ requirementIds: ['R9'], basis: 'q' }), resp({ componentId: 'C7' }))]);
    expect(result.ok).toBe(true);
    expect(result.findings.some((f) => f.severity === 'blocking')).toBe(false);
    expect(result.findings.length).toBeGreaterThan(5);
    for (const f of result.findings) {
      expect(Object.values(RULES)).toContain(f.ruleId);
      expect(Finding.safeParse(f).success).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
describe('step: result and failure paths', () => {
  it('clean run: sums usage, latency and calls', async () => {
    const { result } = await run(CLEAN);
    expect(result.ok).toBe(true);
    expect(result.calls).toBe(2);
    expect(result.latencyMs).toBe(10);
    expect(result.usage).toEqual({ promptTokens: 200, completionTokens: 80, totalTokens: 280, reasoningTokens: 50, cachedTokens: null });
    expect(result.ok).toBe(!result.findings.some((f) => f.severity === 'blocking'));
  });

  it('empty analysis: no call, blocking EMPTY-INPUT', async () => {
    const fake = fakeLlm(CLEAN);
    const result = await identifyComponents(clinic, EMPTY, { artefactDir: dir }, fake.deps);
    expect(fake.calls).toHaveLength(0);
    expect(result.findings).toEqual([{ ruleId: 'STEP3-EMPTY-INPUT', severity: 'blocking', path: '', message: expect.any(String) }]);
    expect(result).toMatchObject({ ok: false, calls: 0, latencyMs: 0, output: { components: [] } });
    expect(result.usage).toEqual({ promptTokens: 0, completionTokens: 0, totalTokens: 0, reasoningTokens: null, cachedTokens: null });
  });

  it('first call fails: wrapper findings only', async () => {
    const { result, calls } = await run(['fail']);
    expect(result.findings.map((f) => f.ruleId)).toEqual(['LLM-TIMEOUT']);
    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({ ok: false, calls: 1, output: { components: [] } });
  });

  it('no component kept: no responsibilities call', async () => {
    const { result, calls } = await run([comps()]);
    expect(calls.map((c) => c.name)).toEqual(['components']);
    expect(byRule(result.findings, RULES.EMPTY_RESULT)).toHaveLength(1);
    expect(result.ok).toBe(false);
  });

  it('second call fails: components returned without responsibilities', async () => {
    const { result } = await run([CLEAN_COMPONENTS, 'fail']);
    expect(result.output.components).toHaveLength(2);
    for (const c of result.output.components) expect(c.responsibilities).toEqual([]);
    expect(byRule(result.findings, 'LLM-TIMEOUT')).toHaveLength(1);
    expect(byRule(result.findings, RULES.NO_RESPONSIBILITY)).toEqual([]);
    expect(result).toMatchObject({ ok: false, calls: 2 });
  });

  it('second call returns no list: blocking SCHEMA and no NO-RESPONSIBILITY', async () => {
    const { result } = await run([CLEAN_COMPONENTS, { responsibilities: 'x' }]);
    expect(result.output.components).toHaveLength(2);
    expect(byRule(result.findings, RULES.SCHEMA)).toEqual([expect.objectContaining({ severity: 'blocking', path: '/responsibilities' })]);
    expect(byRule(result.findings, RULES.NO_RESPONSIBILITY)).toEqual([]);
    expect(result.ok).toBe(false);
  });

  it('non-blocking wrapper findings come first and do not change the flow', async () => {
    const info: Finding = { ruleId: 'LLM-FENCED-JSON', severity: 'info', path: '', message: 'Fenced.' };
    const { result } = await run(CLEAN, { findings: [info] });
    expect(result.findings).toEqual([info, info]);
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('step: artefacts', () => {
  it('clean run writes all four files and a sub-directory per call', async () => {
    const { result, calls } = await run([CLEAN_COMPONENTS, resps(resp({ text: ' Hủy lịch. ', basis: 'maybe' }))], { writeFiles: true });
    expect(calls.map((c) => c.artefactDir)).toEqual([join(dir, 'components'), join(dir, 'responsibilities')]);
    for (const sub of ['components', 'responsibilities']) expect(existsSync(join(dir, sub, 'raw.json'))).toBe(true);
    expect(readOut('input.json')).toEqual({ input: clinic, answered, assumed: [], analysis });
    const normalized = readOut('normalized.json');
    expect(normalized.components).toHaveLength(2);
    expect(normalized.responsibilities).toEqual([{ componentId: 'C1', text: 'Hủy lịch.', requirementIds: ['R2'], basis: 'unknown', replaced: { basis: 'maybe' } }]);
    expect(readOut('output.json')).toEqual({ ...result.output, calls: result.calls });
    expect(readOut('findings.json')).toEqual(result.findings);
  });

  it('normalized.json holds the normalized components, marks included', async () => {
    await run([comps(comp({ name: ' A ', operationIds: ' op1 ', boundaryRationale: '', kind: 'Service' })), resps()]);
    expect(readOut('normalized.json').components).toEqual([{ name: 'A', kind: 'component', purpose: 'Điều phối lịch hẹn.', operationIds: ['OP1'], boundaryRationale: null, replaced: { kind: 'Service' } }]);
  });

  it('creates a nested artefactDir', async () => {
    const nested = join(dir, 'a', 'b');
    await identifyComponents(clinic, analysis, { artefactDir: nested }, fakeLlm(CLEAN).deps);
    expect(existsSync(join(nested, 'output.json'))).toBe(true);
  });

  it.each([
    ['empty analysis', EMPTY, [{}] as Script],
    ['first call fails', analysis, ['fail'] as Script],
    ['components not a list', analysis, [{ components: 1 }] as Script],
    ['no component kept', analysis, [comps()] as Script],
    ['second call fails', analysis, [CLEAN_COMPONENTS, 'fail'] as Script],
    ['responsibilities not a list', analysis, [CLEAN_COMPONENTS, { responsibilities: 1 }] as Script],
  ])('writes all four files when: %s', async (_name, an, script) => {
    const result = await identifyComponents(clinic, an, { artefactDir: dir }, fakeLlm(script).deps);
    expect(readOut('input.json')).toEqual({ input: clinic, answered: [], assumed: [], analysis: an });
    const normalized = readOut('normalized.json');
    expect(Array.isArray(normalized.components)).toBe(true);
    expect(Array.isArray(normalized.responsibilities)).toBe(true);
    expect(readOut('output.json')).toEqual({ ...result.output, calls: result.calls });
    expect(readOut('findings.json')).toEqual(result.findings);
  });
});

// ---------------------------------------------------------------------------
describe('clinic gold fixture', () => {
  const gold = readJson('clinic/gold/3-components.json');
  const model = readJson('clinic/gold/model.json');
  const expectation = readJson('clinic/gold/3-components.expect.json');
  const mamaExpect = readJson('mama-crm/gold/3-components.expect.json');
  const parsed = ComponentsOutput.parse(gold.output);

  it('has a note and parses', () => {
    expect(typeof gold.note).toBe('string');
    expect(gold.note.length).toBeGreaterThan(0);
  });

  it('equals the model components plus operationIds', () => {
    expect(parsed.components.map(({ operationIds: _o, ...rest }) => rest)).toEqual(model.components);
    expect(parsed.components.map((c) => c.operationIds)).toEqual([['OP1', 'OP2'], [], ['OP3', 'OP4']]);
  });

  it('references real operations, assigns all of them, cites real requirements', () => {
    const known = new Set(analysis.operations.map((o) => o.id));
    const assigned = parsed.components.flatMap((c) => c.operationIds);
    for (const id of assigned) expect(known.has(id)).toBe(true);
    for (const id of known) expect(assigned).toContain(id);
    const reqs = new Set(requirementIds(clinic));
    for (const c of parsed.components) for (const r of c.responsibilities) for (const id of r.sourceRequirementIds) expect(reqs.has(id)).toBe(true);
  });

  it('round-trips through the step with no blocking or warning finding', async () => {
    const first = comps(...parsed.components.map(({ name, kind, purpose, operationIds, boundaryRationale }) => ({ name, kind, purpose, operationIds, boundaryRationale })));
    const second = resps(...parsed.components.flatMap((c) => c.responsibilities.map((r) => ({ componentId: c.id, text: r.text, requirementIds: r.sourceRequirementIds, basis: r.basis }))));
    const { result } = await run([first, second]);
    expect(result.output).toEqual(parsed);
    expect(result.ok).toBe(true);
    expect(result.findings.filter((f) => f.severity !== 'info')).toEqual([]);
    expect(result.findings.map((f) => f.ruleId)).toEqual([RULES.NO_OPERATION]);
  });

  it('expectation files hold the thresholds as data', () => {
    expect(Object.keys(expectation).sort()).toEqual(['maxUnassignedOperations', 'minComponents', 'note', 'samples']);
    expect(expectation).toMatchObject({ samples: 3, minComponents: 2, maxUnassignedOperations: 0 });
    expect(expectation.note.length).toBeGreaterThan(0);
    expect(Object.keys(mamaExpect).sort()).toEqual(['maxUnassignedOperations', 'minComponents', 'note']);
    expect(mamaExpect).toMatchObject({ minComponents: 3, maxUnassignedOperations: 0 });
    expect(mamaExpect.note.length).toBeGreaterThan(0);
    expect(parsed.components.length).toBeGreaterThanOrEqual(expectation.minComponents);
  });
});

// ---------------------------------------------------------------------------
describe('directory structure', () => {
  const stepDir = new URL('./', import.meta.url);
  const files = readdirSync(stepDir);
  const ALLOWED = ['contract.ts', 'prompt.ts', 'normalize.ts', 'rules.ts', 'step.ts', 'step.test.ts', 'step.live.test.ts'];
  const specifiers = (text: string) => [...text.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!);

  it('holds exactly the step files', () => {
    expect([...files].sort()).toEqual([...ALLOWED].sort());
    expect(files).not.toContain('.gitkeep');
  });

  it('imports only what the directory rule allows', () => {
    for (const f of files.filter((n) => n.endsWith('.ts'))) {
      for (const s of specifiers(readFileSync(new URL(f, stepDir), 'utf8'))) {
        const ok = s === 'zod' || s.startsWith('node:') || (s === 'vitest' && f.endsWith('.test.ts')) || /^\.\.\/\.\.\/(contracts|core|llm)\//.test(s) || /^\.\/(contract|prompt|normalize|rules|step)\.js$/.test(s);
        expect(ok, `${f} imports ${s}`).toBe(true);
      }
    }
  });

  it('nothing outside the directory but pipeline/ imports it', () => {
    const walk = (url: URL): URL[] =>
      readdirSync(url, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(new URL(`${e.name}/`, url)) : e.name.endsWith('.ts') ? [new URL(e.name, url)] : []));
    const roots = [new URL('../../', import.meta.url), new URL('../../../eval/', import.meta.url)];
    for (const file of roots.flatMap(walk)) {
      if (file.pathname.includes('/steps/3-components/')) continue;
      // pipeline/ is the one place that knows the order of the steps (CLAUDE.md).
      if (file.pathname.includes('/src/pipeline/')) continue;
      for (const s of specifiers(readFileSync(file, 'utf8'))) expect(s, file.pathname).not.toContain('3-components');
    }
  });
});

// ---------------------------------------------------------------------------
describe('QA additions', () => {
  it('normalize: an exact match of a known id wins over a case-insensitive one', () => {
    const c = normalizeComponent(comp({ operationIds: ['op1', 'OP1'] }), ['OP1', 'op1']) as Record<string, unknown>;
    expect(c.operationIds).toEqual(['op1', 'OP1']);
  });

  it('NO-RATIONALE and NO-OPERATION both fire on a component with neither', async () => {
    const { result } = await run([comps(comp({ operationIds: [], boundaryRationale: '' })), resps()]);
    expect(byRule(result.findings, RULES.NO_RATIONALE).map((f) => f.recordId)).toEqual(['C1']);
    expect(byRule(result.findings, RULES.NO_OPERATION).map((f) => f.recordId)).toEqual(['C1']);
  });

  it('usage sums a null token count with a number as the number', async () => {
    const usages = [
      { ...USAGE, reasoningTokens: null, cachedTokens: 7 },
      { ...USAGE, reasoningTokens: 25, cachedTokens: null },
    ];
    let n = 0;
    const callStructured = async (): Promise<StructuredResult> => {
      const entry = CLEAN[n]!;
      return { ok: true, data: entry, findings: [], usage: usages[n++]!, latencyMs: 1, attempts: 1, cached: false };
    };
    const result = await identifyComponents(clinic, analysis, { answered, artefactDir: dir }, { callStructured });
    expect(result.usage.reasoningTokens).toBe(25);
    expect(result.usage.cachedTokens).toBe(7);
  });
});
