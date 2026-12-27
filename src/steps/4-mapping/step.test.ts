import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnsweredClarification } from '../../contracts/clarification.js';
import { ASSUMED_ANSWERS_RULE, ASSUMED_ANSWERS_TITLE, COVERAGE_RULE, definitions } from '../../contracts/glossary.js';
import { ComponentsOutput } from '../../contracts/components.js';
import { Finding } from '../../contracts/finding.js';
import { SystemInput } from '../../contracts/input.js';
import { CoverageSummary, MappingOutput, MappingRecord, MappingStatus } from '../../contracts/mapping.js';
import { WorkflowAnalysis } from '../../contracts/workflows.js';
import { toProviderSchema } from '../../llm/schema.js';
import type { StructuredCall, StructuredResult } from '../../llm/structured.js';
import { buildMappingsSchema, buildTargetTable, targetKey } from './contract.js';
import { normalizeMapping, normalizeMappings } from './normalize.js';
import { buildMappingsMessages } from './prompt.js';
import { RULES } from './rules.js';
import { mapRequirements } from './step.js';

const readJson = (path: string): any => JSON.parse(readFileSync(new URL(`../../../cases/${path}`, import.meta.url), 'utf8'));
const clinic = SystemInput.parse(readJson('clinic/input.json'));
const mamaCrm = SystemInput.parse(readJson('mama-crm/input.json'));
const answered: AnsweredClarification[] = readJson('clinic/answers.json').answers;
const analysis = WorkflowAnalysis.parse(readJson('clinic/gold/2-workflows.json').analysis);
const components = ComponentsOutput.parse(readJson('clinic/gold/3-components.json').output);
const mamaAnalysis = WorkflowAnalysis.parse(readJson('mama-crm/gold/2-workflows.json').analysis);
const mamaComponents = ComponentsOutput.parse(readJson('mama-crm/gold/3-components.json').output);

const USAGE = { promptTokens: 100, completionTokens: 40, totalTokens: 140, reasoningTokens: 25, cachedTokens: null };
const CLINIC_KEYS = ['R1', 'R1#1', 'R1#2', 'R2', 'R2#1', 'R2#2', 'R3', 'R3#1', 'R3#2', 'R4', 'R4#1', 'R4#2', 'R5', 'R5#1', 'R5#2'];
const idsOf = (c: ComponentsOutput) => c.components.flatMap((x) => x.responsibilities.map((r) => r.id));
const CLINIC_IDS = idsOf(components);
const requirementsOf = (input: SystemInput) => [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints];

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

function rec(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { target: 'R1', status: 'covered', primaryResponsibilityIds: ['C1.R1'], supportingResponsibilityIds: [], uncovered: null, ...overrides };
}
const maps = (...records: unknown[]) => ({ mappings: records });
/** One clean record per key. */
const full = (keys: readonly string[]) => maps(...keys.map((target) => rec({ target })));

type Entry = Record<string, unknown> | 'fail' | ((call: StructuredCall) => Record<string, unknown>);
interface FakeOptions {
  findings?: Finding[];
  writeFiles?: boolean;
  track?: { inFlight: number; max: number };
}
const keysOfCall = (call: StructuredCall): string[] => (toProviderSchema(call.schema) as any).properties.mappings.items.properties.target.enum;

/** Fake callStructured: call n gets script[n] (the last entry repeats); 'fail' is a timeout. */
function fakeLlm(script: Entry[], options: FakeOptions = {}) {
  const calls: StructuredCall[] = [];
  const callStructured = async (call: StructuredCall): Promise<StructuredResult> => {
    const raw = script[Math.min(calls.length, script.length - 1)]!;
    calls.push(call);
    if (options.track) {
      options.track.inFlight++;
      options.track.max = Math.max(options.track.max, options.track.inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      options.track.inFlight--;
    }
    const entry = typeof raw === 'function' ? raw(call) : raw;
    if (options.writeFiles) {
      mkdirSync(call.artefactDir, { recursive: true });
      writeFileSync(join(call.artefactDir, 'raw.json'), JSON.stringify(entry));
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
  dir = mkdtempSync(join(tmpdir(), 'mapping-'));
});

const byRule = (findings: Finding[], ruleId: string) => findings.filter((f) => f.ruleId === ruleId);
const readOut = (name: string, from = dir) => JSON.parse(readFileSync(join(from, name), 'utf8'));
const run = (script: Entry[], extra: Record<string, unknown> = {}, fakeOptions: FakeOptions = {}) => {
  const fake = fakeLlm(script, fakeOptions);
  return mapRequirements(clinic, analysis, components, { answered, artefactDir: dir, ...extra }, fake.deps).then((result) => ({ result, calls: fake.calls }));
};
const sectionBody = (text: string, heading: string) => {
  const start = text.indexOf(`${heading}\n`);
  const rest = text.slice(start + heading.length + 1);
  const end = rest.indexOf('\n\n');
  return end === -1 ? rest : rest.slice(0, end);
};

// ---------------------------------------------------------------------------
describe('contracts/mapping.ts', () => {
  const valid = { id: 'M1', target: { requirementId: 'R1', criterionIndex: null }, status: 'covered', primaryResponsibilityIds: ['C1.R1'], supportingResponsibilityIds: [], componentIds: ['C1'], uncovered: null };
  const coverage = { targets: 1, mapped: 1, unmapped: 0, covered: 1, partial: 0, notCovered: 0, systemWide: 0, unknown: 0, criterionTargets: 0, criterionCovered: 0 };

  it('parses a valid record', () => {
    expect(MappingRecord.safeParse(valid).success).toBe(true);
    expect(MappingRecord.safeParse({ ...valid, target: { requirementId: 'R1', criterionIndex: 0 }, uncovered: 'Thiếu.' }).success).toBe(true);
  });
  it('rejects an extra field', () => {
    expect(MappingRecord.safeParse({ ...valid, extra: 1 }).success).toBe(false);
  });
  it.each(['', '  '])('rejects blank id %j and blank uncovered', (blank) => {
    expect(MappingRecord.safeParse({ ...valid, id: blank }).success).toBe(false);
    expect(MappingRecord.safeParse({ ...valid, uncovered: blank }).success).toBe(false);
  });
  it('status accepts the five values only', () => {
    for (const s of ['covered', 'partial', 'not_covered', 'system_wide', 'unknown']) expect(MappingStatus.safeParse(s).success).toBe(true);
    expect(MappingStatus.safeParse('maybe').success).toBe(false);
    expect(MappingRecord.safeParse({ ...valid, status: 'maybe' }).success).toBe(false);
  });
  it('CoverageSummary rejects negative, fractional and extra', () => {
    expect(CoverageSummary.safeParse(coverage).success).toBe(true);
    expect(CoverageSummary.safeParse({ ...coverage, covered: -1 }).success).toBe(false);
    expect(CoverageSummary.safeParse({ ...coverage, covered: 0.5 }).success).toBe(false);
    expect(CoverageSummary.safeParse({ ...coverage, extra: 0 }).success).toBe(false);
  });
  it('MappingOutput parses an empty list', () => {
    expect(MappingOutput.safeParse({ mappings: [], unmapped: [], coverage }).success).toBe(true);
    expect(MappingOutput.safeParse({ mappings: [], unmapped: [], coverage, extra: 1 }).success).toBe(false);
  });
  it('imports only zod and ./workflows.js', () => {
    const text = readFileSync(new URL('../../contracts/mapping.ts', import.meta.url), 'utf8');
    expect([...text.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)].map((m) => m[1]).sort()).toEqual(['./workflows.js', 'zod']);
  });
});

// ---------------------------------------------------------------------------
describe('contract.ts', () => {
  it('targetKey is the only key format', () => {
    expect(targetKey('R1', null)).toBe('R1');
    expect(targetKey('R1', 0)).toBe('R1#1');
  });

  it('buildTargetTable: clinic keys in order, refs back to SourceRef', () => {
    const table = buildTargetTable(clinic);
    expect(table.keys).toEqual(CLINIC_KEYS);
    expect(table.refs.get('R1#2')).toEqual({ requirementId: 'R1', criterionIndex: 1 });
    expect(table.refs.get('R1')).toEqual({ requirementId: 'R1', criterionIndex: null });
  });

  it('buildTargetTable: mama-crm has its 51 requirement ids', () => {
    const table = buildTargetTable(mamaCrm);
    expect(table.keys).toHaveLength(51);
    expect(table.keys).toEqual(requirementsOf(mamaCrm).map((r) => r.id));
  });

  it.each([
    ['clinic', CLINIC_KEYS, CLINIC_IDS],
    ['mama-crm', buildTargetTable(mamaCrm).keys, idsOf(mamaComponents)],
  ])('provider schema for %s', (_name, keys, ids) => {
    const schema: any = toProviderSchema(buildMappingsSchema(keys, ids));
    expect(Object.keys(schema.properties)).toEqual(['mappings']);
    const item = schema.properties.mappings.items;
    expect([...item.required].sort()).toEqual(['primaryResponsibilityIds', 'status', 'supportingResponsibilityIds', 'target', 'uncovered']);
    expect(item.properties.target.enum).toEqual(keys);
    expect(item.properties.status.enum).toEqual(['covered', 'partial', 'not_covered', 'system_wide']);
    expect(item.properties.primaryResponsibilityIds.items.enum).toEqual(ids);
    expect(item.properties.supportingResponsibilityIds.items.enum).toEqual(ids);
    expect(item.properties.uncovered).toEqual({ type: ['string', 'null'] });
  });

  it('zod schema: rejects unknown status, target and id; accepts empty lists and null uncovered', () => {
    const schema = buildMappingsSchema(CLINIC_KEYS, CLINIC_IDS);
    expect(schema.safeParse(maps(rec())).success).toBe(true);
    expect(schema.safeParse(maps(rec({ primaryResponsibilityIds: [], supportingResponsibilityIds: [], uncovered: null }))).success).toBe(true);
    expect(schema.safeParse(maps(rec({ status: 'unknown' }))).success).toBe(false);
    expect(schema.safeParse(maps(rec({ target: 'R9' }))).success).toBe(false);
    expect(schema.safeParse(maps(rec({ primaryResponsibilityIds: ['C9.R1'] }))).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe('prompt.ts', () => {
  const messages = buildMappingsMessages(clinic, { answered }, analysis, components, CLINIC_KEYS);
  const user = messages[1]!.content;
  const system = messages[0]!.content;

  it('assumed answers: own section right after the Solution Architect answers, and the rule in the system prompt', () => {
    const assumed: AnsweredClarification[] = [{ question: 'Ai tạo slot khám?', requirementIds: ['R1'], answer: 'Nhân viên phòng khám tạo slot.' }];
    const heading = `## ${ASSUMED_ANSWERS_TITLE}`;
    for (const m of [buildMappingsMessages(clinic, { answered, assumed }, analysis, components, CLINIC_KEYS)]) {
      const headings = m[1]!.content.split('\n').filter((l) => l.startsWith('## '));
      expect(headings[headings.indexOf('## Questions already answered by the Solution Architect') + 1]).toBe(heading);
      expect(m[1]!.content).toContain(`${heading}\n1. [R1] Question: Ai tạo slot khám?`);
    }
    expect(user).not.toContain(heading);
    expect(system).toContain(ASSUMED_ANSWERS_RULE.plain);
  });

  it('returns system then user', () => {
    expect(messages.map((m) => m.role)).toEqual(['system', 'user']);
  });

  it('shows the whole input', () => {
    expect(user).toContain(clinic.title);
    expect(user).toContain(clinic.context);
    for (const actor of clinic.actors) expect(user).toContain(actor);
    for (const r of requirementsOf(clinic)) {
      expect(user).toContain(`[${r.id}]`);
      expect(user).toContain(r.text);
      r.acceptance_criteria.forEach((c, i) => expect(user).toContain(`[${targetKey(r.id, i)}] ${c}`));
    }
    for (const [key, value] of Object.entries(clinic.operating_conditions)) {
      expect(user).toContain(`- ${key}: ${value ?? '(not provided)'}`);
    }
    for (const a of answered) {
      expect(user).toContain(a.question);
      expect(user).toContain(a.answer);
    }
  });

  it('shows every component, operation and responsibility', () => {
    for (const c of components.components) {
      for (const text of [`[${c.id}] ${c.name}`, c.kind, c.purpose, c.boundaryRationale ?? '(not provided)']) expect(user).toContain(text);
      for (const id of c.operationIds) expect(user).toContain(`${id} ${analysis.operations.find((o) => o.id === id)!.name}`);
      for (const r of c.responsibilities) {
        expect(user).toContain(`[${r.id}] ${r.text}`);
        expect(user).toContain(`basis: ${r.basis}`);
        expect(user).toContain(r.sourceRequirementIds.join(', '));
      }
    }
  });

  it('headings come in order and Output language is last', () => {
    const headings = user.split('\n').filter((l) => l.startsWith('## '));
    expect(headings).toEqual([
      '## Context',
      '## Actors',
      '## Functional requirements',
      '## Non-functional requirements',
      '## Constraints',
      '## Operating conditions',
      '## Questions already answered by the Solution Architect',
      '## Components',
      '## Targets to map now',
      '## Output language',
    ]);
    expect(sectionBody(user, '## Output language')).toContain(`"${clinic.functional_requirements[0]!.text}"`);
    expect(user.startsWith(`# ${clinic.title}`)).toBe(true);
  });

  it('Targets section lists exactly the batch', () => {
    expect(sectionBody(user, '## Targets to map now')).toBe(CLINIC_KEYS.map((k) => `- ${k}`).join('\n'));
    const two = buildMappingsMessages(clinic, { answered }, analysis, components, ['R3', 'R3#1'])[1]!.content;
    expect(sectionBody(two, '## Targets to map now')).toBe('- R3\n- R3#1');
  });

  it('answers section only with answers; project details and requirement details shown when set', () => {
    expect(buildMappingsMessages(clinic, { answered: [] }, analysis, components, ['R1'])[1]!.content).not.toContain('## Questions already answered');
    const c = clone(clinic);
    c.project_details = { scope_exclusions: 'Không có thanh toán.', external_systems: null, data_context: null };
    c.functional_requirements[0]!.details = { trigger: 'Khi bệnh nhân bấm đặt.', data: null, business_rules: null, exceptions: null };
    const text = buildMappingsMessages(c, { answered: [] }, analysis, components, ['R1'])[1]!.content;
    expect(text).toContain('## Project details');
    expect(text).toContain('Không có thanh toán.');
    expect(text).toContain('Khi bệnh nhân bấm đặt.');
  });

  it('component without operation shows (none), null rationale shows (not provided)', () => {
    const c = clone(components);
    c.components[0]!.operationIds = [];
    c.components[0]!.boundaryRationale = null;
    const text = buildMappingsMessages(clinic, { answered: [] }, analysis, c, ['R1'])[1]!.content;
    expect(text).toContain('operations: (none)');
    expect(text).toContain('boundary rationale: (not provided)');
  });

  it('mama-crm: every requirement and component is present', () => {
    const text = buildMappingsMessages(mamaCrm, { answered: [] }, mamaAnalysis, mamaComponents, ['R1'])[1]!.content;
    for (const r of requirementsOf(mamaCrm)) {
      expect(text).toContain(`[${r.id}]`);
      expect(text).toContain(r.text);
    }
    for (const c of mamaComponents.components) {
      expect(text).toContain(c.name);
      for (const r of c.responsibilities) expect(text).toContain(`[${r.id}] ${r.text}`);
    }
  });

  it('system prompt states each point', () => {
    for (const w of ['`target`', '`primaryResponsibilityIds`', '`supportingResponsibilityIds`', '`status`', '`uncovered`', '`covered`', '`partial`', '`not_covered`', '`system_wide`', 'Do not invent']) {
      expect(system).toContain(w);
    }
    for (const phrase of ['exactly one record for each listed target', 'Never put the same id in both', 'several components', 'is not by itself coverage', 'Required for `partial` and `not_covered`', 'do not propose changes to the components']) {
      expect(system).toContain(phrase);
    }
    expect(system).not.toMatch(/unknown/i);
  });

  it('what can be uncovered: the shared rule, right after the statuses it explains, below the definitions it points to', () => {
    // Runs of 27/12/2026: NFR-SEC-002 of mama-crm was partial in 5 of 10 only for its "at most 90 minutes", NFR-USA-001 of biking2 in 3 of 10 only for how
    // easy an entry is, while NFR-PERF-001 of mama-crm was system_wide in 9 of 10, also in the 3 where nothing imports scanned documents.
    const lines = system.split('\n');
    expect(lines[lines.findIndex((l) => l.startsWith('- `status`:')) + 1]).toBe(`- ${COVERAGE_RULE}`);
    expect(system.indexOf(definitions('responsibility', 'systemWide'))).toBeGreaterThan(0);
    expect(system.indexOf(definitions('responsibility', 'systemWide'))).toBeLessThan(system.indexOf(COVERAGE_RULE));
  });

  it('system prompt names no term of an evaluation case', () => {
    expect(system).not.toMatch(/campaign|mandator|biker|bicycle|odometer|auditor|clinic|patient|slot|booking|phòng khám|bệnh nhân/iu);
  });
});

// ---------------------------------------------------------------------------
describe('normalize.ts', () => {
  const known = { targetKeys: ['R1', 'R1#1', 'R2'], responsibilityIds: ['C1.R1', 'C1.R2'] };
  const norm = (raw: Record<string, unknown>, k = known) => normalizeMapping(raw, k) as Record<string, unknown>;

  it('trims target and uncovered', () => {
    const out = norm(rec({ target: ' R2 ', uncovered: '  Thiếu.  ' }));
    expect(out.target).toBe('R2');
    expect(out.uncovered).toBe('Thiếu.');
  });
  it('one string becomes a one-element list', () => {
    const out = norm(rec({ primaryResponsibilityIds: 'C1.R1', supportingResponsibilityIds: ' C1.R2 ' }));
    expect(out.primaryResponsibilityIds).toEqual(['C1.R1']);
    expect(out.supportingResponsibilityIds).toEqual(['C1.R2']);
  });
  it('missing and null lists become []', () => {
    const { primaryResponsibilityIds: _p, ...without } = rec();
    const out = norm({ ...without, supportingResponsibilityIds: null });
    expect(out.primaryResponsibilityIds).toEqual([]);
    expect(out.supportingResponsibilityIds).toEqual([]);
  });
  it('removes empty strings and repeats, keeping first occurrence and order', () => {
    expect(norm(rec({ primaryResponsibilityIds: ['C1.R2', '', ' ', 'C1.R1', 'c1.r2', 'C1.R1'] })).primaryResponsibilityIds).toEqual(['C1.R2', 'C1.R1']);
  });
  it('known spelling replaces a case or whitespace variant; unknown stays trimmed', () => {
    const out = norm(rec({ target: ' r1#1 ', primaryResponsibilityIds: [' c1.r1 ', 'C9.R1 '] }));
    expect(out.target).toBe('R1#1');
    expect(out.primaryResponsibilityIds).toEqual(['C1.R1', 'C9.R1']);
    expect(norm(rec({ target: ' R9 ' })).target).toBe('R9');
  });
  it('an exact match wins over a case-insensitive one', () => {
    const k = { targetKeys: ['R1', 'r1'], responsibilityIds: ['A', 'a'] };
    expect(norm(rec({ target: 'r1', primaryResponsibilityIds: ['a'] }), k)).toMatchObject({ target: 'r1', primaryResponsibilityIds: ['a'] });
  });
  it.each([[''], ['  '], [null]])('uncovered %j becomes null; missing too', (value) => {
    expect(norm(rec({ uncovered: value })).uncovered).toBeNull();
    const { uncovered: _u, ...without } = rec();
    expect(norm(without).uncovered).toBeNull();
  });
  it.each([
    [' Covered ', 'covered'],
    ['Not Covered', 'not_covered'],
    ['not-covered', 'not_covered'],
    ['system-wide', 'system_wide'],
    ['SYSTEM WIDE', 'system_wide'],
  ])('status %j folds to %s without a mark', (value, expected) => {
    const out = norm(rec({ status: value }));
    expect(out.status).toBe(expected);
    expect('replaced' in out).toBe(false);
  });
  it('a status outside the four becomes unknown with a mark', () => {
    expect(norm(rec({ status: 'maybe' }))).toMatchObject({ status: 'unknown', replaced: { status: 'maybe' } });
    expect(norm(rec({ status: 'unknown' }))).toMatchObject({ status: 'unknown', replaced: { status: 'unknown' } });
  });
  it('a non-string or missing status passes on', () => {
    expect(norm(rec({ status: 7 })).status).toBe(7);
    const { status: _s, ...without } = rec();
    expect('status' in norm(without)).toBe(false);
  });
  it('drops a raw replaced key, keeps other unknown keys', () => {
    const out = norm(rec({ replaced: { status: 'x' }, extra: 1 }));
    expect('replaced' in out).toBe(false);
    expect(out.extra).toBe(1);
  });
  it.each([['x'], [null], [undefined], [7], [[]]])('non-object %j comes back as is', (raw) => {
    expect(normalizeMapping(raw, known)).toBe(raw);
  });
  it('non-string members stay; a list field holding a number passes on', () => {
    expect(norm(rec({ primaryResponsibilityIds: [7, 'C1.R1'] })).primaryResponsibilityIds).toEqual([7, 'C1.R1']);
    expect(norm(rec({ primaryResponsibilityIds: 5 })).primaryResponsibilityIds).toBe(5);
  });
  it('does not mutate and returns a new object', () => {
    const raw = deepFreeze(rec({ target: ' r1 ', status: 'maybe', primaryResponsibilityIds: 'c1.r1' }));
    const out = normalizeMapping(raw, known);
    expect(out).not.toBe(raw);
    expect(raw.target).toBe(' r1 ');
  });
  it('normalizeMappings: null for undefined data and a non-list; each member otherwise', () => {
    expect(normalizeMappings(undefined, known)).toBeNull();
    expect(normalizeMappings({ mappings: 'x' }, known)).toBeNull();
    expect(normalizeMappings({ mappings: [rec({ target: ' r2 ' }), 'x'] }, known)).toEqual([expect.objectContaining({ target: 'R2' }), 'x']);
  });
});

// ---------------------------------------------------------------------------
describe('step.ts: calls', () => {
  it('clinic default: one call with the 15 keys', async () => {
    const { result, calls } = await run([full(CLINIC_KEYS)]);
    expect(result.calls).toBe(1);
    const call = calls[0]!;
    expect(call.step).toBe('4-mapping');
    expect(call.name).toBe('mappings-1');
    expect(toProviderSchema(call.schema)).toEqual(toProviderSchema(buildMappingsSchema(CLINIC_KEYS, CLINIC_IDS)));
    expect(call.messages).toEqual(buildMappingsMessages(clinic, { answered }, analysis, components, CLINIC_KEYS));
  });

  it('mama-crm default: 3 calls of 20, 20 and 11 keys', async () => {
    const fake = fakeLlm([(call) => full(keysOfCall(call))]);
    const result = await mapRequirements(mamaCrm, mamaAnalysis, mamaComponents, { artefactDir: dir }, fake.deps);
    const ids = requirementsOf(mamaCrm).map((r) => r.id);
    expect(fake.calls.map((c) => c.name)).toEqual(['mappings-1', 'mappings-2', 'mappings-3']);
    expect(fake.calls.map(keysOfCall)).toEqual([ids.slice(0, 20), ids.slice(20, 40), ids.slice(40)]);
    fake.calls.forEach((c) => expect(sectionBody(c.messages[1]!.content, '## Targets to map now')).toBe(keysOfCall(c).map((k) => `- ${k}`).join('\n')));
    expect(result.output.mappings).toHaveLength(51);
  });

  it('batchSize keeps a requirement with its criteria', async () => {
    const two = await run([(call) => full(keysOfCall(call))], { batchSize: 2 });
    expect(two.calls.map((c) => keysOfCall(c).length)).toEqual([6, 6, 3]);
    const one = await run([(call) => full(keysOfCall(call))], { batchSize: 1 });
    expect(one.calls.map((c) => keysOfCall(c).length)).toEqual([3, 3, 3, 3, 3]);
  });

  it('passes sample, reasoningEffort and useCache only when given', async () => {
    const given = await run([full(CLINIC_KEYS)], { sample: 2, reasoningEffort: 'high', useCache: false });
    expect(given.calls[0]).toMatchObject({ sample: 2, reasoningEffort: 'high', useCache: false });
    const none = await run([full(CLINIC_KEYS)]);
    for (const k of ['sample', 'reasoningEffort', 'useCache']) expect(k in none.calls[0]!).toBe(false);
  });

  it('calls never overlap', async () => {
    const track = { inFlight: 0, max: 0 };
    await run([(call) => full(keysOfCall(call))], { batchSize: 2 }, { track });
    expect(track.max).toBe(1);
  });

  it.each([0, -2, 1.5, NaN])('batchSize %s rejects before any call', async (batchSize) => {
    const fake = fakeLlm([full(CLINIC_KEYS)]);
    await expect(mapRequirements(clinic, analysis, components, { artefactDir: dir, batchSize }, fake.deps)).rejects.toThrow(/batchSize/);
    expect(fake.calls).toHaveLength(0);
  });

  it('mutates none of its arguments', async () => {
    const [i, a, c, o] = [deepFreeze(clone(clinic)), deepFreeze(clone(analysis)), deepFreeze(clone(components)), deepFreeze({ answered: clone(answered), artefactDir: dir })];
    const fake = fakeLlm([full(CLINIC_KEYS)]);
    const result = await mapRequirements(i, a, c, o, fake.deps);
    expect(result.ok).toBe(true);
    expect(i).toEqual(clinic);
    expect(c).toEqual(components);
  });
});

// ---------------------------------------------------------------------------
describe('rules.ts', () => {
  it('RULES has exactly the 13 ids', () => {
    expect(Object.values(RULES).sort()).toEqual(
      [
        'STEP4-SCHEMA', 'STEP4-UNKNOWN-VALUE', 'STEP4-UNKNOWN-TARGET', 'STEP4-UNKNOWN-RESPONSIBILITY', 'STEP4-DUPLICATE-TARGET', 'STEP4-ROLE-CONFLICT',
        'STEP4-NO-RESPONSIBILITY', 'STEP4-NO-GAP-TEXT', 'STEP4-GAP-ON-COVERED', 'STEP4-UNMAPPED', 'STEP4-UNUSED-RESPONSIBILITY', 'STEP4-EMPTY-INPUT', 'STEP4-EMPTY-RESULT',
      ].sort(),
    );
    for (const id of Object.values(RULES)) expect(id).toMatch(/^STEP4-[A-Z-]+$/);
  });

  it('SCHEMA: bad records are dropped with a warning, a good neighbour stays', async () => {
    const { result } = await run([maps('x', rec({ extra: 1 }), (({ status: _s, ...r }) => r)(rec()), rec({ target: 'R2' }))]);
    const found = byRule(result.findings, RULES.SCHEMA);
    expect(found.map((f) => [f.severity, f.path, f.recordId])).toEqual([
      ['warning', '/mappings/0', undefined],
      ['warning', '/mappings/1', undefined],
      ['warning', '/mappings/2', undefined],
    ]);
    expect(result.output.mappings.map((m) => m.target.requirementId)).toEqual(['R2']);
  });

  it('SCHEMA: mappings not an array is blocking', async () => {
    const { result } = await run([{ mappings: 'x' }]);
    const found = byRule(result.findings, RULES.SCHEMA);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'blocking', path: '/mappings' });
    expect(result.ok).toBe(false);
    expect(result.output.mappings).toEqual([]);
  });

  it('UNKNOWN-VALUE: a replaced status keeps the record as unknown', async () => {
    const { result } = await run([maps(rec({ status: 'maybe' }))]);
    const f = byRule(result.findings, RULES.UNKNOWN_VALUE);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'warning', path: '/mappings/0/status', recordId: 'M1' });
    expect(f[0]!.message).toContain('maybe');
    expect(result.output.mappings[0]!.status).toBe('unknown');
    expect(byRule(result.findings, RULES.NO_RESPONSIBILITY)).toHaveLength(0);
    expect(byRule(result.findings, RULES.NO_GAP_TEXT)).toHaveLength(0);
  });

  it('UNKNOWN-TARGET: dropped, no recordId', async () => {
    const { result } = await run([maps(rec({ target: 'R9' }))]);
    const f = byRule(result.findings, RULES.UNKNOWN_TARGET);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'warning', path: '/mappings/0/target' });
    expect(f[0]!.recordId).toBeUndefined();
    expect(f[0]!.message).toContain('R9');
    expect(result.output.mappings).toEqual([]);
  });

  it('UNKNOWN-RESPONSIBILITY: the id is removed in both lists', async () => {
    const { result } = await run([maps(rec({ primaryResponsibilityIds: ['C9.R1', 'C1.R1'], supportingResponsibilityIds: ['C1.R2', 'C8.R1'] }))]);
    const f = byRule(result.findings, RULES.UNKNOWN_RESPONSIBILITY);
    expect(f.map((x) => [x.severity, x.path, x.recordId])).toEqual([
      ['warning', '/mappings/0/primaryResponsibilityIds/0', 'M1'],
      ['warning', '/mappings/0/supportingResponsibilityIds/1', 'M1'],
    ]);
    expect(f[0]!.message).toContain('C9.R1');
    expect(result.output.mappings[0]).toMatchObject({ primaryResponsibilityIds: ['C1.R1'], supportingResponsibilityIds: ['C1.R2'] });
  });

  it('DUPLICATE-TARGET: later record dropped', async () => {
    const { result } = await run([maps(rec(), rec({ primaryResponsibilityIds: ['C1.R2'] }))]);
    const f = byRule(result.findings, RULES.DUPLICATE_TARGET);
    expect(f.map((x) => [x.severity, x.path, x.recordId])).toEqual([['info', '/mappings/1/target', undefined]]);
    expect(result.output.mappings).toHaveLength(1);
    expect(result.output.mappings[0]!.primaryResponsibilityIds).toEqual(['C1.R1']);
  });

  it('DUPLICATE-TARGET across batches, with the global index', async () => {
    const { result } = await run([maps(rec({ target: 'R1' }), rec({ target: 'R1#1' })), maps(rec({ target: 'R1' }), rec({ target: 'R2' })), maps()], { batchSize: 2 });
    const f = byRule(result.findings, RULES.DUPLICATE_TARGET);
    expect(f.map((x) => x.path)).toEqual(['/mappings/2/target']);
    expect(result.output.mappings.map((m) => m.id)).toEqual(['M1', 'M2', 'M3']);
  });

  it('ROLE-CONFLICT: removed from supporting only', async () => {
    const { result } = await run([maps(rec({ supportingResponsibilityIds: ['C1.R1', 'C1.R2'] }))]);
    const f = byRule(result.findings, RULES.ROLE_CONFLICT);
    expect(f.map((x) => [x.severity, x.path, x.recordId])).toEqual([['info', '/mappings/0/supportingResponsibilityIds/0', 'M1']]);
    expect(result.output.mappings[0]).toMatchObject({ primaryResponsibilityIds: ['C1.R1'], supportingResponsibilityIds: ['C1.R2'] });
  });

  it('NO-RESPONSIBILITY: covered by nobody becomes unknown, also after an unknown id; partial keeps its gap; not for the other statuses', async () => {
    const { result } = await run([
      maps(
        rec({ target: 'R1', primaryResponsibilityIds: [] }),
        rec({ target: 'R2', status: 'partial', primaryResponsibilityIds: [], uncovered: 'Thiếu.' }),
        rec({ target: 'R3', primaryResponsibilityIds: ['C9.R1'] }),
        rec({ target: 'R4', status: 'not_covered', primaryResponsibilityIds: [], uncovered: 'Thiếu.' }),
        rec({ target: 'R5', status: 'system_wide', primaryResponsibilityIds: [] }),
      ),
    ]);
    const f = byRule(result.findings, RULES.NO_RESPONSIBILITY);
    expect(f.map((x) => [x.severity, x.path, x.recordId])).toEqual([
      ['warning', '/mappings/0/primaryResponsibilityIds', 'M1'],
      ['warning', '/mappings/1/primaryResponsibilityIds', 'M2'],
      ['warning', '/mappings/2/primaryResponsibilityIds', 'M3'],
    ]);
    // clinic run of 2026-12-26: 3 of 15 targets were called covered with no responsibility named, and counted as covered.
    expect(result.output.mappings.map((m) => m.status)).toEqual(['unknown', 'partial', 'unknown', 'not_covered', 'system_wide']);
    expect(result.output.coverage).toMatchObject({ covered: 0, unknown: 2 });
  });

  it('NO-GAP-TEXT: partial and not_covered without uncovered', async () => {
    const { result } = await run([maps(rec({ status: 'partial' }), rec({ target: 'R2', status: 'not_covered', primaryResponsibilityIds: [] }))]);
    const f = byRule(result.findings, RULES.NO_GAP_TEXT);
    expect(f.map((x) => [x.severity, x.path, x.recordId])).toEqual([
      ['warning', '/mappings/0/uncovered', 'M1'],
      ['warning', '/mappings/1/uncovered', 'M2'],
    ]);
    expect(result.output.mappings).toHaveLength(2);
  });

  it('GAP-ON-COVERED: text cleared; system_wide keeps its text', async () => {
    const { result } = await run([maps(rec({ uncovered: 'Thừa.' }), rec({ target: 'R3', status: 'system_wide', primaryResponsibilityIds: [], uncovered: 'Giữ.' }))]);
    const f = byRule(result.findings, RULES.GAP_ON_COVERED);
    expect(f.map((x) => [x.severity, x.path, x.recordId])).toEqual([['info', '/mappings/0/uncovered', 'M1']]);
    expect(result.output.mappings.map((m) => m.uncovered)).toEqual([null, 'Giữ.']);
  });

  it('UNMAPPED: one warning per missing key in input order', async () => {
    const keys = CLINIC_KEYS.filter((k) => k !== 'R3#2' && k !== 'R5');
    const { result } = await run([full(keys)]);
    const f = byRule(result.findings, RULES.UNMAPPED);
    expect(f.map((x) => [x.severity, x.path])).toEqual([['warning', '/mappings'], ['warning', '/mappings']]);
    expect(f[0]!.message).toContain('R3#2');
    expect(f[1]!.message).toContain('R5');
    expect(f.every((x) => x.recordId === undefined)).toBe(true);
    expect(byRule((await run([full(CLINIC_KEYS)])).result.findings, RULES.UNMAPPED)).toHaveLength(0);
  });

  it('UNMAPPED: a key of batch 1 answered in batch 2 is not reported', async () => {
    const { result } = await run([maps(rec({ target: 'R1' }), rec({ target: 'R1#1' }), rec({ target: 'R1#2' })), full(CLINIC_KEYS.slice(3))], { batchSize: 2 });
    expect(byRule(result.findings, RULES.UNMAPPED)).toHaveLength(0);
    const second = await run([maps(rec({ target: 'R1' }), rec({ target: 'R1#1' }), rec({ target: 'R2' })), full(CLINIC_KEYS.slice(3))], { batchSize: 2 });
    expect(byRule(second.result.findings, RULES.UNMAPPED)).toHaveLength(1);
  });

  it('UNUSED-RESPONSIBILITY: one info per unlisted responsibility; external systems are skipped', async () => {
    const { result } = await run([maps(...CLINIC_KEYS.map((target) => rec({ target, status: 'system_wide', primaryResponsibilityIds: CLINIC_IDS.filter((id) => id !== 'C2.R3') })))]);
    const f = byRule(result.findings, RULES.UNUSED_RESPONSIBILITY);
    expect(f.map((x) => [x.severity, x.path])).toEqual([['info', '/mappings']]);
    expect(f[0]!.message).toContain('C2.R3');
    const external = clone(components);
    external.components[1]!.kind = 'external_system';
    const fake = fakeLlm([maps(rec())]);
    const second = await mapRequirements(clinic, analysis, external, { artefactDir: dir }, fake.deps);
    const ids = byRule(second.findings, RULES.UNUSED_RESPONSIBILITY).map((x) => x.message);
    expect(ids.some((m) => m.includes('C2.R1'))).toBe(false);
    expect(ids.some((m) => m.includes('C3.R1'))).toBe(true);
  });

  it('finding order for one record follows the check order and every finding parses', async () => {
    const { result } = await run([maps(rec({ status: 'maybe', primaryResponsibilityIds: ['C9.R1', 'C1.R1'], supportingResponsibilityIds: ['C1.R1'] }))]);
    const order = result.findings.filter((f) => f.recordId === 'M1').map((f) => f.ruleId);
    expect(order).toEqual([RULES.UNKNOWN_RESPONSIBILITY, RULES.ROLE_CONFLICT, RULES.UNKNOWN_VALUE]);
    for (const f of result.findings) {
      expect(Finding.safeParse(f).success).toBe(true);
      expect(f.message.length).toBeGreaterThan(0);
    }
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('step.ts: ids and output', () => {
  it('ids follow kept order, a dropped record leaves no gap', async () => {
    const { result } = await run([maps(rec({ target: 'R1' }), rec({ target: 'R9' }), rec({ target: 'R2', status: 'partial' }))]);
    expect(result.output.mappings.map((m) => m.id)).toEqual(['M1', 'M2']);
    expect(byRule(result.findings, RULES.NO_GAP_TEXT)[0]!.recordId).toBe('M2');
  });

  it('componentIds are the distinct owners, primary first', async () => {
    const { result } = await run([
      maps(
        rec({ target: 'R1', primaryResponsibilityIds: ['C1.R1'], supportingResponsibilityIds: ['C2.R3', 'C1.R2'] }),
        rec({ target: 'R2', primaryResponsibilityIds: ['C3.R1', 'C1.R1'], supportingResponsibilityIds: ['C2.R1'] }),
      ),
    ]);
    expect(result.output.mappings.map((m) => m.componentIds)).toEqual([['C1', 'C2'], ['C3', 'C1', 'C2']]);
  });

  it('target is a SourceRef; unmapped and coverage are derived', async () => {
    const { result } = await run([
      maps(
        rec({ target: 'R1#2' }),
        rec({ target: 'R2#1' }),
        rec({ target: 'R2#2', status: 'partial', uncovered: 'Thiếu.' }),
        rec({ target: 'R1', status: 'not_covered', primaryResponsibilityIds: [], uncovered: 'Thiếu.' }),
        rec({ target: 'R3', status: 'system_wide', primaryResponsibilityIds: [] }),
        rec({ target: 'R4', status: 'maybe' }),
      ),
    ]);
    const { output } = result;
    expect(output.mappings[0]!.target).toEqual({ requirementId: 'R1', criterionIndex: 1 });
    expect(output.unmapped).toEqual(CLINIC_KEYS.filter((k) => !['R1#2', 'R2#1', 'R2#2', 'R1', 'R3', 'R4'].includes(k)).map((k) => buildTargetTable(clinic).refs.get(k)));
    expect(output.coverage).toEqual({ targets: 15, mapped: 6, unmapped: 9, covered: 2, partial: 1, notCovered: 1, systemWide: 1, unknown: 1, criterionTargets: 10, criterionCovered: 2 });
    expect(MappingOutput.safeParse(output).success).toBe(true);
    expect(JSON.stringify(output)).not.toContain('replaced');
  });
});

// ---------------------------------------------------------------------------
describe('step.ts: result and failure paths', () => {
  const noWarnings = (r: { findings: Finding[] }, id: string) => expect(byRule(r.findings, id)).toHaveLength(0);
  const okMatches = (r: { ok: boolean; findings: Finding[] }) => expect(r.ok).toBe(!r.findings.some((f) => f.severity === 'blocking'));

  it('clean 3-batch run sums usage and latency', async () => {
    const { result } = await run([(call) => full(keysOfCall(call))], { batchSize: 2 });
    expect(result).toMatchObject({ ok: true, calls: 3, latencyMs: 15 });
    expect(result.usage).toEqual({ promptTokens: 300, completionTokens: 120, totalTokens: 420, reasoningTokens: 75, cachedTokens: null });
  });

  it('usage sums a null token count with a number as the number', async () => {
    const usages = [
      { ...USAGE, reasoningTokens: null, cachedTokens: 7 },
      { ...USAGE, reasoningTokens: 25, cachedTokens: null },
    ];
    let n = 0;
    const callStructured = async (call: StructuredCall): Promise<StructuredResult> => ({ ok: true, data: full(keysOfCall(call)), findings: [], usage: usages[n++]!, latencyMs: 1, attempts: 1, cached: false });
    const result = await mapRequirements(clinic, analysis, components, { artefactDir: dir, batchSize: 3 }, { callStructured });
    expect(result.usage.reasoningTokens).toBe(25);
    expect(result.usage.cachedTokens).toBe(7);
  });

  const noResp = ComponentsOutput.parse({ components: components.components.map((c) => ({ ...c, responsibilities: [] })) });
  it.each([['no component', { components: [] }], ['empty responsibility lists', noResp]])('EMPTY-INPUT with %s: no call', async (_n, comps) => {
    const fake = fakeLlm([full(CLINIC_KEYS)]);
    const result = await mapRequirements(clinic, analysis, comps, { artefactDir: dir }, fake.deps);
    expect(fake.calls).toHaveLength(0);
    expect(result.findings).toEqual([{ ruleId: 'STEP4-EMPTY-INPUT', severity: 'blocking', path: '', message: expect.any(String) }]);
    expect(result).toMatchObject({ ok: false, calls: 0, latencyMs: 0, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, reasoningTokens: null, cachedTokens: null } });
    expect(result.output.mappings).toEqual([]);
    expect(result.output.unmapped).toHaveLength(15);
    expect(result.output.coverage).toEqual({ targets: 15, mapped: 0, unmapped: 15, covered: 0, partial: 0, notCovered: 0, systemWide: 0, unknown: 0, criterionTargets: 10, criterionCovered: 0 });
  });

  it('second call fails: stop, keep batch 1, no set-level rules', async () => {
    const first = maps(rec({ target: 'R1' }), rec({ target: 'R1#1' }));
    const { result, calls } = await run([first, 'fail'], { batchSize: 2 });
    expect(calls).toHaveLength(2);
    expect(result.ok).toBe(false);
    expect(byRule(result.findings, 'LLM-TIMEOUT')).toHaveLength(1);
    expect(result.output.mappings.map((m) => m.target.requirementId)).toEqual(['R1', 'R1']);
    noWarnings(result, RULES.UNUSED_RESPONSIBILITY);
    noWarnings(result, RULES.EMPTY_RESULT);
    expect(byRule(result.findings, RULES.UNMAPPED).map((f) => CLINIC_KEYS.find((k) => f.message.includes(` ${k},`)))).toEqual(['R1#2', 'R2', 'R2#1', 'R2#2']);
    okMatches(result);
  });

  it('first call fails: only the wrapper finding', async () => {
    const { result } = await run(['fail']);
    expect(result.findings.map((f) => f.ruleId)).toEqual(['LLM-TIMEOUT']);
    expect(result.output.mappings).toEqual([]);
    okMatches(result);
  });

  it('mappings not a list in batch 2: blocking SCHEMA, stop', async () => {
    const { result, calls } = await run([maps(rec({ target: 'R1' })), { mappings: 1 }], { batchSize: 2 });
    expect(calls).toHaveLength(2);
    const f = byRule(result.findings, RULES.SCHEMA);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'blocking', path: '/mappings' });
    expect(result.output.mappings).toHaveLength(1);
    noWarnings(result, RULES.UNUSED_RESPONSIBILITY);
    noWarnings(result, RULES.EMPTY_RESULT);
    okMatches(result);
  });

  it('every batch empty: EMPTY-RESULT last, after UNMAPPED and UNUSED-RESPONSIBILITY', async () => {
    const { result } = await run([maps()]);
    const rules = result.findings.map((f) => f.ruleId);
    expect(rules.filter((r) => r === RULES.UNMAPPED)).toHaveLength(15);
    expect(rules.filter((r) => r === RULES.UNUSED_RESPONSIBILITY)).toHaveLength(9);
    expect(rules[rules.length - 1]).toBe(RULES.EMPTY_RESULT);
    expect(result.findings[rules.length - 1]).toMatchObject({ severity: 'blocking', path: '/mappings' });
    expect(result.ok).toBe(false);
  });

  it('a non-blocking wrapper finding comes first and changes nothing', async () => {
    const info: Finding = { ruleId: 'LLM-FENCED-JSON', severity: 'info', path: '', message: 'Fenced.' };
    const { result } = await run([full(CLINIC_KEYS)], {}, { findings: [info] });
    expect(result.findings[0]).toEqual(info);
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('artefacts', () => {
  const readAll = () => ({ input: readOut('input.json'), normalized: readOut('normalized.json'), output: readOut('output.json'), findings: readOut('findings.json') });

  it('a clean run writes the four files and a sub-directory per call', async () => {
    const { result, calls } = await run([(call) => full(keysOfCall(call)), maps(rec({ target: 'R4', status: 'maybe' }))], { batchSize: 2 }, { writeFiles: true });
    expect(calls.map((c) => c.artefactDir)).toEqual([join(dir, 'mappings-1'), join(dir, 'mappings-2'), join(dir, 'mappings-3')]);
    for (const n of [1, 2, 3]) expect(existsSync(join(dir, `mappings-${n}`, 'raw.json'))).toBe(true);
    const a = readAll();
    expect(a.input).toEqual({ input: clinic, answered, assumed: [], analysis, components });
    expect(a.output).toEqual({ ...result.output, calls: result.calls });
    expect(a.findings).toEqual(result.findings);
    expect(a.normalized.mappings.length).toBeGreaterThan(0);
  });

  it('normalized.json keeps the replaced mark', async () => {
    await run([maps(rec({ status: 'maybe' }))]);
    expect(readOut('normalized.json').mappings[0].replaced).toEqual({ status: 'maybe' });
  });

  it('creates a nested artefact directory', async () => {
    const nested = join(dir, 'a', 'b');
    const fake = fakeLlm([full(CLINIC_KEYS)]);
    await mapRequirements(clinic, analysis, components, { artefactDir: nested }, fake.deps);
    expect(existsSync(join(nested, 'findings.json'))).toBe(true);
  });

  it.each([
    ['no responsibility', () => mapRequirements(clinic, analysis, { components: [] }, { artefactDir: dir }, fakeLlm([maps()]).deps), []],
    ['first call fails', () => run(['fail']).then((r) => r.result), []],
    ['mappings not a list', () => run([{ mappings: 1 }]).then((r) => r.result), []],
    ['later call fails', () => run([maps(rec()), 'fail'], { batchSize: 2 }).then((r) => r.result), ['mappings']],
    ['nothing kept', () => run([maps()]).then((r) => r.result), []],
  ] as const)('failure path %s writes all four files', async (_name, go, _x) => {
    const result = await go();
    const a = readAll();
    expect(Array.isArray(a.normalized.mappings)).toBe(true);
    expect(a.output).toEqual({ ...result.output, calls: result.calls });
    expect(a.findings).toEqual(result.findings);
    expect(a.input.input.title).toBe(clinic.title);
  });
});

// ---------------------------------------------------------------------------
describe('clinic gold fixture', () => {
  const gold = readJson('clinic/gold/4-mapping.json');
  const output = MappingOutput.parse(gold.output);
  const owners = new Map(components.components.flatMap((c) => c.responsibilities.map((r) => [r.id, c.id] as const)));
  const keyOf = (m: MappingRecord) => targetKey(m.target.requirementId, m.target.criterionIndex);
  const at = (key: string) => output.mappings.find((m) => keyOf(m) === key)!;

  it('has a Vietnamese note and parses', () => {
    expect(gold.note).toContain('viết tay');
    expect(gold.note).toContain('chủ đồ án review');
  });

  it('maps each clinic target exactly once, in order', () => {
    expect(output.mappings.map(keyOf)).toEqual(CLINIC_KEYS);
    expect(output.mappings.map((m) => m.id)).toEqual(CLINIC_KEYS.map((_, i) => `M${i + 1}`));
  });

  it('references exist and derived fields agree', () => {
    for (const m of output.mappings) {
      for (const id of [...m.primaryResponsibilityIds, ...m.supportingResponsibilityIds]) expect(owners.has(id)).toBe(true);
      expect(m.componentIds).toEqual([...new Set([...m.primaryResponsibilityIds, ...m.supportingResponsibilityIds].map((id) => owners.get(id)!))]);
      expect(m.uncovered !== null).toBe(m.status === 'partial' || m.status === 'not_covered');
    }
    expect(output.unmapped).toEqual([]);
    const count = (s: string) => output.mappings.filter((m) => m.status === s).length;
    const isCriterion = (m: MappingRecord) => m.target.criterionIndex !== null;
    expect(output.coverage).toEqual({
      targets: 15,
      mapped: output.mappings.length,
      unmapped: 0,
      covered: count('covered'),
      partial: count('partial'),
      notCovered: count('not_covered'),
      systemWide: count('system_wide'),
      unknown: count('unknown'),
      criterionTargets: CLINIC_KEYS.filter((k) => k.includes('#')).length,
      criterionCovered: output.mappings.filter((m) => isCriterion(m) && m.status === 'covered').length,
    });
  });

  it('spot checks', () => {
    expect(at('R1#1').primaryResponsibilityIds).toEqual(['C1.R1']);
    expect(at('R1#2').primaryResponsibilityIds).toEqual(['C1.R2']);
    expect(at('R4#1').primaryResponsibilityIds).toEqual(['C2.R1']);
    expect(at('R4#2').primaryResponsibilityIds).toEqual(['C2.R2']);
    expect(at('R2').status).toBe('partial');
    for (const k of ['R3', 'R3#1', 'R3#2', 'R5', 'R5#1', 'R5#2']) expect(at(k).status).toBe('system_wide');
  });

  it('round trip through the step gives the same output with no blocking or warning finding', async () => {
    const answer = { mappings: output.mappings.map((m) => ({ target: keyOf(m), status: m.status, primaryResponsibilityIds: m.primaryResponsibilityIds, supportingResponsibilityIds: m.supportingResponsibilityIds, uncovered: m.uncovered })) };
    const fake = fakeLlm([answer]);
    const result = await mapRequirements(clinic, analysis, components, { answered, artefactDir: dir }, fake.deps);
    expect(result.output).toEqual(output);
    expect(result.ok).toBe(true);
    expect(fake.calls).toHaveLength(1);
    expect(result.findings.filter((f) => f.severity !== 'info')).toEqual([]);
  });

  it('expectation files', () => {
    const clinicExpect = readJson('clinic/gold/4-mapping.expect.json');
    expect(Object.keys(clinicExpect).sort()).toEqual(['maxUnmapped', 'minCriterionCovered', 'note', 'samples']);
    expect([clinicExpect.maxUnmapped, clinicExpect.minCriterionCovered, clinicExpect.samples]).toEqual([0, 4, 3]);
    expect(clinicExpect.note).toContain('chưa được đo');
    const mamaExpect = readJson('mama-crm/gold/4-mapping.expect.json');
    expect(Object.keys(mamaExpect).sort()).toEqual(['maxUnmapped', 'note']);
    expect(mamaExpect.maxUnmapped).toBe(0);
    expect(mamaExpect.note).toContain('provisional');
    expect(output.unmapped.length).toBeLessThanOrEqual(clinicExpect.maxUnmapped);
    expect(output.coverage.criterionCovered).toBeGreaterThanOrEqual(clinicExpect.minCriterionCovered);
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
      if (file.pathname.includes('/steps/4-mapping/')) continue;
      // pipeline/ is the one place that knows the order of the steps (CLAUDE.md).
      if (file.pathname.includes('/src/pipeline/')) continue;
      for (const s of specifiers(readFileSync(file, 'utf8'))) expect(s, file.pathname).not.toContain('4-mapping');
    }
  });
});
