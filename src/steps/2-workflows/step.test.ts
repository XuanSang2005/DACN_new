import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnsweredClarification } from '../../contracts/clarification.js';
import type { Finding } from '../../contracts/finding.js';
import { ASSUMED_ANSWERS_RULE, QUALITY_TARGET } from '../../contracts/glossary.js';
import { SystemInput } from '../../contracts/input.js';
import { DataPolicy, DataRecord, OperationRecord, RuleRecord, SourceRef, SYSTEM_ACTOR, WorkflowAnalysis, WorkflowRecord } from '../../contracts/workflows.js';
import { toProviderSchema } from '../../llm/schema.js';
import type { StructuredCall, StructuredResult } from '../../llm/structured.js';
import { buildDataPolicySchema, buildOperationsSchema, buildSourceTable, buildWorkflowsSchema, functionalKeys, type KeptOperation, sourceKey } from './contract.js';
import { normalizeDataPolicies, normalizeDataPolicy, normalizeOperation, normalizeOperations, normalizeWorkflow, normalizeWorkflows } from './normalize.js';
import { buildDataPolicyMessages, buildOperationsMessages, buildWorkflowsMessages, type Described } from './prompt.js';
import { RULES } from './rules.js';
import { analyseWorkflows } from './step.js';

const readJson = (path: string): any => JSON.parse(readFileSync(new URL(`../../../cases/${path}`, import.meta.url), 'utf8'));
const clinic = SystemInput.parse(readJson('clinic/input.json'));
const mamaCrm = SystemInput.parse(readJson('mama-crm/input.json'));
const answers = readJson('clinic/answers.json');
const answered: AnsweredClarification[] = answers.answers;
const gold = readJson('clinic/gold/2-workflows.json');
const clinicExpect = readJson('clinic/gold/2-workflows.expect.json');
const mamaExpect = readJson('mama-crm/gold/2-workflows.expect.json');

const USAGE = { promptTokens: 100, completionTokens: 40, totalTokens: 140, reasoningTokens: 25, cachedTokens: null };
const requirementsOf = (input: SystemInput) => [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints];

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

function op(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: 'Hủy lịch hẹn', actors: ['Bệnh nhân'], sources: ['R2'], reads: ['Lịch hẹn'], writes: ['Lịch hẹn', 'Slot'], rules: ['Hủy lịch giải phóng slot.'], basis: 'explicit', ...overrides };
}
function wf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: 'Hủy lịch', operationIds: ['OP1'], steps: ['Hủy lịch hẹn.'], conditions: [], exceptions: [], sources: ['R2'], ...overrides };
}
const ops = (...records: unknown[]) => ({ operations: records });
const wfs = (...records: unknown[]) => ({ workflows: records });

type Script = Array<Record<string, unknown> | 'fail'>;
interface FakeOptions {
  /** Answer of the operations-nfr call; it does not take a script entry. Default: no operation. */
  nfr?: Record<string, unknown> | 'fail';
  /** Answer of the data-policy call; it does not take a script entry. Default: every offered data id with policy unknown. */
  policy?: Record<string, unknown> | 'fail';
  /** Wrapper findings added to every ok answer. */
  findings?: Finding[];
  writeFiles?: boolean;
  /** Awaits a timer tick; counts calls in flight. */
  track?: { inFlight: number; max: number };
}

/** The data ids the data-policy schema offers. */
const offeredDataIds = (call: StructuredCall): string[] => (toProviderSchema(call.schema) as any).properties.data.items.properties.id.enum;

/**
 * Fake callStructured: the n-th call other than operations-nfr and data-policy gets script[n] (the last entry
 * repeats); operations-nfr gets options.nfr, data-policy options.policy. 'fail' is a timeout.
 */
function fakeLlm(script: Script, options: FakeOptions = {}) {
  const calls: StructuredCall[] = [];
  let scripted = 0;
  const callStructured = async (call: StructuredCall): Promise<StructuredResult> => {
    const entry =
      call.name === 'operations-nfr'
        ? (options.nfr ?? ops())
        : call.name === 'data-policy'
          ? (options.policy ?? { data: offeredDataIds(call).map((id) => ({ id, policy: 'unknown', reason: '' })) })
          : script[Math.min(scripted++, script.length - 1)]!;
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
  dir = mkdtempSync(join(tmpdir(), 'workflows-'));
});

const byRule = (findings: Finding[], ruleId: string) => findings.filter((f) => f.ruleId === ruleId);
const readOut = (name: string, from = dir) => JSON.parse(readFileSync(join(from, name), 'utf8'));
const FIRST_AND_SECOND = [op({ name: 'Xác nhận đặt lịch', sources: ['R1'], reads: ['Slot'], writes: ['Lịch hẹn'], rules: [] }), op()];

// ---------------------------------------------------------------------------
describe('contracts/workflows.ts', () => {
  const source = { requirementId: 'R1', criterionIndex: null };
  const operation = { id: 'OP1', name: 'x', actors: ['a'], sources: [source], reads: ['D1'], writes: [], ruleIds: [], workflowIds: [], basis: 'explicit' };
  const data = { id: 'D1', name: 'Slot', readBy: [], writtenBy: [] };
  const rule = { id: 'BR1', text: 'x', operationIds: [] };
  const workflow = { id: 'W1', name: 'x', operationIds: ['OP1'], steps: [], conditions: [], exceptions: [], sources: [source] };

  it('parses valid records and a whole analysis', () => {
    expect(OperationRecord.safeParse(operation).success).toBe(true);
    expect(DataRecord.safeParse(data).success).toBe(true);
    expect(RuleRecord.safeParse(rule).success).toBe(true);
    expect(WorkflowRecord.safeParse(workflow).success).toBe(true);
    expect(WorkflowAnalysis.safeParse({ operations: [operation], data: [data], rules: [rule], workflows: [workflow] }).success).toBe(true);
    expect(SYSTEM_ACTOR).toBe('system');
  });

  it.each([
    ['OperationRecord id', OperationRecord, operation, 'id'],
    ['OperationRecord name', OperationRecord, operation, 'name'],
    ['DataRecord id', DataRecord, data, 'id'],
    ['DataRecord name', DataRecord, data, 'name'],
    ['RuleRecord id', RuleRecord, rule, 'id'],
    ['RuleRecord text', RuleRecord, rule, 'text'],
    ['WorkflowRecord id', WorkflowRecord, workflow, 'id'],
    ['WorkflowRecord name', WorkflowRecord, workflow, 'name'],
  ])('rejects empty and whitespace-only %s', (_label, schema, valid, field) => {
    expect(schema.safeParse({ ...valid, [field]: '' }).success).toBe(false);
    expect(schema.safeParse({ ...valid, [field]: '   ' }).success).toBe(false);
  });

  it('rejects an extra key', () => {
    expect(OperationRecord.safeParse({ ...operation, extra: 1 }).success).toBe(false);
    expect(WorkflowAnalysis.safeParse({ operations: [], data: [], rules: [], workflows: [], extra: 1 }).success).toBe(false);
  });

  it('SourceRef: criterionIndex is null or a non-negative integer, and required', () => {
    expect(SourceRef.safeParse({ requirementId: 'R1', criterionIndex: null }).success).toBe(true);
    expect(SourceRef.safeParse({ requirementId: 'R1', criterionIndex: 0 }).success).toBe(true);
    expect(SourceRef.safeParse({ requirementId: 'R1', criterionIndex: -1 }).success).toBe(false);
    expect(SourceRef.safeParse({ requirementId: 'R1', criterionIndex: 1.5 }).success).toBe(false);
    expect(SourceRef.safeParse({ requirementId: 'R1' }).success).toBe(false);
  });

  it('basis accepts unknown and rejects another word', () => {
    expect(OperationRecord.safeParse({ ...operation, basis: 'unknown' }).success).toBe(true);
    expect(OperationRecord.safeParse({ ...operation, basis: 'maybe' }).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe('contract.ts', () => {
  it('sourceKey', () => {
    expect(sourceKey('R1', null)).toBe('R1');
    expect(sourceKey('R1', 1)).toBe('R1#2');
  });

  it('buildSourceTable for clinic', () => {
    const table = buildSourceTable(clinic);
    expect(table.keys).toEqual(['R1', 'R1#1', 'R1#2', 'R2', 'R2#1', 'R2#2', 'R3', 'R3#1', 'R3#2', 'R4', 'R4#1', 'R4#2', 'R5', 'R5#1', 'R5#2']);
    expect(table.refs.get('R1#2')).toEqual({ requirementId: 'R1', criterionIndex: 1 });
    expect(table.refs.get('R3')).toEqual({ requirementId: 'R3', criterionIndex: null });
  });

  it('buildSourceTable for mama-crm: 51 requirement ids, no criteria', () => {
    const table = buildSourceTable(mamaCrm);
    expect(table.keys).toEqual(requirementsOf(mamaCrm).map((r) => r.id));
    expect(table.keys).toHaveLength(51);
    for (const ref of table.refs.values()) expect(ref.criterionIndex).toBeNull();
  });

  it('a repeated key appears once and resolves to the first one', () => {
    const input = structuredClone(clinic);
    input.functional_requirements[0]!.id = 'X';
    input.functional_requirements[0]!.acceptance_criteria = ['a'];
    input.functional_requirements[1]!.id = 'X#1';
    const table = buildSourceTable(input);
    expect(table.keys.filter((k) => k === 'X#1')).toHaveLength(1);
    expect(table.refs.get('X#1')).toEqual({ requirementId: 'X', criterionIndex: 0 });
  });

  describe.each([
    ['clinic', clinic],
    ['mama-crm', mamaCrm],
  ])('provider schemas for %s', (_name, input) => {
    const { keys } = buildSourceTable(input);
    it('operations schema', () => {
      const json: any = toProviderSchema(buildOperationsSchema(input.actors, keys));
      expect(Object.keys(json.properties)).toEqual(['operations']);
      const item = json.properties.operations.items;
      expect([...item.required].sort()).toEqual(['actors', 'basis', 'name', 'reads', 'rules', 'sources', 'writes']);
      expect(item.properties.actors.items.enum).toEqual([...input.actors, 'system']);
      expect(item.properties.sources.items.enum).toEqual(keys);
      expect(item.properties.basis.enum).toEqual(['explicit', 'inferred', 'unknown']);
    });
    it('workflows schema', () => {
      const json: any = toProviderSchema(buildWorkflowsSchema(['OP1', 'OP2'], keys));
      expect(Object.keys(json.properties)).toEqual(['workflows']);
      const item = json.properties.workflows.items;
      expect([...item.required].sort()).toEqual(['conditions', 'exceptions', 'name', 'operationIds', 'sources', 'steps']);
      expect(item.properties.operationIds.items.enum).toEqual(['OP1', 'OP2']);
      expect(item.properties.sources.items.enum).toEqual(keys);
    });
  });

  describe('zod schemas validate', () => {
    const { keys } = buildSourceTable(clinic);
    const opsSchema = buildOperationsSchema(clinic.actors, keys);
    const wfSchema = buildWorkflowsSchema(['OP1', 'OP2'], keys);
    it('accepts valid records and empty lists', () => {
      expect(opsSchema.safeParse(ops(op())).success).toBe(true);
      expect(opsSchema.safeParse(ops(op({ actors: ['system'] }))).success).toBe(true);
      expect(opsSchema.safeParse({ operations: [] }).success).toBe(true);
      expect(wfSchema.safeParse(wfs(wf({ operationIds: ['OP1', 'OP2'] }))).success).toBe(true);
      expect(wfSchema.safeParse({ workflows: [] }).success).toBe(true);
    });
    it('accepts basis unknown (an operation resting on an assumed answer)', () => {
      expect(opsSchema.safeParse(ops(op({ basis: 'unknown' }))).success).toBe(true);
    });
    it('rejects values outside the enums', () => {
      expect(opsSchema.safeParse(ops(op({ basis: 'maybe' }))).success).toBe(false);
      expect(opsSchema.safeParse(ops(op({ actors: ['Bác sĩ'] }))).success).toBe(false);
      expect(opsSchema.safeParse(ops(op({ sources: ['R9'] }))).success).toBe(false);
      expect(wfSchema.safeParse(wfs(wf({ operationIds: ['OP9'] }))).success).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------
describe('prompt.ts', () => {
  const batch = ['R1', 'R2'];
  const kept: KeptOperation[] = [
    { id: 'OP1', name: 'Xác nhận đặt lịch', actors: ['Bệnh nhân'], sources: ['R1', 'R1#2'], reads: ['Slot'], writes: ['Lịch hẹn'], rules: ['Tối đa một lịch cho một slot.'], basis: 'explicit' },
    { id: 'OP2', name: 'Hủy lịch hẹn', actors: ['system'], sources: ['R2#1'], reads: ['Lịch hẹn'], writes: ['Lịch sử hủy'], rules: ['Hủy lịch giải phóng slot.'], basis: 'inferred' },
  ];
  const nothing: Described = { operations: [], dataNames: [], ruleTexts: [] };
  const described: Described = { operations: kept, dataNames: ['Slot', 'Lịch hẹn', 'Lịch sử hủy'], ruleTexts: ['Tối đa một lịch cho một slot.', 'Hủy lịch giải phóng slot.'] };
  const baOnly = { answered, assumed: [] };
  const assumedOnly = { answered: [], assumed: answered };
  const none = { answered: [], assumed: [] };
  const user = (messages: { content: string }[]) => messages[1]!.content;
  const sectionOf = (text: string, title: string) => text.split(`## ${title}\n`)[1]!.split('\n\n## ')[0]!;

  function expectWholeInput(text: string, input: SystemInput) {
    expect(text).toContain(input.title);
    expect(text).toContain(input.context);
    for (const actor of input.actors) expect(text).toContain(actor);
    for (const r of requirementsOf(input)) {
      expect(text).toContain(r.id);
      expect(text).toContain(r.text);
      r.acceptance_criteria.forEach((c, i) => expect(text).toContain(`[${sourceKey(r.id, i)}] ${c}`));
    }
    for (const [key, value] of Object.entries(input.operating_conditions)) {
      expect(text).toContain(key);
      if (value !== null) expect(text).toContain(value);
    }
  }

  it('operations message holds the whole clinic input and the answers', () => {
    const messages = buildOperationsMessages(clinic, baOnly, batch, nothing, 'functional');
    expect(messages.map((m) => m.role)).toEqual(['system', 'user']);
    expectWholeInput(user(messages), clinic);
    expect(user(messages)).toContain(answered[0]!.question);
    expect(user(messages)).toContain(answered[0]!.answer);
  });

  it('operations message holds the whole mama-crm input', () => {
    expectWholeInput(user(buildOperationsMessages(mamaCrm, none, ['FR-001'], nothing, 'functional')), mamaCrm);
  });

  it('no answer text and no answer sections without answers', () => {
    const text = user(buildOperationsMessages(clinic, none, batch, nothing, 'functional'));
    expect(text).not.toContain(answered[0]!.answer);
    expect(text).not.toContain(answered[0]!.question);
    expect(text).not.toContain('## Questions already answered by the Solution Architect');
    expect(text).not.toContain('## Assumed answers (not confirmed by the Solution Architect)');
  });

  it('assumed answers: own section right after the Solution Architect answers, same line format', () => {
    const both = { answered, assumed: [{ question: 'Q2?', requirementIds: ['R1', 'R4'], answer: 'A2.' }] };
    for (const text of [user(buildOperationsMessages(clinic, both, batch, nothing, 'functional')), user(buildWorkflowsMessages(clinic, both, kept))]) {
      const titles = text.split('\n').filter((l) => l.startsWith('## '));
      expect(titles.indexOf('## Assumed answers (not confirmed by the Solution Architect)')).toBe(titles.indexOf('## Questions already answered by the Solution Architect') + 1);
      expect(sectionOf(text, 'Assumed answers (not confirmed by the Solution Architect)')).toBe('1. [R1, R4] Question: Q2?\n   Answer: A2.');
      expect(sectionOf(text, 'Questions already answered by the Solution Architect')).toBe(`1. [R2] Question: ${answered[0]!.question}\n   Answer: ${answered[0]!.answer}`);
    }
  });

  it('assumed answers without Solution Architect answers: only the assumed section', () => {
    const text = user(buildOperationsMessages(clinic, assumedOnly, batch, nothing, 'functional'));
    expect(text).not.toContain('## Questions already answered by the Solution Architect');
    expect(sectionOf(text, 'Assumed answers (not confirmed by the Solution Architect)')).toContain(answered[0]!.answer);
  });

  it('batch section is last, one id per line, in order', () => {
    const text = user(buildOperationsMessages(clinic, baOnly, ['R4', 'R1'], nothing, 'functional'));
    const lines = text.split('\n');
    const at = lines.indexOf('## Requirements to describe now');
    expect(at).toBeGreaterThan(0);
    expect(lines.slice(at + 1)).toEqual(['- R4', '- R1']);
    for (const title of ['Operations already described', 'Data already named', 'Rules already worded']) expect(text).not.toContain(`## ${title}`);
  });

  it('lists kept operations, data names and rule texts, in that order, before the batch section', () => {
    const text = user(buildOperationsMessages(clinic, baOnly, ['R3', 'R4', 'R5'], described, 'non-functional'));
    const lines = text.split('\n');
    const at = (title: string) => lines.indexOf(`## ${title}`);
    expect(at('Operations already described')).toBeGreaterThan(0);
    expect(at('Data already named')).toBeGreaterThan(at('Operations already described'));
    expect(at('Rules already worded')).toBeGreaterThan(at('Data already named'));
    expect(at('Requirements to describe now')).toBeGreaterThan(at('Rules already worded'));
    expect(sectionOf(text, 'Operations already described')).toBe('- OP1: Xác nhận đặt lịch\n- OP2: Hủy lịch hẹn');
    expect(sectionOf(text, 'Data already named')).toBe('- Slot\n- Lịch hẹn\n- Lịch sử hủy');
    expect(sectionOf(text, 'Rules already worded')).toBe('- Tối đa một lịch cho một slot.\n- Hủy lịch giải phóng slot.');
  });

  it('workflows message holds the input and every kept operation in full', () => {
    const messages = buildWorkflowsMessages(clinic, baOnly, kept);
    expect(messages.map((m) => m.role)).toEqual(['system', 'user']);
    expectWholeInput(user(messages), clinic);
    expect(user(messages)).toContain(answered[0]!.answer);
    for (const k of kept) {
      for (const text of [k.id, k.name, ...k.actors, ...k.sources, ...k.reads, ...k.writes, ...k.rules]) expect(user(messages)).toContain(text);
    }
  });

  it('workflows message ends by anchoring the output language on the first operation name', () => {
    // Live run of 15/11/2026: mama-crm workflows came back in German although input and operations are English.
    const lines = user(buildWorkflowsMessages(clinic, baOnly, kept)).split('\n');
    const at = lines.indexOf('## Output language');
    expect(at).toBeGreaterThan(lines.indexOf('## Operations'));
    expect(lines.slice(at + 1).join('\n')).toContain(`"${kept[0]!.name}"`);
    expect(lines.slice(at + 1).some((l) => l.startsWith('## '))).toBe(false);
  });

  const systemOf = (messages: { content: string }[]) => messages[0]!.content;
  const line = (messages: { content: string }[], start: string) => systemOf(messages).split('\n').find((l) => l.startsWith(`- ${start}`)) ?? '';

  it('system prompts name the fields, forbid inventing and explain assumed answers', () => {
    for (const scope of ['functional', 'non-functional'] as const) {
      const o = buildOperationsMessages(clinic, none, batch, nothing, scope)[0]!.content;
      for (const word of ['name', 'actors', 'sources', 'reads', 'writes', 'rules', 'basis', 'explicit', 'inferred', 'unknown', 'system', 'Do not invent', 'Data already named', 'Rules already worded', ASSUMED_ANSWERS_RULE.plain]) expect(o).toContain(word);
      // Live runs before 29/11/2026: whether an NFR was cited depended on the batch it fell into.
      expect(o).not.toContain('restricts an operation');
    }
    const w = buildWorkflowsMessages(clinic, none, kept)[0]!.content;
    for (const word of ['operationIds', 'steps', 'conditions', 'exceptions', 'sources', 'Do not invent', ASSUMED_ANSWERS_RULE.plain]) expect(w).toContain(word);
  });

  it('the two operations scopes ask for different things', () => {
    const functional = buildOperationsMessages(clinic, none, batch, nothing, 'functional')[0]!.content;
    const other = buildOperationsMessages(clinic, none, ['R3'], nothing, 'non-functional')[0]!.content;
    expect(functional).not.toBe(other);
    expect(functional).toContain('functional requirements');
    expect(other).toContain('non-functional requirements and constraints');
    expect(other).toContain('Never repeat or restate a listed operation');
  });

  it('an action named next to a quality target gives an operation, in the call that may cite its requirement; an interface does not', () => {
    // mama-crm runs of 27/12/2026: importing scanned documents "within 24 hours" gave no operation in 10 of 10 runs, and handing evidence
    // to an auditor "within 90 minutes" cited its own requirement in 2 of 10: the prompt said such a requirement calls for no operation.
    const other = systemOf(buildOperationsMessages(clinic, none, ['R3'], nothing, 'non-functional'));
    expect(other).toContain(`states nothing but a ${QUALITY_TARGET}`);
    for (const phrase of ['One that also names a business action no listed operation performs', 'described without the target', 'An interface the system must offer to other systems is not an operation']) expect(other).toContain(phrase);
    const functional = systemOf(buildOperationsMessages(clinic, none, batch, nothing, 'functional'));
    expect(functional).toContain('leave an action that only they name to that call');
    expect(functional).not.toContain('also names a business action');
  });

  it('the basis of an operation is that of its action: a detail from an assumed answer does not change it', () => {
    // fix-sonnet56-biking2-r1 marked entering an odometer reading and converting a track file unknown, although FR-002 and FR-003 name them, for a rule or an actor an assumed answer gave.
    const messages = buildOperationsMessages(clinic, none, batch, nothing, 'functional');
    expect(line(messages, '`basis`')).toContain('`unknown` when the operation exists only because of an assumed answer; it then cites the requirement the question was about');
    expect(line(messages, '`basis`')).toContain('its data and its rules do not change the basis');
    expect(systemOf(messages)).not.toContain('or holds a detail');
  });

  it('reads includes the data the rules of the operation depend on', () => {
    expect(line(buildOperationsMessages(clinic, none, batch, nothing, 'functional'), '`reads`')).toContain('including the data its `rules` depend on');
  });

  it('a quality target is neither a condition nor an exception of a workflow', () => {
    // All 10 mama-crm runs of 27/12/2026 listed one, such as "The evidence is made completely accessible within at most 90 minutes".
    expect(line(buildWorkflowsMessages(clinic, none, kept), '`exceptions`')).toContain(`A ${QUALITY_TARGET} is neither a condition nor an exception`);
  });

  it('system prompts name no term of an evaluation case', () => {
    const all = [
      buildOperationsMessages(clinic, none, batch, nothing, 'functional'),
      buildOperationsMessages(clinic, none, ['R3'], nothing, 'non-functional'),
      buildWorkflowsMessages(clinic, none, kept),
      buildDataPolicyMessages(clinic, none, { operations: [], data: [], rules: [] }),
    ];
    for (const m of all) expect(systemOf(m)).not.toMatch(/campaign|mandator|biker|bicycle|odometer|auditor|clinic|patient|slot|booking|phòng khám|bệnh nhân/iu);
  });
});

// ---------------------------------------------------------------------------
describe('normalize.ts', () => {
  const actors = clinic.actors;
  const norm = (raw: unknown) => normalizeOperation(raw, actors) as Record<string, any>;

  it('trims name and list members', () => {
    expect(norm(op({ name: '  Hủy ', reads: ['  Slot '] }))).toMatchObject({ name: 'Hủy', reads: ['Slot'] });
    expect(normalizeWorkflow(wf({ name: ' x ', steps: [' a '] }))).toMatchObject({ name: 'x', steps: ['a'] });
  });
  it('a single string becomes a one-element array; whitespace-only becomes []', () => {
    expect(norm(op({ reads: ' Slot ', rules: '   ' }))).toMatchObject({ reads: ['Slot'], rules: [] });
    expect(normalizeWorkflow(wf({ steps: 'một bước', operationIds: 'OP1' }))).toMatchObject({ steps: ['một bước'], operationIds: ['OP1'] });
  });
  it('missing and null list fields become [], without gaining fields of the other kind', () => {
    const o = norm({ name: 'x', writes: null });
    expect(o).toMatchObject({ actors: [], sources: [], reads: [], writes: [], rules: [] });
    expect(o).not.toHaveProperty('steps');
    expect(o).not.toHaveProperty('operationIds');
    const w = normalizeWorkflow({ name: 'x' }) as Record<string, unknown>;
    expect(w).toMatchObject({ operationIds: [], steps: [], conditions: [], exceptions: [], sources: [] });
    expect(w).not.toHaveProperty('actors');
    expect(w).not.toHaveProperty('rules');
  });
  it('removes empty strings and repeats, keeping first occurrence and order', () => {
    expect(norm(op({ reads: ['b', '', 'a', 'b', ' a '] })).reads).toEqual(['b', 'a']);
    expect(normalizeWorkflow(wf({ sources: ['R2', 'R1', 'R2'] }))).toMatchObject({ sources: ['R2', 'R1'] });
  });
  it('actors: canonical spelling for case and whitespace variants, repeats removed, unknown passed on trimmed', () => {
    expect(norm(op({ actors: ['  bệnh   NHÂN ', 'SYSTEM', 'Bệnh nhân', ' Bác sĩ '] })).actors).toEqual(['Bệnh nhân', 'system', 'Bác sĩ']);
  });
  it('basis folding; a value outside the list is marked as replaced, a chosen unknown is not', () => {
    expect(norm(op({ basis: ' Explicit ' })).basis).toBe('explicit');
    expect(norm(op({ basis: 'INFERRED' })).basis).toBe('inferred');
    expect(norm(op({ basis: ' maybe ' }))).toMatchObject({ basis: 'unknown', replaced: { basis: 'maybe' } });
    expect(norm(op({ basis: 'Unknown' }))).toMatchObject({ basis: 'unknown' });
    expect(norm(op({ basis: 'unknown' }))).not.toHaveProperty('replaced');
    expect(norm(op({ basis: 5 })).basis).toBe(5);
    expect(norm(op({ replaced: { basis: 'x' } }))).not.toHaveProperty('replaced');
  });
  it('anything else is returned unchanged and nothing throws', () => {
    for (const raw of ['x', null, undefined, 7, []]) {
      expect(normalizeOperation(raw, actors)).toBe(raw);
      expect(normalizeWorkflow(raw)).toBe(raw);
    }
  });
  it('non-string members and wrong-typed list fields are passed on', () => {
    expect(norm(op({ reads: [1, ' a '] })).reads).toEqual([1, 'a']);
    expect(norm(op({ reads: 5, rules: { a: 1 } }))).toMatchObject({ reads: 5, rules: { a: 1 } });
  });
  it('passes unknown keys on; accepts a deep-frozen record and leaves it unchanged', () => {
    const raw = deepFreeze(op({ extra: 1, reads: [' a ', ' a '] }));
    const copy = structuredClone(raw);
    expect(norm(raw)).toMatchObject({ extra: 1, reads: ['a'] });
    expect(raw).toEqual(copy);
    const w = deepFreeze(wf());
    expect(normalizeWorkflow(w)).not.toBe(w);
  });
  it('normalizeOperations / normalizeWorkflows', () => {
    expect(normalizeOperations({ operations: 'x' }, actors)).toBeNull();
    expect(normalizeOperations(undefined, actors)).toBeNull();
    expect(normalizeWorkflows({})).toBeNull();
    expect(normalizeOperations({ operations: [op({ name: ' a ' }), 'x'] }, actors)).toMatchObject([{ name: 'a' }, 'x']);
    expect(normalizeWorkflows({ workflows: [wf({ name: ' a ' })] })).toMatchObject([{ name: 'a' }]);
  });
});

// ---------------------------------------------------------------------------
describe('calls', () => {
  const batchOf = (c: StructuredCall) => c.messages[1]!.content.split('## Requirements to describe now\n')[1]!.split('\n').map((l) => l.slice(2));
  const text = (c: StructuredCall) => c.messages[1]!.content;

  it('clinic: operations-1 (R1, R2), operations-nfr (R3, R4, R5), workflows, then data-policy, all with step 2-workflows', async () => {
    const llm = fakeLlm([ops(op()), wfs(wf())]);
    await analyseWorkflows(clinic, { artefactDir: dir, answered }, llm.deps);
    expect(llm.calls.map((c) => c.name)).toEqual(['operations-1', 'operations-nfr', 'workflows', 'data-policy']);
    expect(batchOf(llm.calls[0]!)).toEqual(['R1', 'R2']);
    expect(batchOf(llm.calls[1]!)).toEqual(['R3', 'R4', 'R5']);
    for (const c of llm.calls) expect(c.step).toBe('2-workflows');
    expect(llm.calls[0]!.messages[0]!.content).not.toBe(llm.calls[1]!.messages[0]!.content);
  });

  it('mama-crm: the 19 functional requirements in one batch, the 32 others in one call, workflows, then data-policy', async () => {
    const llm = fakeLlm([ops(op({ name: 'Op 1', sources: ['FR-001'] })), wfs(wf())], { nfr: ops(op({ name: 'Op 2', sources: ['NFR-SEC-002'] })) });
    await analyseWorkflows(mamaCrm, { artefactDir: dir }, llm.deps);
    expect(llm.calls.map((c) => c.name)).toEqual(['operations-1', 'operations-nfr', 'workflows', 'data-policy']);
    expect(batchOf(llm.calls[0]!)).toEqual(mamaCrm.functional_requirements.map((r) => r.id));
    expect(batchOf(llm.calls[1]!)).toEqual([...mamaCrm.non_functional_requirements, ...mamaCrm.constraints].map((r) => r.id));
    expect(batchOf(llm.calls[1]!)).toHaveLength(32);
    expect(text(llm.calls[0]!)).not.toContain('## Operations already described');
    expect(text(llm.calls[1]!)).toContain('- OP1: Op 1');
    for (const n of [0, 1]) for (const r of requirementsOf(mamaCrm)) expect(text(llm.calls[n]!)).toContain(r.text);
    expect(text(llm.calls[2]!)).toContain('[OP2] Op 2');
  });

  it('batchSize splits only the functional requirements: mama-crm at 10 gives 10 + 9, then one call for the rest', async () => {
    const script: Script = [ops(op({ name: 'Op 1', sources: ['FR-001'] })), ops(op({ name: 'Op 2', sources: ['FR-011'] })), wfs(wf())];
    const llm = fakeLlm(script);
    await analyseWorkflows(mamaCrm, { artefactDir: dir, batchSize: 10 }, llm.deps);
    expect(llm.calls.map((c) => c.name)).toEqual(['operations-1', 'operations-2', 'operations-nfr', 'workflows', 'data-policy']);
    const fr = mamaCrm.functional_requirements.map((r) => r.id);
    expect(batchOf(llm.calls[0]!)).toEqual(fr.slice(0, 10));
    expect(batchOf(llm.calls[1]!)).toEqual(fr.slice(10));
    expect(batchOf(llm.calls[2]!)).toHaveLength(32);
    expect(text(llm.calls[2]!)).toContain('- OP1: Op 1\n- OP2: Op 2');
  });

  it('batchSize 1 on clinic gives two functional calls and one non-functional call', async () => {
    const llm = fakeLlm([ops(op()), ops(op({ name: 'B' })), wfs(wf())]);
    await analyseWorkflows(clinic, { artefactDir: dir, batchSize: 1 }, llm.deps);
    expect(llm.calls.map((c) => c.name)).toEqual(['operations-1', 'operations-2', 'operations-nfr', 'workflows', 'data-policy']);
  });

  it('no non-functional call when there is no non-functional requirement or constraint', async () => {
    const input = { ...structuredClone(clinic), non_functional_requirements: [], constraints: [] };
    const llm = fakeLlm([ops(op()), wfs(wf())]);
    await analyseWorkflows(input, { artefactDir: dir }, llm.deps);
    expect(llm.calls.map((c) => c.name)).toEqual(['operations-1', 'workflows', 'data-policy']);
  });

  it('later calls get the data names and rule texts already used, each once', async () => {
    const first = op({ name: 'A', sources: ['R1'], reads: ['Slot'], writes: ['Lịch hẹn', ' slot'], rules: ['Một slot.'] });
    const second = op({ name: 'B', sources: ['R2'], reads: ['LỊCH HẸN'], writes: ['Lịch sử hủy'], rules: ['một  SLOT.', 'Khác.'] });
    const llm = fakeLlm([ops(first), ops(second), wfs(wf())]);
    await analyseWorkflows(clinic, { artefactDir: dir, batchSize: 1 }, llm.deps);
    expect(text(llm.calls[0]!)).not.toContain('## Data already named');
    expect(text(llm.calls[1]!)).toContain('## Data already named\n- Slot\n- Lịch hẹn\n\n');
    expect(text(llm.calls[1]!)).toContain('## Rules already worded\n- Một slot.\n\n');
    expect(text(llm.calls[2]!)).toContain('## Data already named\n- Slot\n- Lịch hẹn\n- Lịch sử hủy\n\n');
    expect(text(llm.calls[2]!)).toContain('## Rules already worded\n- Một slot.\n- Khác.\n\n');
  });

  it('assumed answers reach every call and input.json, apart from the Solution Architect answers', async () => {
    const assumed: AnsweredClarification[] = [{ question: 'Ai xác nhận lịch?', requirementIds: ['R1'], answer: 'Hệ thống tự xác nhận.' }];
    const llm = fakeLlm([ops(op()), wfs(wf())]);
    await analyseWorkflows(clinic, { artefactDir: dir, answered, assumed }, llm.deps);
    for (const c of llm.calls) {
      expect(text(c)).toContain('## Assumed answers (not confirmed by the Solution Architect)\n1. [R1] Question: Ai xác nhận lịch?\n   Answer: Hệ thống tự xác nhận.');
      expect(text(c)).toContain(answered[0]!.answer);
    }
    expect(readOut('input.json')).toEqual({ input: clinic, answered, assumed });
  });

  it('schemas: functional calls offer only functional keys, the non-functional call every key, workflows call the kept ids', async () => {
    const llm = fakeLlm([ops(...FIRST_AND_SECOND), wfs(wf())]);
    await analyseWorkflows(clinic, { artefactDir: dir }, llm.deps);
    const table = buildSourceTable(clinic);
    expect(functionalKeys(clinic, table)).toEqual(['R1', 'R1#1', 'R1#2', 'R2', 'R2#1', 'R2#2']);
    expect(toProviderSchema(llm.calls[0]!.schema)).toEqual(toProviderSchema(buildOperationsSchema(clinic.actors, functionalKeys(clinic, table))));
    expect(toProviderSchema(llm.calls[1]!.schema)).toEqual(toProviderSchema(buildOperationsSchema(clinic.actors, table.keys)));
    expect(toProviderSchema(llm.calls[2]!.schema)).toEqual(toProviderSchema(buildWorkflowsSchema(['OP1', 'OP2'], table.keys)));
    const text = llm.calls[2]!.messages[1]!.content;
    expect(text).toContain('OP1');
    expect(text).toContain('Xác nhận đặt lịch');
    expect(text).toContain('OP2');
    expect(text).toContain('Hủy lịch hẹn');
  });

  it('passes sample, reasoningEffort and useCache only when given', async () => {
    const given = fakeLlm([ops(op()), wfs(wf())]);
    await analyseWorkflows(clinic, { artefactDir: dir, sample: 2, reasoningEffort: 'high', useCache: false }, given.deps);
    for (const c of given.calls) expect(c).toMatchObject({ sample: 2, reasoningEffort: 'high', useCache: false });
    const none = fakeLlm([ops(op()), wfs(wf())]);
    await analyseWorkflows(clinic, { artefactDir: dir }, none.deps);
    for (const c of none.calls) for (const key of ['sample', 'reasoningEffort', 'useCache']) expect(key in c).toBe(false);
  });

  it('calls are strictly sequential', async () => {
    const track = { inFlight: 0, max: 0 };
    const llm = fakeLlm([ops(op()), ops(op({ name: 'B' })), wfs(wf())], { track, nfr: ops(op({ name: 'C' })) });
    await analyseWorkflows(clinic, { artefactDir: dir, batchSize: 1 }, llm.deps);
    expect(llm.calls).toHaveLength(5);
    expect(track.max).toBe(1);
  });

  it.each([0, 1.5, -2])('batchSize %s rejects without a call', async (batchSize) => {
    const llm = fakeLlm([ops(op())]);
    await expect(analyseWorkflows(clinic, { artefactDir: dir, batchSize }, llm.deps)).rejects.toThrow(/batchSize/);
    expect(llm.calls).toHaveLength(0);
  });

  it('does not mutate frozen input, answered, assumed or options', async () => {
    const input = deepFreeze(structuredClone(clinic));
    const frozenAnswers = deepFreeze(structuredClone(answered));
    const options = deepFreeze({ artefactDir: dir, answered: frozenAnswers, assumed: frozenAnswers });
    const llm = fakeLlm([ops(op()), wfs(wf())]);
    const result = await analyseWorkflows(input, options, llm.deps);
    expect(result.ok).toBe(true);
    expect(input).toEqual(clinic);
    expect(frozenAnswers).toEqual(answered);
  });
});

// ---------------------------------------------------------------------------
describe('rules', () => {
  const run = async (script: Script, options: Partial<Parameters<typeof analyseWorkflows>[1]> & { nfr?: FakeOptions['nfr'] } = {}) => {
    const { nfr, ...rest } = options;
    const llm = fakeLlm(script, nfr === undefined ? {} : { nfr });
    const result = await analyseWorkflows(clinic, { artefactDir: dir, ...rest }, llm.deps);
    return { ...result, llm };
  };
  const covering = [op({ sources: ['R1'] }), op({ name: 'Xem hồ sơ', sources: ['R2'] })];

  it('RULES: sixteen ids of the form STEP2-NAME', () => {
    const values = Object.values(RULES);
    expect(values).toHaveLength(16);
    for (const v of values) expect(v).toMatch(/^STEP2-[A-Z]+(-[A-Z]+)*$/);
  });

  it('SCHEMA record: dropped with a warning, neighbours kept', async () => {
    const r = await run([ops(op({ name: '' }), op({ name: 'Tốt', sources: ['R1', 'R2'] }), op({ basis: 7 }), 'text', { name: 'x', foo: 1 }), wfs(wf())]);
    expect(r.output.operations.map((o) => o.name)).toEqual(['Tốt']);
    const f = byRule(r.findings, RULES.SCHEMA);
    expect(f.map((x) => x.path)).toEqual(['/operations/0', '/operations/2', '/operations/3', '/operations/4']);
    for (const x of f) {
      expect(x.severity).toBe('warning');
      expect(x.recordId).toBeUndefined();
    }
    expect(f[0]!.message).toContain('name');
    expect(f[1]!.message).toContain('basis');
    expect(r.ok).toBe(true);
  });

  it('SCHEMA workflow record: dropped with a warning', async () => {
    const r = await run([ops(...covering), wfs(wf({ name: '' }), wf({ name: 'Tốt' }))]);
    expect(r.output.workflows.map((w) => w.name)).toEqual(['Tốt']);
    const f = byRule(r.findings, RULES.SCHEMA);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ path: '/workflows/0', severity: 'warning' });
    expect(f[0]!.message).toContain('name');
    expect(f[0]!.recordId).toBeUndefined();
  });

  it('SCHEMA list: operations not an array is blocking and aborts', async () => {
    const r = await run([{ operations: 'nothing' }]);
    expect(r.ok).toBe(false);
    expect(r.calls).toBe(1);
    expect(r.findings).toEqual([{ ruleId: RULES.SCHEMA, severity: 'blocking', path: '/operations', message: expect.any(String) }]);
  });

  it('SCHEMA list: workflows not an array is blocking, operations stay', async () => {
    const r = await run([ops(...covering), { workflows: 'nothing' }]);
    expect(r.ok).toBe(false);
    const f = byRule(r.findings, RULES.SCHEMA);
    expect(f).toEqual([{ ruleId: RULES.SCHEMA, severity: 'blocking', path: '/workflows', message: expect.any(String) }]);
    expect(r.output.operations).toHaveLength(2);
    expect(r.output.workflows).toEqual([]);
    expect(byRule(r.findings, RULES.ORPHAN_OPERATION)).toEqual([]);
  });

  it('UNKNOWN-VALUE: basis outside the list is kept as unknown', async () => {
    const r = await run([ops(op({ basis: 'maybe' }), ...covering.slice(1)), wfs(wf())]);
    expect(r.output.operations[0]!.basis).toBe('unknown');
    expect(byRule(r.findings, RULES.UNKNOWN_VALUE)).toEqual([{ ruleId: RULES.UNKNOWN_VALUE, severity: 'warning', path: '/operations/0/basis', message: expect.any(String), recordId: 'OP1' }]);
    expect(byRule(r.findings, RULES.UNKNOWN_VALUE)[0]!.message).toContain('maybe');
    expect(readOut('normalized.json').operations[0]).toMatchObject({ basis: 'unknown', replaced: { basis: 'maybe' } });
  });

  it('basis unknown chosen by the LLM (assumed answer) is kept without a finding', async () => {
    const r = await run([ops(op({ basis: 'unknown' }), ...covering.slice(1)), wfs(wf())]);
    expect(r.output.operations[0]!.basis).toBe('unknown');
    expect(byRule(r.findings, RULES.UNKNOWN_VALUE)).toEqual([]);
    expect(r.findings.filter((f) => f.recordId === 'OP1' && f.ruleId !== RULES.ORPHAN_OPERATION)).toEqual([]);
  });

  it('UNKNOWN-ACTOR: removed, record kept', async () => {
    const r = await run([ops(op({ actors: ['Bệnh nhân', 'Bác sĩ'] })), wfs(wf())]);
    expect(r.output.operations[0]!.actors).toEqual(['Bệnh nhân']);
    const f = byRule(r.findings, RULES.UNKNOWN_ACTOR);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ path: '/operations/0/actors/1', severity: 'warning', recordId: 'OP1' });
    expect(f[0]!.message).toContain('Bác sĩ');
  });

  it('UNKNOWN-SOURCE: removed from an operation and from a workflow', async () => {
    const r = await run([ops(op({ sources: ['R2', 'R9#1'] })), wfs(wf({ sources: ['R2', 'R9#1'] }))]);
    expect(r.output.operations[0]!.sources).toEqual([{ requirementId: 'R2', criterionIndex: null }]);
    expect(r.output.workflows[0]!.sources).toEqual([{ requirementId: 'R2', criterionIndex: null }]);
    const f = byRule(r.findings, RULES.UNKNOWN_SOURCE);
    expect(f.map((x) => [x.path, x.recordId, x.severity])).toEqual([
      ['/operations/0/sources/1', 'OP1', 'warning'],
      ['/workflows/0/sources/1', 'W1', 'warning'],
    ]);
    for (const x of f) expect(x.message).toContain('R9#1');
  });

  it('UNKNOWN-SOURCE: a non-functional key in a functional call is removed; the non-functional call may cite every key', async () => {
    const r = await run([ops(op({ sources: ['R2', 'R3', 'R5#1'] })), wfs(wf())], { nfr: ops(op({ name: 'Xem hồ sơ', sources: ['R4', 'R4#1', 'R1'] })) });
    expect(r.output.operations[0]!.sources).toEqual([{ requirementId: 'R2', criterionIndex: null }]);
    expect(r.output.operations[1]!.sources.map((s) => s.requirementId)).toEqual(['R4', 'R4', 'R1']);
    expect(byRule(r.findings, RULES.UNKNOWN_SOURCE).map((x) => [x.path, x.recordId])).toEqual([
      ['/operations/0/sources/1', 'OP1'],
      ['/operations/0/sources/2', 'OP1'],
    ]);
  });

  it('UNKNOWN-OPERATION: removed from the workflow', async () => {
    const r = await run([ops(op()), wfs(wf({ operationIds: ['OP1', 'OP9'] }))]);
    expect(r.output.workflows[0]!.operationIds).toEqual(['OP1']);
    const f = byRule(r.findings, RULES.UNKNOWN_OPERATION);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ path: '/workflows/0/operationIds/1', severity: 'warning', recordId: 'W1' });
    expect(f[0]!.message).toContain('OP9');
  });

  it('NO-ACTOR: empty and all-unknown actors', async () => {
    const r = await run([ops(op({ actors: [] }), op({ name: 'B', actors: ['Bác sĩ'] })), wfs(wf())]);
    expect(r.output.operations.map((o) => o.actors)).toEqual([[], []]);
    expect(byRule(r.findings, RULES.NO_ACTOR).map((x) => [x.path, x.recordId, x.severity])).toEqual([
      ['/operations/0/actors', 'OP1', 'warning'],
      ['/operations/1/actors', 'OP2', 'warning'],
    ]);
  });

  it('NO-SOURCE: operation and workflow', async () => {
    const r = await run([ops(op({ sources: [] }), op({ name: 'B', sources: ['R9'] })), wfs(wf({ sources: [] }))]);
    expect(r.output.operations).toHaveLength(2);
    expect(r.output.workflows).toHaveLength(1);
    expect(byRule(r.findings, RULES.NO_SOURCE).map((x) => [x.path, x.recordId, x.severity])).toEqual([
      ['/operations/0/sources', 'OP1', 'warning'],
      ['/operations/1/sources', 'OP2', 'warning'],
      ['/workflows/0/sources', 'W1', 'warning'],
    ]);
  });

  it('DUPLICATE-OPERATION: in one call; the dropped record leaves exactly one finding', async () => {
    const r = await run([ops(op(), op({ name: '  hủy  LỊCH hẹn ', actors: ['Bác sĩ'], sources: [] }), op({ name: 'Khác' })), wfs(wf())]);
    expect(r.output.operations.map((o) => o.id)).toEqual(['OP1', 'OP2']);
    expect(r.output.operations.map((o) => o.name)).toEqual(['Hủy lịch hẹn', 'Khác']);
    const dup = r.findings.filter((f) => f.path === '/operations/1' || f.path.startsWith('/operations/1/'));
    expect(dup).toEqual([{ ruleId: RULES.DUPLICATE_OPERATION, severity: 'info', path: '/operations/1', message: expect.any(String) }]);
  });

  it('DUPLICATE-OPERATION: across batches and in the non-functional call, global index in the path', async () => {
    const r = await run([ops(op()), ops(op({ name: 'HỦY lịch hẹn' })), wfs(wf())], { batchSize: 1, nfr: ops(op({ name: 'C', sources: ['R4'] }), op({ name: 'hủy lịch HẸN', sources: ['R4'] })) });
    expect(r.output.operations.map((o) => o.id)).toEqual(['OP1', 'OP2']);
    expect(r.output.operations.map((o) => o.name)).toEqual(['Hủy lịch hẹn', 'C']);
    expect(byRule(r.findings, RULES.DUPLICATE_OPERATION).map((f) => f.path)).toEqual(['/operations/1', '/operations/3']);
  });

  it('DUPLICATE-WORKFLOW', async () => {
    const r = await run([ops(...covering), wfs(wf(), wf({ name: ' HỦY   lịch ', operationIds: ['OP9'] }), wf({ name: 'Khác' }))]);
    expect(r.output.workflows.map((w) => w.id)).toEqual(['W1', 'W2']);
    const f = r.findings.filter((x) => x.path.startsWith('/workflows/1'));
    expect(f).toEqual([{ ruleId: RULES.DUPLICATE_WORKFLOW, severity: 'info', path: '/workflows/1', message: expect.any(String) }]);
  });

  it('EMPTY-WORKFLOW: after UNKNOWN-OPERATION', async () => {
    const r = await run([ops(op()), wfs(wf({ operationIds: ['OP9'] }))]);
    expect(r.output.workflows[0]!.operationIds).toEqual([]);
    const f = r.findings.filter((x) => x.path.startsWith('/workflows/0'));
    expect(f.map((x) => x.ruleId)).toEqual([RULES.UNKNOWN_OPERATION, RULES.EMPTY_WORKFLOW]);
    expect(f[1]).toMatchObject({ path: '/workflows/0/operationIds', severity: 'warning', recordId: 'W1' });
  });

  it('ORPHAN-OPERATION', async () => {
    const r = await run([ops(...covering), wfs(wf())]);
    expect(byRule(r.findings, RULES.ORPHAN_OPERATION)).toEqual([{ ruleId: RULES.ORPHAN_OPERATION, severity: 'info', path: '/operations/1', message: expect.any(String), recordId: 'OP2' }]);
    expect(r.output.operations[1]!.workflowIds).toEqual([]);
  });

  it('UNCOVERED-REQUIREMENT: one finding per uncited functional requirement', async () => {
    const r = await run([ops(op({ sources: ['R1#1'] })), wfs(wf())]);
    const f = byRule(r.findings, RULES.UNCOVERED_REQUIREMENT);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'warning', path: '/operations' });
    expect(f[0]!.recordId).toBeUndefined();
    expect(f[0]!.message).toContain('R2');
    const ok = await run([ops(op({ sources: ['R1'] }), op({ name: 'B', sources: ['R2#2'] })), wfs(wf())]);
    expect(byRule(ok.findings, RULES.UNCOVERED_REQUIREMENT)).toEqual([]);
  });

  it('EMPTY-RESULT: no operation kept', async () => {
    for (const operations of [[], [op({ name: '' }), 'x']]) {
      const llm = fakeLlm([{ operations }]);
      const r = await analyseWorkflows(clinic, { artefactDir: dir }, llm.deps);
      expect(r.ok).toBe(false);
      expect(llm.calls.map((c) => c.name)).toEqual(['operations-1', 'operations-nfr']);
      const f = byRule(r.findings, RULES.EMPTY_RESULT);
      expect(f).toEqual([{ ruleId: RULES.EMPTY_RESULT, severity: 'blocking', path: '/operations', message: expect.any(String) }]);
      expect(byRule(r.findings, RULES.UNCOVERED_REQUIREMENT)).toHaveLength(2);
      expect(r.output).toEqual({ operations: [], data: [], rules: [], workflows: [] });
    }
  });

  it('QA: findings of one kept operation and of one workflow come in the specified order', async () => {
    const r = await run([ops(op({ basis: 'maybe', actors: ['Z', 'Y'], sources: ['Q', 'P'] })), wfs(wf({ operationIds: ['OP9', 'OP1', 'OP8'], sources: ['Q'] }))]);
    const own = r.findings.filter((f) => f.recordId === 'OP1' && f.ruleId !== RULES.ORPHAN_OPERATION);
    expect(own.map((f) => f.path)).toEqual(['/operations/0/actors/0', '/operations/0/actors/1', '/operations/0/sources/0', '/operations/0/sources/1', '/operations/0/basis', '/operations/0/actors', '/operations/0/sources']);
    expect(own.map((f) => f.ruleId)).toEqual([RULES.UNKNOWN_ACTOR, RULES.UNKNOWN_ACTOR, RULES.UNKNOWN_SOURCE, RULES.UNKNOWN_SOURCE, RULES.UNKNOWN_VALUE, RULES.NO_ACTOR, RULES.NO_SOURCE]);
    const w = r.findings.filter((f) => f.recordId === 'W1');
    expect(w.map((f) => f.path)).toEqual(['/workflows/0/operationIds/0', '/workflows/0/operationIds/2', '/workflows/0/sources/0', '/workflows/0/sources']);
    expect(w.map((f) => f.ruleId)).toEqual([RULES.UNKNOWN_OPERATION, RULES.UNKNOWN_OPERATION, RULES.UNKNOWN_SOURCE, RULES.NO_SOURCE]);
  });

  it('QA: ORPHAN path uses the global index across calls and a dropped record; set-level order is ORPHAN then UNCOVERED', async () => {
    const r = await run([ops(op({ sources: ['R1'] })), wfs(wf())], { nfr: ops('junk', op({ name: 'Khác', sources: ['R1'] })) });
    const orphan = byRule(r.findings, RULES.ORPHAN_OPERATION);
    expect(orphan).toHaveLength(1);
    expect(orphan[0]).toMatchObject({ path: '/operations/2', recordId: 'OP2' });
    const last = r.findings.slice(-2).map((f) => f.ruleId);
    expect(last).toEqual([RULES.ORPHAN_OPERATION, RULES.UNCOVERED_REQUIREMENT]);
  });

  it('mixed run: no blocking finding, only known rule ids', async () => {
    const r = await run([ops(op({ basis: 'x', actors: ['Z'], sources: ['Q'] }), 'junk', op({ name: ' hủy LỊCH hẹn' }), op({ name: 'Khác', sources: ['R1', 'R2'] })), wfs(wf({ operationIds: ['OP1', 'OP7'], sources: [] }), 5)]);
    expect(r.ok).toBe(true);
    expect(r.findings.some((f) => f.severity === 'blocking')).toBe(false);
    const known = new Set<string>(Object.values(RULES));
    for (const f of r.findings) expect(known.has(f.ruleId)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('data policy', () => {
  // Two operations over three data items: Slot (D1), Lịch hẹn (D2), Lịch sử hủy (D3).
  const twoOps = ops(
    op({ name: 'Xác nhận đặt lịch', sources: ['R1'], reads: ['Slot'], writes: ['Lịch hẹn'], rules: ['Tối đa một lịch được xác nhận cho một slot.'] }),
    op({ name: 'Hủy lịch hẹn', sources: ['R2'], reads: ['Lịch hẹn'], writes: ['Lịch hẹn', 'Slot', 'Lịch sử hủy'], rules: ['Hủy lịch giải phóng slot.'] }),
  );
  const workflows = wfs(wf({ operationIds: ['OP1', 'OP2'] }));
  const run = async (policy: FakeOptions['policy'], extra: Partial<FakeOptions> = {}) => {
    const llm = fakeLlm([twoOps, workflows], { ...extra, ...(policy === undefined ? {} : { policy }) });
    const result = await analyseWorkflows(clinic, { artefactDir: dir, answered }, llm.deps);
    return { ...result, llm };
  };
  const policyCall = (llm: { calls: StructuredCall[] }) => llm.calls.find((c) => c.name === 'data-policy')!;
  const policies = (r: { output: WorkflowAnalysis }) => r.output.data.map((d) => [d.id, d.policy, d.policyReason]);

  describe('contract', () => {
    it('DataRecord: a stored record without policy reads as unknown with no reason', () => {
      expect(DataRecord.parse({ id: 'D1', name: 'Slot', readBy: [], writtenBy: [] })).toEqual({ id: 'D1', name: 'Slot', readBy: [], writtenBy: [], policy: 'unknown', policyReason: null });
      expect(DataRecord.parse({ id: 'D1', name: 'Slot', readBy: [], writtenBy: [], policy: 'keep_shared', policyReason: 'x' })).toMatchObject({ policy: 'keep_shared', policyReason: 'x' });
      expect(DataRecord.safeParse({ id: 'D1', name: 'Slot', readBy: [], writtenBy: [], policy: 'shared' }).success).toBe(false);
      expect(DataPolicy.options).toEqual(['keep_shared', 'splittable', 'unknown']);
    });

    it('a recorded output stored before the field existed (mama-crm gold) still parses, every policy unknown', () => {
      const raw = readJson('mama-crm/gold/2-workflows.json').analysis;
      expect(raw.data.every((d: object) => !('policy' in d))).toBe(true);
      const parsed = WorkflowAnalysis.parse(raw);
      expect(parsed.data.length).toBeGreaterThan(0);
      for (const d of parsed.data) expect([d.policy, d.policyReason]).toEqual(['unknown', null]);
    });

    it('provider schema: one data list; id from the given ids, policy with unknown, reason a string', () => {
      const json: any = toProviderSchema(buildDataPolicySchema(['D1', 'D2']));
      expect(Object.keys(json.properties)).toEqual(['data']);
      const item = json.properties.data.items;
      expect([...item.required].sort()).toEqual(['id', 'policy', 'reason']);
      expect(item.properties.id.enum).toEqual(['D1', 'D2']);
      expect(item.properties.policy.enum).toEqual(['keep_shared', 'splittable', 'unknown']);
      expect(item.properties.reason.type).toBe('string');
    });
  });

  describe('normalize', () => {
    const ids = ['D1', 'D2'];
    it('canonical id, folded policy, trimmed reason', () => {
      expect(normalizeDataPolicy({ id: ' d1 ', policy: ' Keep Shared ', reason: ' Vì R1. ' }, ids)).toEqual({ id: 'D1', policy: 'keep_shared', reason: 'Vì R1.' });
      expect(normalizeDataPolicy({ id: 'D2', policy: 'keep-shared', reason: 'x' }, ids)).toMatchObject({ policy: 'keep_shared' });
      expect(normalizeDataPolicy({ id: 'D2', policy: 'SPLITTABLE', reason: 'x' }, ids)).toMatchObject({ policy: 'splittable' });
    });
    it('a policy outside the list becomes unknown and is marked; a missing or null reason becomes empty', () => {
      expect(normalizeDataPolicy({ id: 'D1', policy: 'shared', reason: null }, ids)).toEqual({ id: 'D1', policy: 'unknown', reason: '', replaced: { policy: 'shared' } });
      expect(normalizeDataPolicy({ id: 'D1', policy: 'unknown' }, ids)).toEqual({ id: 'D1', policy: 'unknown', reason: '' });
      expect(normalizeDataPolicy({ id: 'D9', policy: 'unknown', reason: '', replaced: 1 }, ids)).toEqual({ id: 'D9', policy: 'unknown', reason: '' });
    });
    it('anything else passes on; the list is null when it is not an array', () => {
      expect(normalizeDataPolicy('D1', ids)).toBe('D1');
      expect(normalizeDataPolicy({ id: 1, policy: 2 }, ids)).toEqual({ id: 1, policy: 2, reason: '' });
      expect(normalizeDataPolicies({ data: 'x' }, ids)).toBeNull();
      expect(normalizeDataPolicies(undefined, ids)).toBeNull();
      expect(normalizeDataPolicies({ data: [{ id: 'd2', policy: 'Splittable', reason: '' }] }, ids)).toEqual([{ id: 'D2', policy: 'splittable', reason: '' }]);
    });
  });

  describe('request', () => {
    it('comes last, after workflows; offers the data ids; lists each data item with operation names and their rules', async () => {
      const r = await run(undefined);
      const call = policyCall(r.llm);
      expect(r.llm.calls.at(-1)).toBe(call);
      expect(call.step).toBe('2-workflows');
      expect(call.artefactDir).toBe(join(dir, 'data-policy'));
      expect(toProviderSchema(call.schema)).toEqual(toProviderSchema(buildDataPolicySchema(['D1', 'D2', 'D3'])));
      expect(call.messages).toEqual(buildDataPolicyMessages(clinic, { answered, assumed: [] }, r.output));
      const text = call.messages[1]!.content;
      for (const req of requirementsOf(clinic)) expect(text).toContain(req.text);
      expect(text).toContain(answered[0]!.answer);
      expect(text).toContain(
        '## Data\n[D1] Slot\n  read by: Xác nhận đặt lịch\n  changed by: Hủy lịch hẹn\n  rules of these operations:\n    - Tối đa một lịch được xác nhận cho một slot.\n    - Hủy lịch giải phóng slot.\n',
      );
      expect(text).toContain('[D3] Lịch sử hủy\n  read by: (not provided)\n  changed by: Hủy lịch hẹn\n  rules of these operations:\n    - Hủy lịch giải phóng slot.');
      const titles = text.split('\n').filter((l) => l.startsWith('## '));
      expect(titles.slice(-2)).toEqual(['## Data', '## Output language']);
      expect(text).toContain(`(the first one is "${clinic.functional_requirements[0]!.text}")`);
    });

    it('system prompt defines the three values, stays on business consistency and asks for the input language', () => {
      const system = buildDataPolicyMessages(clinic, { answered: [], assumed: [] }, { operations: [], data: [], rules: [] })[0]!.content;
      for (const word of ['`keep_shared`', '`splittable`', '`unknown`', 'consistent, current version', 'no databases', 'no transactions', 'Do not invent', ASSUMED_ANSWERS_RULE.plain, 'language the requirement texts']) {
        expect(system).toContain(word);
      }
    });

    it('keep_shared rests on a stated rule; an assumed answer leaves the policy unknown, and an order of steps is no such rule', () => {
      // mama-crm runs of 27/12/2026: data was kept shared for "the ban on configuration changes after execution starts", which only an assumed
      // answer gave, and for "every incoming file must be archived before processing", which is an order.
      const line = (start: string) => buildDataPolicyMessages(clinic, { answered: [], assumed: [] }, { operations: [], data: [], rules: [] })[0]!.content.split('\n').find((l) => l.startsWith(`- ${start}`)) ?? '';
      for (const phrase of ['a stated business rule (a requirement, an acceptance criterion or an answer of the Solution Architect)', 'An order of steps (one is finished before another starts) is not such a rule']) expect(line('`keep_shared`')).toContain(phrase);
      expect(line('`unknown`')).toContain('the only rule that calls for one current version, listed or not, comes from an assumed answer');
      expect(line('`reason`')).toContain('For `unknown`, name the assumed answer that calls for one current version');
    });

    it('no call when there is no data; no call when the run is already stopped', async () => {
      const noData = fakeLlm([ops(op({ reads: [], writes: [] })), wfs(wf())]);
      const r = await analyseWorkflows(clinic, { artefactDir: dir }, noData.deps);
      expect(noData.calls.map((c) => c.name)).toEqual(['operations-1', 'operations-nfr', 'workflows']);
      expect(r.output.data).toEqual([]);
      expect(r.calls).toBe(3);
      const failed = fakeLlm([twoOps, 'fail']);
      await analyseWorkflows(clinic, { artefactDir: dir }, failed.deps);
      expect(failed.calls.map((c) => c.name)).toEqual(['operations-1', 'operations-nfr', 'workflows']);
    });
  });

  describe('rules', () => {
    it('clean answer: every policy applied with its reason, also why it is unknown, no finding', async () => {
      const r = await run({
        data: [
          { id: 'D1', policy: 'keep_shared', reason: 'Một slot có tối đa một lịch được xác nhận.' },
          { id: 'D2', policy: 'keep_shared', reason: '' },
          { id: 'D3', policy: 'unknown', reason: 'Chỉ câu trả lời giả định cần một phiên bản hiện hành.' },
        ],
      });
      expect(policies(r)).toEqual([
        ['D1', 'keep_shared', 'Một slot có tối đa một lịch được xác nhận.'],
        ['D2', 'keep_shared', null],
        ['D3', 'unknown', 'Chỉ câu trả lời giả định cần một phiên bản hiện hành.'],
      ]);
      expect(r.findings).toEqual([]);
      expect(readOut('normalized.json').data).toHaveLength(3);
      expect(readOut('output.json').data).toEqual(r.output.data);
    });

    it('POLICY-MISSING: a data item the answer leaves out is unknown, with a warning on that data item', async () => {
      const r = await run({ data: [{ id: 'D1', policy: 'keep_shared', reason: 'x' }, { id: 'D3', policy: 'splittable', reason: 'y' }] });
      expect(policies(r)).toEqual([['D1', 'keep_shared', 'x'], ['D2', 'unknown', null], ['D3', 'splittable', 'y']]);
      expect(r.findings).toEqual([{ ruleId: RULES.POLICY_MISSING, severity: 'warning', path: '/data', recordId: 'D2', message: expect.stringContaining('D2') }]);
      expect(r.ok).toBe(true);
    });

    it('DUPLICATE-POLICY: the first record of an id wins, the later one is dropped with an info finding', async () => {
      const r = await run({ data: [{ id: 'D1', policy: 'keep_shared', reason: 'first' }, { id: 'd1', policy: 'splittable', reason: 'second' }, { id: 'D2', policy: 'splittable', reason: '' }, { id: 'D3', policy: 'splittable', reason: '' }] });
      expect(policies(r)[0]).toEqual(['D1', 'keep_shared', 'first']);
      expect(r.findings).toEqual([{ ruleId: RULES.DUPLICATE_POLICY, severity: 'info', path: '/data/1/id', recordId: 'D1', message: expect.any(String) }]);
    });

    it('UNKNOWN-VALUE: an odd policy word is folded; one outside the list is unknown with a warning, without the reason given for it', async () => {
      const r = await run({ data: [{ id: 'D1', policy: 'Keep Shared', reason: 'x' }, { id: 'D2', policy: 'maybe', reason: 'y' }, { id: 'D3', policy: ' SPLITTABLE', reason: 'z' }] });
      expect(policies(r)).toEqual([['D1', 'keep_shared', 'x'], ['D2', 'unknown', null], ['D3', 'splittable', 'z']]);
      expect(r.findings).toEqual([{ ruleId: RULES.UNKNOWN_VALUE, severity: 'warning', path: '/data/1/policy', recordId: 'D2', message: expect.stringContaining('"maybe"') }]);
    });

    it('UNKNOWN-DATA and SCHEMA: an unknown id or a broken record is dropped, so its data item is missing', async () => {
      const r = await run({ data: [{ id: 'D9', policy: 'splittable', reason: '' }, { id: 'D1', reason: 'no policy' }, { id: 'D2', policy: 'splittable', reason: '' }, { id: 'D3', policy: 'splittable', reason: '' }] });
      expect(r.findings.map((f) => [f.ruleId, f.severity, f.path, f.recordId])).toEqual([
        [RULES.UNKNOWN_DATA, 'warning', '/data/0/id', undefined],
        [RULES.SCHEMA, 'warning', '/data/1', undefined],
        [RULES.POLICY_MISSING, 'warning', '/data', 'D1'],
      ]);
      expect(policies(r)[0]).toEqual(['D1', 'unknown', null]);
    });

    it('SCHEMA list: data not an array is a warning, every data item is missing', async () => {
      const r = await run({ data: 'none' });
      expect(r.ok).toBe(true);
      expect(r.findings.map((f) => [f.ruleId, f.severity, f.recordId])).toEqual([
        [RULES.SCHEMA, 'warning', undefined],
        [RULES.POLICY_MISSING, 'warning', 'D1'],
        [RULES.POLICY_MISSING, 'warning', 'D2'],
        [RULES.POLICY_MISSING, 'warning', 'D3'],
      ]);
      expect(r.output.data.every((d) => d.policy === 'unknown')).toBe(true);
    });

    it('a failed data-policy call does not stop the run: its blocking finding becomes a warning, every policy unknown', async () => {
      const r = await run('fail');
      expect(r.ok).toBe(true);
      expect(r.calls).toBe(4);
      expect(r.findings[0]).toMatchObject({ ruleId: 'LLM-TIMEOUT', severity: 'warning' });
      expect(byRule(r.findings, RULES.POLICY_MISSING).map((f) => f.recordId)).toEqual(['D1', 'D2', 'D3']);
      expect(r.output.operations).toHaveLength(2);
      expect(r.output.workflows).toHaveLength(1);
    });
  });
});

// ---------------------------------------------------------------------------
describe('ids and derived relations', () => {
  const run = async (script: Script) => {
    const llm = fakeLlm(script);
    return analyseWorkflows(clinic, { artefactDir: dir }, llm.deps);
  };

  it('ids follow keep order; a dropped record leaves no gap', async () => {
    const r = await run([ops(op({ name: 'A' }), op({ name: '' }), op({ name: 'B' }), op({ name: 'C' })), wfs(wf({ name: 'X' }), wf({ name: '' }), wf({ name: 'Y' }))]);
    expect(r.output.operations.map((o) => o.id)).toEqual(['OP1', 'OP2', 'OP3']);
    expect(r.output.workflows.map((w) => w.id)).toEqual(['W1', 'W2']);
  });

  it('data and rules are shared by name ignoring case and whitespace', async () => {
    const r = await run([
      ops(
        op({ name: 'A', reads: ['Slot'], writes: ['Slot', 'Lịch hẹn'], rules: ['Một Slot.'] }),
        op({ name: 'B', reads: [' slot '], writes: ['LỊCH  hẹn'], rules: ['một   slot.', 'Khác.'] }),
      ),
      wfs(wf({ operationIds: ['OP1', 'OP2'] }), wf({ name: 'W-B', operationIds: ['OP2'] })),
    ]);
    const o = r.output;
    expect(o.data.map((d) => d.name)).toEqual(['Slot', 'Lịch hẹn']);
    expect(o.operations[0]).toMatchObject({ reads: ['D1'], writes: ['D1', 'D2'], ruleIds: ['BR1'] });
    expect(o.operations[1]).toMatchObject({ reads: ['D1'], writes: ['D2'], ruleIds: ['BR1', 'BR2'] });
    expect(o.rules.map((x) => x.text)).toEqual(['Một Slot.', 'Khác.']);
    // reverse relations agree with the forward ones
    for (const d of o.data) {
      expect(d.readBy).toEqual(o.operations.filter((x) => x.reads.includes(d.id)).map((x) => x.id));
      expect(d.writtenBy).toEqual(o.operations.filter((x) => x.writes.includes(d.id)).map((x) => x.id));
    }
    for (const rule of o.rules) expect(rule.operationIds).toEqual(o.operations.filter((x) => x.ruleIds.includes(rule.id)).map((x) => x.id));
    for (const x of o.operations) expect(x.workflowIds).toEqual(o.workflows.filter((w) => w.operationIds.includes(x.id)).map((w) => w.id));
    expect(o.operations[1]!.workflowIds).toEqual(['W1', 'W2']);
    expect(WorkflowAnalysis.safeParse(o).success).toBe(true);
  });

  it('a name in both reads and writes of one operation yields the id once in each list', async () => {
    const r = await run([ops(op({ reads: ['Slot', ' slot '], writes: ['SLOT'] })), wfs(wf())]);
    expect(r.output.operations[0]).toMatchObject({ reads: ['D1'], writes: ['D1'] });
    expect(r.output.data[0]).toMatchObject({ readBy: ['OP1'], writtenBy: ['OP1'] });
  });

  it('sources become SourceRefs', async () => {
    const r = await run([ops(op({ sources: ['R2#1', 'R2'] })), wfs(wf({ sources: ['R2#2'] }))]);
    expect(r.output.operations[0]!.sources).toEqual([
      { requirementId: 'R2', criterionIndex: 0 },
      { requirementId: 'R2', criterionIndex: null },
    ]);
    expect(r.output.workflows[0]!.sources).toEqual([{ requirementId: 'R2', criterionIndex: 1 }]);
  });
});

// ---------------------------------------------------------------------------
describe('result and failure paths', () => {
  it('clean run sums usage and latency', async () => {
    const llm = fakeLlm([ops(op()), wfs(wf())]);
    const r = await analyseWorkflows(clinic, { artefactDir: dir }, llm.deps);
    expect(r).toMatchObject({ ok: true, calls: 4, latencyMs: 20, usage: { promptTokens: 400, completionTokens: 160, totalTokens: 560, reasoningTokens: 100, cachedTokens: null } });
    expect(r.ok).toBe(!r.findings.some((f) => f.severity === 'blocking'));
  });

  it('a non-blocking wrapper finding comes first and does not change the flow', async () => {
    const wrapper: Finding = { ruleId: 'LLM-FENCED-JSON', severity: 'info', path: '', message: 'Fenced.' };
    const llm = fakeLlm([ops(op({ actors: ['Z'] })), wfs(wf())], { findings: [wrapper] });
    const r = await analyseWorkflows(clinic, { artefactDir: dir }, llm.deps);
    expect(r.ok).toBe(true);
    expect(r.findings[0]).toEqual(wrapper);
    expect(r.findings[1]!.ruleId).toBe(RULES.UNKNOWN_ACTOR);
    expect(r.findings.filter((f) => f.ruleId === 'LLM-FENCED-JSON')).toHaveLength(4);
  });

  it('first operations call fails: its findings only, no further call', async () => {
    const llm = fakeLlm(['fail']);
    const r = await analyseWorkflows(clinic, { artefactDir: dir }, llm.deps);
    expect(r.ok).toBe(false);
    expect(r.calls).toBe(1);
    expect(r.findings.map((f) => f.ruleId)).toEqual(['LLM-TIMEOUT']);
    expect(r.output).toEqual({ operations: [], data: [], rules: [], workflows: [] });
  });

  it('second operations call fails: batch 1 is kept, no third call', async () => {
    const llm = fakeLlm([ops(op()), 'fail']);
    const r = await analyseWorkflows(clinic, { artefactDir: dir, batchSize: 1 }, llm.deps);
    expect(r.ok).toBe(false);
    expect(r.calls).toBe(2);
    expect(llm.calls).toHaveLength(2);
    expect(r.output.operations.map((o) => o.id)).toEqual(['OP1']);
    expect(r.output.data.length).toBeGreaterThan(0);
    expect(r.output.rules.length).toBeGreaterThan(0);
    expect(r.output.workflows).toEqual([]);
    expect(r.findings.some((f) => f.ruleId === 'LLM-TIMEOUT')).toBe(true);
    expect(byRule(r.findings, RULES.UNCOVERED_REQUIREMENT)).toEqual([]);
    expect(byRule(r.findings, RULES.EMPTY_RESULT)).toEqual([]);
  });

  it('non-functional call fails: the functional operations are kept, no workflows call', async () => {
    const llm = fakeLlm([ops(...FIRST_AND_SECOND), wfs(wf())], { nfr: 'fail' });
    const r = await analyseWorkflows(clinic, { artefactDir: dir }, llm.deps);
    expect(r.ok).toBe(false);
    expect(llm.calls.map((c) => c.name)).toEqual(['operations-1', 'operations-nfr']);
    expect(r.output.operations).toHaveLength(2);
    expect(r.findings.some((f) => f.ruleId === 'LLM-TIMEOUT')).toBe(true);
  });

  it('no operation kept: no workflows call', async () => {
    const llm = fakeLlm([ops()]);
    const r = await analyseWorkflows(clinic, { artefactDir: dir }, llm.deps);
    expect(llm.calls.some((c) => c.name === 'workflows')).toBe(false);
    expect(r.ok).toBe(false);
    expect(byRule(r.findings, RULES.EMPTY_RESULT)).toHaveLength(1);
    expect(r.ok).toBe(!r.findings.some((f) => f.severity === 'blocking'));
  });

  it('workflows call fails: operations stay, workflows empty', async () => {
    const llm = fakeLlm([ops(...FIRST_AND_SECOND), 'fail']);
    const r = await analyseWorkflows(clinic, { artefactDir: dir }, llm.deps);
    expect(r.ok).toBe(false);
    expect(r.calls).toBe(3);
    expect(r.output.operations).toHaveLength(2);
    expect(r.output.data.length).toBeGreaterThan(0);
    expect(r.output.rules.length).toBeGreaterThan(0);
    expect(r.output.workflows).toEqual([]);
    for (const o of r.output.operations) expect(o.workflowIds).toEqual([]);
    expect(r.findings.some((f) => f.ruleId === 'LLM-TIMEOUT')).toBe(true);
    expect(byRule(r.findings, RULES.ORPHAN_OPERATION)).toEqual([]);
    expect(r.ok).toBe(!r.findings.some((f) => f.severity === 'blocking'));
  });
});

// ---------------------------------------------------------------------------
describe('artefacts', () => {
  it('clean run: step files at the top, one sub-directory per call', async () => {
    const llm = fakeLlm([ops(op({ name: '  Xác nhận ', sources: ['R1'] })), ops(op({ name: ' B ', sources: ['R2'] })), wfs(wf())], { writeFiles: true, nfr: ops(op({ name: 'C ', sources: ['R4'] })) });
    const result = await analyseWorkflows(clinic, { artefactDir: dir, answered, batchSize: 1 }, llm.deps);
    expect(llm.calls.map((c) => c.artefactDir)).toEqual([join(dir, 'operations-1'), join(dir, 'operations-2'), join(dir, 'operations-nfr'), join(dir, 'workflows'), join(dir, 'data-policy')]);
    for (const c of llm.calls) expect(existsSync(join(c.artefactDir, 'raw.json'))).toBe(true);
    expect(readOut('operations-1/raw.json')).toEqual(ops(op({ name: '  Xác nhận ', sources: ['R1'] })));
    expect(readOut('input.json')).toEqual({ input: clinic, answered, assumed: [] });
    expect(readOut('normalized.json')).toEqual({
      operations: [op({ name: 'Xác nhận', sources: ['R1'] }), op({ name: 'B', sources: ['R2'] }), op({ name: 'C', sources: ['R4'] })],
      workflows: [wf()],
      data: result.output.data.map((d) => ({ id: d.id, policy: 'unknown', reason: '' })),
    });
    expect(readOut('output.json')).toEqual({ ...result.output, calls: result.calls });
    expect(readOut('findings.json')).toEqual(result.findings);
  });

  it('creates a nested artefactDir', async () => {
    const nested = join(dir, 'a', 'b');
    await analyseWorkflows(clinic, { artefactDir: nested }, fakeLlm([ops(op()), wfs(wf())]).deps);
    expect(existsSync(join(nested, 'output.json'))).toBe(true);
  });

  it.each([
    ['operations call fails', [ 'fail' ] as Script],
    ['no operation kept', [ops()] as Script],
    ['workflows call fails', [ops(op()), 'fail'] as Script],
    ['operations not a list', [{ operations: 1 }] as Script],
  ])('all four step files are written when %s', async (_label, script) => {
    const result = await analyseWorkflows(clinic, { artefactDir: dir }, fakeLlm(script).deps);
    expect(readOut('input.json')).toEqual({ input: clinic, answered: [], assumed: [] });
    expect(readOut('normalized.json')).toHaveProperty('operations');
    expect(readOut('normalized.json')).toHaveProperty('workflows');
    expect(readOut('output.json')).toEqual({ ...result.output, calls: result.calls });
    expect(readOut('findings.json')).toEqual(result.findings);
  });
});

// ---------------------------------------------------------------------------
describe('gold fixture', () => {
  const analysis = WorkflowAnalysis.parse(gold.analysis);

  it('parses, has a note and consecutive unique ids', () => {
    expect(typeof gold.note).toBe('string');
    expect(gold.note.length).toBeGreaterThan(0);
    const consecutive = (list: { id: string }[], prefix: string) => expect(list.map((x) => x.id)).toEqual(list.map((_, i) => `${prefix}${i + 1}`));
    consecutive(analysis.operations, 'OP');
    consecutive(analysis.data, 'D');
    consecutive(analysis.rules, 'BR');
    consecutive(analysis.workflows, 'W');
  });

  it('every reference resolves and reverse relations match', () => {
    const o = analysis;
    const dataIds = new Set(o.data.map((d) => d.id));
    const ruleIds = new Set(o.rules.map((r) => r.id));
    const wfIds = new Set(o.workflows.map((w) => w.id));
    const opIds = new Set(o.operations.map((x) => x.id));
    const reqs = new Map(requirementsOf(clinic).map((r) => [r.id, r]));
    const checkSource = (s: { requirementId: string; criterionIndex: number | null }) => {
      const r = reqs.get(s.requirementId);
      expect(r).toBeDefined();
      if (s.criterionIndex !== null) expect(s.criterionIndex).toBeLessThan(r!.acceptance_criteria.length);
    };
    for (const x of o.operations) {
      for (const d of [...x.reads, ...x.writes]) expect(dataIds.has(d)).toBe(true);
      for (const r of x.ruleIds) expect(ruleIds.has(r)).toBe(true);
      for (const w of x.workflowIds) expect(wfIds.has(w)).toBe(true);
      for (const a of x.actors) expect([...clinic.actors, SYSTEM_ACTOR]).toContain(a);
      x.sources.forEach(checkSource);
      expect(x.workflowIds).toEqual(o.workflows.filter((w) => w.operationIds.includes(x.id)).map((w) => w.id));
    }
    for (const w of o.workflows) {
      for (const id of w.operationIds) expect(opIds.has(id)).toBe(true);
      w.sources.forEach(checkSource);
    }
    for (const d of o.data) {
      expect(d.readBy).toEqual(o.operations.filter((x) => x.reads.includes(d.id)).map((x) => x.id));
      expect(d.writtenBy).toEqual(o.operations.filter((x) => x.writes.includes(d.id)).map((x) => x.id));
    }
    for (const r of o.rules) expect(r.operationIds).toEqual(o.operations.filter((x) => x.ruleIds.includes(r.id)).map((x) => x.id));
  });

  it('slot and appointment data are keep_shared (R1, R2 criterion 2); history and read-only data are splittable; every policy has a reason', () => {
    const policyOf = (name: string) => analysis.data.find((d) => d.name === name)!.policy;
    expect(policyOf('Slot')).toBe('keep_shared');
    expect(policyOf('Lịch hẹn')).toBe('keep_shared');
    for (const name of ['Lịch sử hủy', 'Hồ sơ bệnh nhân', 'Dữ liệu phòng khám']) expect(policyOf(name)).toBe('splittable');
    for (const d of analysis.data) expect(d.policyReason?.trim()).toBeTruthy();
  });

  it('states what the input and the answers state', () => {
    const cited = (id: string) => analysis.operations.filter((x) => x.sources.some((s) => s.requirementId === id));
    expect(cited('R1').length).toBeGreaterThan(0);
    expect(cited('R4').length).toBeGreaterThanOrEqual(2);
    expect(cited('R2').length).toBeGreaterThan(0);
    for (const x of cited('R2')) expect(x.actors).toEqual(['Bệnh nhân']);
    expect(analysis.workflows.some((w) => w.exceptions.some((e) => e.includes('xung đột')))).toBe(true);
  });

  it('round trip through the step reproduces itself without warnings', async () => {
    const table = buildSourceTable(clinic);
    const keyOf = (s: { requirementId: string; criterionIndex: number | null }) => [...table.refs].find(([, ref]) => ref.requirementId === s.requirementId && ref.criterionIndex === s.criterionIndex)![0];
    const dataName = (id: string) => analysis.data.find((d) => d.id === id)!.name;
    const ruleText = (id: string) => analysis.rules.find((r) => r.id === id)!.text;
    const operations = analysis.operations.map((x) => ({
      name: x.name,
      actors: x.actors,
      sources: x.sources.map(keyOf),
      reads: x.reads.map(dataName),
      writes: x.writes.map(dataName),
      rules: x.ruleIds.map(ruleText),
      basis: x.basis,
    }));
    const workflows = analysis.workflows.map((w) => ({ name: w.name, operationIds: w.operationIds, steps: w.steps, conditions: w.conditions, exceptions: w.exceptions, sources: w.sources.map(keyOf) }));
    const functional = new Set(clinic.functional_requirements.map((r) => r.id));
    const isFunctional = (o: { sources: string[] }) => o.sources.every((key) => functional.has(table.refs.get(key)!.requirementId));
    // Kept order is functional calls first, so the gold must list its functional operations first.
    expect(operations.map(isFunctional)).toEqual([...operations.filter(isFunctional), ...operations.filter((o) => !isFunctional(o))].map(isFunctional));
    const policy = { data: analysis.data.map((d) => ({ id: d.id, policy: d.policy, reason: d.policyReason ?? '' })) };
    const llm = fakeLlm([{ operations: operations.filter(isFunctional) }, { workflows }], { nfr: { operations: operations.filter((o) => !isFunctional(o)) }, policy });
    const result = await analyseWorkflows(clinic, { artefactDir: dir, answered }, llm.deps);
    expect(result.output).toEqual(analysis);
    expect(result.ok).toBe(true);
    expect(result.findings.filter((f) => f.severity !== 'info')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
describe('expectation data', () => {
  const positive = (n: unknown) => Number.isInteger(n) && (n as number) > 0;
  it('clinic', () => {
    expect(Object.keys(clinicExpect).sort()).toEqual(['minOperations', 'minWorkflows', 'mustCoverRequirementIds', 'note', 'samples']);
    expect(clinicExpect.samples).toBe(3);
    expect(clinicExpect.mustCoverRequirementIds).toEqual(['R1', 'R2', 'R4']);
    expect(positive(clinicExpect.minOperations) && positive(clinicExpect.minWorkflows)).toBe(true);
    expect(clinicExpect.note.length).toBeGreaterThan(0);
  });
  it('mama-crm', () => {
    expect(Object.keys(mamaExpect).sort()).toEqual(['minOperations', 'minWorkflows', 'note']);
    expect(positive(mamaExpect.minOperations) && positive(mamaExpect.minWorkflows)).toBe(true);
    expect(mamaExpect.note.length).toBeGreaterThan(0);
  });
  it('the clinic gold meets the clinic expectations', () => {
    const a = WorkflowAnalysis.parse(gold.analysis);
    expect(a.operations.length).toBeGreaterThanOrEqual(clinicExpect.minOperations);
    expect(a.workflows.length).toBeGreaterThanOrEqual(clinicExpect.minWorkflows);
    for (const id of clinicExpect.mustCoverRequirementIds) expect(a.operations.some((x) => x.sources.some((s) => s.requirementId === id))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('directory structure', () => {
  const stepDir = new URL('./', import.meta.url);
  const files = readdirSync(stepDir);
  const ALLOWED = ['contract.ts', 'prompt.ts', 'normalize.ts', 'rules.ts', 'step.ts', 'step.test.ts', 'step.live.test.ts'];
  const specifiers = (text: string) => [...text.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!);

  it('holds only the step files', () => {
    for (const f of files) expect(ALLOWED).toContain(f);
    for (const f of ALLOWED.filter((n) => n !== 'step.live.test.ts')) expect(files).toContain(f);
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

  it('nothing outside the directory but pipeline/ imports it; the contract imports only zod and ./model.js', () => {
    const walk = (url: URL): URL[] =>
      readdirSync(url, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(new URL(`${e.name}/`, url)) : e.name.endsWith('.ts') ? [new URL(e.name, url)] : []));
    const roots = [new URL('../../', import.meta.url), new URL('../../../eval/', import.meta.url)];
    for (const file of roots.flatMap(walk)) {
      if (file.pathname.includes('/steps/2-workflows/')) continue;
      // pipeline/ is the one place that knows the order of the steps (CLAUDE.md).
      if (file.pathname.includes('/src/pipeline/')) continue;
      for (const s of specifiers(readFileSync(file, 'utf8'))) expect(s, file.pathname).not.toContain('2-workflows');
    }
    const contract = readFileSync(new URL('../../contracts/workflows.ts', import.meta.url), 'utf8');
    expect(specifiers(contract).sort()).toEqual(['./model.js', 'zod']);
  });
});
