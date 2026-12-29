import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnsweredClarification } from '../../contracts/clarification.js';
import { ComponentsOutput } from '../../contracts/components.js';
import { Finding } from '../../contracts/finding.js';
import { SystemInput } from '../../contracts/input.js';
import { BEFORE_EDIT, ConcernKind, ConcernRecord, InteractionRecord, InteractionsOutput, ScenarioKind, ScenarioRecord, ScenarioStatus } from '../../contracts/interactions.js';
import { ASSUMED_ANSWERS_RULE, ASSUMED_ANSWERS_TITLE, definitions } from '../../contracts/glossary.js';
import { MappingOutput } from '../../contracts/mapping.js';
import type { ComponentKind } from '../../contracts/model.js';
import type { ChangeRecord } from '../../contracts/restructure.js';
import { WorkflowAnalysis } from '../../contracts/workflows.js';
import { toProviderSchema } from '../../llm/schema.js';
import type { StructuredCall, StructuredResult } from '../../llm/structured.js';
import { buildConcernsSchema, buildModesSchema, buildRecheckedConcernsSchema, buildRecheckedScenariosSchema, buildRelationshipsSchema, buildScenariosSchema, buildSourceTable, LlmRecheckedConcern, LlmRecheckedScenario, sourceKey } from './contract.js';
import { normalizeConcern, normalizeConcerns, normalizeMode, normalizeModes, normalizeRecheckedConcern, normalizeRecheckedConcerns, normalizeRecheckedScenario, normalizeRecheckedScenarios, normalizeRelationship, normalizeRelationships, normalizeScenario, normalizeScenarios } from './normalize.js';
import { buildConcernsMessages, buildModesMessages, buildRecheckedConcernsMessages, buildRecheckedScenariosMessages, buildRelationshipsMessages, buildScenariosMessages } from './prompt.js';
import { checkGraph, checkSize, RULES } from './rules.js';
import { analyseInteractions, type PreviousInteractions, touchedScenarios } from './step.js';

const readJson = (path: string): any => JSON.parse(readFileSync(new URL(`../../../cases/${path}`, import.meta.url), 'utf8'));
const clinic = SystemInput.parse(readJson('clinic/input.json'));
const mamaCrm = SystemInput.parse(readJson('mama-crm/input.json'));
const answered: AnsweredClarification[] = readJson('clinic/answers.json').answers;
const analysis = WorkflowAnalysis.parse(readJson('clinic/gold/2-workflows.json').analysis);
const components = ComponentsOutput.parse(readJson('clinic/gold/3-components.json').output);
const mapping = MappingOutput.parse(readJson('clinic/gold/4-mapping.json').output);
const mamaAnalysis = WorkflowAnalysis.parse(readJson('mama-crm/gold/2-workflows.json').analysis);
const mamaComponents = ComponentsOutput.parse(readJson('mama-crm/gold/3-components.json').output);
const mamaMapping = MappingOutput.parse(readJson('mama-crm/gold/4-mapping.json').output);
const gold = InteractionsOutput.parse(readJson('clinic/gold/5-interactions.json').output);

const USAGE = { promptTokens: 100, completionTokens: 40, totalTokens: 140, reasoningTokens: 25, cachedTokens: null };
const CLINIC_KEYS = ['R1', 'R1#1', 'R1#2', 'R2', 'R2#1', 'R2#2', 'R3', 'R3#1', 'R3#2', 'R4', 'R4#1', 'R4#2', 'R5', 'R5#1', 'R5#2'];
const requirementsOf = (input: SystemInput) => [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints];
const REQ_IDS = requirementsOf(clinic).map((r) => r.id);
const COMP_IDS = components.components.map((c) => c.id);
const OP_IDS = analysis.operations.map((o) => o.id);
const WF_IDS = analysis.workflows.map((w) => w.id);
const RESP_IDS = components.components.flatMap((c) => c.responsibilities.map((r) => r.id));

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const keyOf = (ref: { requirementId: string; criterionIndex: number | null }) => sourceKey(ref.requirementId, ref.criterionIndex);

// The gold output as the LLM would answer it.
const goldAnswers = {
  relationships: {
    relationships: gold.relationships.map((r) => ({ from: r.from, to: r.to, capability: r.capability, operationIds: r.operationIds, requirementIds: r.sourceRequirementIds, basis: r.basis, mode: r.mode, rationale: r.rationale })),
  },
  scenarios: {
    scenarios: gold.scenarios.map((s) => ({
      name: s.name,
      workflowId: s.workflowId,
      kind: s.kind,
      sources: s.sources.map(keyOf),
      componentIds: s.componentIds,
      walkthrough: s.walkthrough,
      status: s.status,
      uncovered: s.uncovered,
      assumptions: s.assumptions,
    })),
  },
  concerns: { concerns: gold.concerns.map((c) => ({ kind: c.kind, componentIds: c.componentIds, responsibilityIds: c.responsibilityIds, requirementIds: c.sourceRequirementIds, description: c.description })) },
  // The gold is a first pass: step 7 has added nothing, so there is no mode to judge.
  modes: { modes: [] },
};

const relRec = (o: Record<string, unknown> = {}) => ({ from: 'C3', to: 'C2', capability: 'kiểm tra quyền', operationIds: ['OP3'], requirementIds: ['R4'], basis: 'inferred', mode: 'sync', rationale: 'Vì R4.', ...o });
const scRec = (o: Record<string, unknown> = {}) => ({
  name: 'Xem dữ liệu',
  workflowId: 'W3',
  kind: 'normal',
  sources: ['R4'],
  componentIds: ['C3', 'C2'],
  walkthrough: 'Tra cứu dữ liệu nhờ Kiểm soát truy cập.',
  status: 'covered',
  uncovered: null,
  assumptions: [],
  ...o,
});
const cnRec = (o: Record<string, unknown> = {}) => ({ kind: 'missing_responsibility', componentIds: ['C1'], responsibilityIds: [], requirementIds: ['R2'], description: 'Thiếu quyền hủy.', ...o });
const rels = (...records: unknown[]) => ({ relationships: records });
const scs = (...records: unknown[]) => ({ scenarios: records });
const cns = (...records: unknown[]) => ({ concerns: records });

type Entry = Record<string, unknown> | 'fail';
type Script = Partial<Record<keyof typeof goldAnswers, Entry>>;
interface FakeOptions {
  findings?: Finding[];
  writeFiles?: boolean;
  track?: { inFlight: number; max: number };
}

/** Fake callStructured answering by call name; a missing name gets the gold answer, 'fail' is a timeout. */
function fakeLlm(script: Script = {}, options: FakeOptions = {}) {
  const calls: StructuredCall[] = [];
  const callStructured = async (call: StructuredCall): Promise<StructuredResult> => {
    calls.push(call);
    const name = call.name as keyof typeof goldAnswers;
    const entry = script[name] ?? goldAnswers[name];
    if (options.track) {
      options.track.inFlight++;
      options.track.max = Math.max(options.track.max, options.track.inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      options.track.inFlight--;
    }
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
  dir = mkdtempSync(join(tmpdir(), 'interactions-'));
});

const byRule = (findings: Finding[], ruleId: string) => findings.filter((f) => f.ruleId === ruleId);
const readOut = (name: string, from = dir) => JSON.parse(readFileSync(join(from, name), 'utf8'));
const run = (script: Script = {}, extra: Record<string, unknown> = {}, fakeOptions: FakeOptions = {}) => {
  const fake = fakeLlm(script, fakeOptions);
  return analyseInteractions(clinic, analysis, components, mapping, { answered, artefactDir: dir, ...extra }, fake.deps).then((result) => ({ result, calls: fake.calls }));
};
const enumOf = (call: StructuredCall, list: string, field: string) => {
  const p = (toProviderSchema(call.schema) as any).properties[list].items.properties[field];
  return p.items?.enum ?? p.enum;
};

// ---------------------------------------------------------------------------
describe('contracts/interactions.ts', () => {
  it('parses the gold records and rejects an extra field', () => {
    expect(InteractionRecord.safeParse(gold.relationships[0]).success).toBe(true);
    expect(ScenarioRecord.safeParse(gold.scenarios[0]).success).toBe(true);
    expect(ConcernRecord.safeParse(gold.concerns[0]).success).toBe(true);
    expect(InteractionRecord.safeParse({ ...gold.relationships[0], extra: 1 }).success).toBe(false);
    expect(ScenarioRecord.safeParse({ ...gold.scenarios[0], extra: 1 }).success).toBe(false);
    expect(ConcernRecord.safeParse({ ...gold.concerns[0], extra: 1 }).success).toBe(false);
  });

  it.each(['', '  '])('rejects blank text %j', (blank) => {
    expect(ScenarioRecord.safeParse({ ...gold.scenarios[0], walkthrough: blank }).success).toBe(false);
    expect(ScenarioRecord.safeParse({ ...gold.scenarios[0], uncovered: blank }).success).toBe(false);
    expect(ScenarioRecord.safeParse({ ...gold.scenarios[0], assumptions: [blank] }).success).toBe(false);
    expect(ConcernRecord.safeParse({ ...gold.concerns[0], description: blank }).success).toBe(false);
  });

  it('every enum has unknown', () => {
    for (const e of [ScenarioKind, ScenarioStatus, ConcernKind]) expect(e.options).toContain('unknown');
  });

  it('InteractionsOutput parses empty lists', () => {
    expect(InteractionsOutput.safeParse({ relationships: [], scenarios: [], concerns: [] }).success).toBe(true);
  });

  it('imports only zod, ./model.js and ./workflows.js', () => {
    const text = readFileSync(new URL('../../contracts/interactions.ts', import.meta.url), 'utf8');
    expect([...text.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)].map((m) => m[1]).sort()).toEqual(['./model.js', './workflows.js', 'zod']);
  });
});

// ---------------------------------------------------------------------------
describe('contract.ts', () => {
  it('sourceKey and buildSourceTable', () => {
    expect(sourceKey('R1', null)).toBe('R1');
    expect(sourceKey('R1', 0)).toBe('R1#1');
    const table = buildSourceTable(clinic);
    expect(table.keys).toEqual(CLINIC_KEYS);
    expect(table.refs.get('R2#2')).toEqual({ requirementId: 'R2', criterionIndex: 1 });
    expect(buildSourceTable(mamaCrm).keys).toEqual(requirementsOf(mamaCrm).map((r) => r.id));
  });

  it('relationships provider schema', () => {
    const item = (toProviderSchema(buildRelationshipsSchema(COMP_IDS, OP_IDS, REQ_IDS)) as any).properties.relationships.items;
    expect([...item.required].sort()).toEqual(['basis', 'capability', 'from', 'mode', 'operationIds', 'rationale', 'requirementIds', 'to']);
    expect(item.properties.from.enum).toEqual(COMP_IDS);
    expect(item.properties.to.enum).toEqual(COMP_IDS);
    expect(item.properties.operationIds.items.enum).toEqual(OP_IDS);
    expect(item.properties.requirementIds.items.enum).toEqual(REQ_IDS);
    expect(item.properties.basis.enum).toEqual(['explicit', 'inferred', 'unknown']);
    expect(item.properties.mode).toEqual({ type: 'string', enum: ['sync', 'async', 'unknown'] });
  });

  it('scenarios provider schema: unknown not offered, workflowId offers none in place of null', () => {
    const item = (toProviderSchema(buildScenariosSchema(WF_IDS, CLINIC_KEYS, COMP_IDS)) as any).properties.scenarios.items;
    expect([...item.required].sort()).toEqual(['assumptions', 'componentIds', 'kind', 'name', 'sources', 'status', 'uncovered', 'walkthrough', 'workflowId']);
    // A nullable enum is rejected by Claude (HTTP 400, run 2026-11-18T16-30-51-202Z).
    expect(item.properties.workflowId).toEqual({ type: 'string', enum: [...WF_IDS, 'none'] });
    expect(item.properties.kind.enum).toEqual(['normal', 'exception']);
    expect(item.properties.status.enum).toEqual(['covered', 'partial', 'not_covered']);
    expect(item.properties.sources.items.enum).toEqual(CLINIC_KEYS);
    expect(item.properties.componentIds.items.enum).toEqual(COMP_IDS);
    expect(item.properties.uncovered).toEqual({ type: ['string', 'null'] });
  });

  it('scenarios provider schema without workflows: workflowId offers only none', () => {
    const item = (toProviderSchema(buildScenariosSchema([], CLINIC_KEYS, COMP_IDS)) as any).properties.scenarios.items;
    expect(item.properties.workflowId).toEqual({ type: 'string', enum: ['none'] });
  });

  it('concerns provider schema', () => {
    const item = (toProviderSchema(buildConcernsSchema(COMP_IDS, RESP_IDS, REQ_IDS)) as any).properties.concerns.items;
    expect([...item.required].sort()).toEqual(['componentIds', 'description', 'kind', 'requirementIds', 'responsibilityIds']);
    expect(item.properties.kind.enum).toEqual(['missing_responsibility', 'overlapping_responsibility', 'too_broad', 'too_narrow', 'missing_interaction']);
    expect(item.properties.responsibilityIds.items.enum).toEqual(RESP_IDS);
  });

  it('modes provider schema: one record per dependency to judge, id and mode only', () => {
    const json: any = toProviderSchema(buildModesSchema(['REL4', 'REL5']));
    expect(Object.keys(json.properties)).toEqual(['modes']);
    const item = json.properties.modes.items;
    expect([...item.required].sort()).toEqual(['mode', 'relationshipId']);
    expect(item.properties.relationshipId).toEqual({ type: 'string', enum: ['REL4', 'REL5'] });
    expect(item.properties.mode).toEqual({ type: 'string', enum: ['sync', 'async', 'unknown'] });
    // Most passes that add a dependency add one.
    const one: any = toProviderSchema(buildModesSchema(['REL4']));
    expect(one.properties.modes.items.properties.relationshipId).toEqual({ type: 'string', enum: ['REL4'] });
  });

  it('scenarios provider schema of a recheck: the given ids, and only what the walk shows', () => {
    const item = (toProviderSchema(buildRecheckedScenariosSchema(['S3', 'S4'], COMP_IDS)) as any).properties.scenarios.items;
    expect(Object.keys(item.properties)).toEqual(['scenarioId', 'componentIds', 'walkthrough', 'status', 'uncovered', 'assumptions']);
    expect(item.required).toEqual(Object.keys(item.properties));
    expect(item.properties.scenarioId).toEqual({ type: 'string', enum: ['S3', 'S4'] });
    expect(item.properties.componentIds.items.enum).toEqual(COMP_IDS);
    expect(item.properties.status.enum).toEqual(['covered', 'partial', 'not_covered']);
    expect(LlmRecheckedScenario.safeParse({ scenarioId: 'S3', componentIds: [], walkthrough: 'w', status: 'covered', uncovered: null, assumptions: [], name: 'x' }).success).toBe(false);
  });

  it('concerns provider schema of a recheck: the first call and one flat field, the concern it checks again or none', () => {
    const first = (toProviderSchema(buildConcernsSchema(COMP_IDS, RESP_IDS, REQ_IDS)) as any).properties.concerns.items;
    const item = (toProviderSchema(buildRecheckedConcernsSchema(['CN2'], COMP_IDS, RESP_IDS, REQ_IDS)) as any).properties.concerns.items;
    const { concernId, ...rest } = item.properties;
    expect(concernId).toEqual({ type: 'string', enum: ['CN2', 'none'] });
    expect(rest).toEqual(first.properties);
    expect(item.required).toEqual(['concernId', ...first.required]);
    // Nothing was claimed: only a new concern can be stated.
    expect((toProviderSchema(buildRecheckedConcernsSchema([], COMP_IDS, RESP_IDS, REQ_IDS)) as any).properties.concerns.items.properties.concernId.enum).toEqual(['none']);
    expect(LlmRecheckedConcern.safeParse({ concernId: null, ...cnRec(), extra: 1 }).success).toBe(false);
  });

  it('mama-crm schemas build', () => {
    const comps = mamaComponents.components.map((c) => c.id);
    expect(() => toProviderSchema(buildRelationshipsSchema(comps, mamaAnalysis.operations.map((o) => o.id), requirementsOf(mamaCrm).map((r) => r.id)))).not.toThrow();
    expect(() => toProviderSchema(buildScenariosSchema(mamaAnalysis.workflows.map((w) => w.id), buildSourceTable(mamaCrm).keys, comps))).not.toThrow();
  });

  it('zod schemas reject ids outside the lists', () => {
    expect(buildRelationshipsSchema(COMP_IDS, OP_IDS, REQ_IDS).safeParse(rels(relRec())).success).toBe(true);
    expect(buildRelationshipsSchema(COMP_IDS, OP_IDS, REQ_IDS).safeParse(rels(relRec({ to: 'C9' }))).success).toBe(false);
    expect(buildScenariosSchema(WF_IDS, CLINIC_KEYS, COMP_IDS).safeParse(scs(scRec())).success).toBe(true);
    expect(buildScenariosSchema(WF_IDS, CLINIC_KEYS, COMP_IDS).safeParse(scs(scRec({ workflowId: 'none' }))).success).toBe(true);
    expect(buildScenariosSchema(WF_IDS, CLINIC_KEYS, COMP_IDS).safeParse(scs(scRec({ workflowId: null }))).success).toBe(false);
    expect(buildScenariosSchema(WF_IDS, CLINIC_KEYS, COMP_IDS).safeParse(scs(scRec({ status: 'unknown' }))).success).toBe(false);
    expect(buildConcernsSchema(COMP_IDS, RESP_IDS, REQ_IDS).safeParse(cns(cnRec({ responsibilityIds: ['C9.R1'] }))).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe('prompt.ts', () => {
  const first = buildRelationshipsMessages(clinic, { answered }, analysis, components);
  const second = buildScenariosMessages(clinic, { answered }, analysis, components, gold.relationships);
  const third = buildConcernsMessages(clinic, { answered }, analysis, components, mapping, gold.relationships, gold.scenarios);
  const all = [first, second, third];
  const headingsOf = (text: string) => text.split('\n').filter((l) => l.startsWith('## '));
  const INPUT_HEADINGS = ['## Context', '## Actors', '## Functional requirements', '## Non-functional requirements', '## Constraints', '## Operating conditions', '## Questions already answered by the Solution Architect', '## Operations', '## Workflows', '## Components'];

  it('returns system then user', () => {
    for (const m of all) expect(m.map((x) => x.role)).toEqual(['system', 'user']);
  });

  it('shows the whole input with criterion keys, the answers, operations, workflows and components', () => {
    for (const [, user] of all.map((m) => [m[0]!.content, m[1]!.content])) {
      expect(user!.startsWith(`# ${clinic.title}`)).toBe(true);
      for (const r of requirementsOf(clinic)) {
        expect(user).toContain(`[${r.id}]`);
        expect(user).toContain(r.text);
        r.acceptance_criteria.forEach((c, i) => expect(user).toContain(`[${sourceKey(r.id, i)}] ${c}`));
      }
      for (const a of answered) expect(user).toContain(a.answer);
      for (const o of analysis.operations) expect(user).toContain(`[${o.id}] ${o.name}`);
      for (const w of analysis.workflows) expect(user).toContain(`[${w.id}] ${w.name}`);
      for (const rule of analysis.rules) expect(user).toContain(rule.text);
      for (const c of components.components) {
        expect(user).toContain(`[${c.id}] ${c.name}`);
        for (const r of c.responsibilities) expect(user).toContain(`[${r.id}] ${r.text}`);
      }
    }
  });

  it('headings come in order and Output language is last', () => {
    expect(headingsOf(first[1]!.content)).toEqual([...INPUT_HEADINGS, '## Output language']);
    expect(headingsOf(second[1]!.content)).toEqual([...INPUT_HEADINGS, '## Dependencies', '## Output language']);
    expect(headingsOf(third[1]!.content)).toEqual([...INPUT_HEADINGS, '## Dependencies', '## Scenario walkthrough', '## Uncovered obligations of the requirement mapping', '## Output language']);
    for (const m of all) expect(m[1]!.content.slice(m[1]!.content.lastIndexOf('## Output language'))).toContain(`"${clinic.functional_requirements[0]!.text}"`);
  });

  it('dependencies, scenarios and uncovered obligations are shown', () => {
    for (const user of [second[1]!.content, third[1]!.content]) {
      for (const r of gold.relationships) {
        expect(user).toContain(`[${r.id}]`);
        expect(user).toContain(r.capability);
      }
      expect(user).toContain('Tra cứu dữ liệu (C3) depends on Kiểm soát truy cập (C2)');
    }
    const user = third[1]!.content;
    for (const s of gold.scenarios) {
      expect(user).toContain(`[${s.id}] ${s.name}`);
      expect(user).toContain(s.walkthrough);
    }
    expect(user).toContain(`- [R2] partial: ${mapping.mappings.find((m) => m.target.requirementId === 'R2' && m.target.criterionIndex === null)!.uncovered}`);
    expect(user).not.toContain('- [R1] covered');
  });

  it('assumed answers get their own section right after the Solution Architect answers in all three calls', () => {
    const assumed: AnsweredClarification[] = [{ question: 'Ai tạo slot khám?', requirementIds: ['R1'], answer: 'Nhân viên phòng khám tạo slot.' }];
    const given = { answered, assumed };
    const withAssumed = [
      buildRelationshipsMessages(clinic, given, analysis, components),
      buildScenariosMessages(clinic, given, analysis, components, gold.relationships),
      buildConcernsMessages(clinic, given, analysis, components, mapping, gold.relationships, gold.scenarios),
    ];
    const heading = `## ${ASSUMED_ANSWERS_TITLE}`;
    for (const m of withAssumed) {
      const headings = headingsOf(m[1]!.content);
      expect(headings[headings.indexOf('## Questions already answered by the Solution Architect') + 1]).toBe(heading);
      expect(m[1]!.content).toContain(`${heading}\n1. [R1] Question: Ai tạo slot khám?\n   Answer: Nhân viên phòng khám tạo slot.`);
    }
    for (const m of all) expect(m[1]!.content).not.toContain(heading);
  });

  it('system prompts say how to read assumed answers: basis unknown for dependencies, not stated by the Solution Architect elsewhere', () => {
    expect(first[0]!.content).toContain(ASSUMED_ANSWERS_RULE.basis);
    for (const m of [second, third]) expect(m[0]!.content).toContain(ASSUMED_ANSWERS_RULE.plain);
    for (const m of all) expect(m[0]!.content).toContain("treat the Solution Architect's answers as part of the input");
  });

  it('the step passes assumed answers to every call and writes them into input.json', async () => {
    const assumed: AnsweredClarification[] = [{ question: 'Ai tạo slot khám?', requirementIds: ['R1'], answer: 'Nhân viên phòng khám tạo slot.' }];
    const { calls } = await run({}, { assumed });
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c.messages[1]!.content).toContain(`## ${ASSUMED_ANSWERS_TITLE}`);
    expect(readOut('input.json').assumed).toEqual(assumed);
  });

  it('an empty dependency list shows (none); no answers, no answers section', () => {
    const user = buildScenariosMessages(clinic, { answered: [] }, analysis, components, [])[1]!.content;
    expect(user).toContain('## Dependencies\n(none)');
    expect(user).not.toContain('## Questions already answered by the Solution Architect');
  });

  it('settled issues appear for scenarios and concerns only on a recheck', () => {
    const settled = [{ issueId: 'CN7', source: 'concern' as const, issueText: 'Kết quả không đạt.', decision: 'decline' as const, reason: 'Solution Architect chưa nói.', question: null }];
    const plainScenarios = buildScenariosMessages(clinic, { answered }, analysis, components, gold.relationships);
    const recheck = buildScenariosMessages(clinic, { answered }, analysis, components, gold.relationships, settled);
    expect(plainScenarios[1]!.content).not.toContain('Settled in earlier passes');
    expect(recheck[1]!.content).toContain('## Settled in earlier passes\n- (declined) Kết quả không đạt.\n  reason: Solution Architect chưa nói.');
    const concerns = buildConcernsMessages(clinic, { answered }, analysis, components, mapping, gold.relationships, gold.scenarios, settled);
    expect(concerns[1]!.content).toContain('## Settled in earlier passes');
    expect(recheck[0]!.content).toContain('Do not add a scenario only to show one of them again');
    expect(concerns[0]!.content).toContain('do not raise a new concern that restates one of them');
  });

  it('system prompts state each point', () => {
    const [a, b, c] = all.map((m) => m[0]!.content);
    for (const word of ['from', 'to', 'capability', 'basis', 'explicit', 'inferred', 'unknown', 'Shared data', 'At most one relationship']) expect(a).toContain(word);
    // 3 of 4 complete clinic runs on 18-19/11/2026 labelled every dependency explicit; gold has none.
    for (const word of ['names the exchange between the two parts itself', 'derived from a rule or an obligation']) expect(a).toContain(word);
    // ADR 0001: too_broad / too_narrow follow the shared boundary criteria.
    for (const word of ['Too narrow:', 'Too broad:', 'as stated in the component boundaries above']) expect(c).toContain(word);
    for (const word of ['normal', 'exception', 'sources', 'componentIds', 'covered', 'partial', 'not_covered', 'uncovered', 'assumptions', 'constrains the system as a whole']) expect(b).toContain(word);
    for (const word of ['missing_responsibility', 'overlapping_responsibility', 'too_broad', 'too_narrow', 'missing_interaction', 'An empty list']) expect(c).toContain(word);
    for (const s of [a, b, c]) expect(s).toContain('Do not invent');
  });

  // In 4 of 9 biking2 runs of 27/12/2026 these two calls raised "nothing establishes who is acting", and step 7 added a
  // component for it. The input only says who may act (docs/adr/0001).
  it('scenarios: recognising who is acting is an assumption, not a gap; a missing rule on who may act, or its data, still is', () => {
    const rule = second[0]!.content.split('\n').find((l) => l.startsWith('- How the system recognises who is acting')) ?? '';
    for (const phrase of ['is not a gap unless', 'sign-in, accounts or identities', 'note it in `assumptions`']) expect(rule).toContain(phrase);
    for (const phrase of ['needs a responsibility that states who may perform the action', 'which data belongs to which owner']) expect(rule).toContain(phrase);
  });

  it('concerns: recognising who is acting is no missing responsibility, and who may act stated per component no overlap', () => {
    const kind = (name: string) => third[0]!.content.split('\n').find((l) => l.startsWith(`- ${name}:`)) ?? '';
    for (const phrase of ['such as who may perform an operation', 'How the system recognises who is acting is not one', 'sign-in, accounts or identities']) expect(kind('missing_responsibility')).toContain(phrase);
    // Three of those runs cited as support what a scenario had assumed.
    expect(kind('missing_responsibility')).toContain('even when a scenario assumes it');
    expect(kind('overlapping_responsibility')).toContain('stated by several components each for its own operations, is not an overlap');
    // A mama-crm run: "only the campaigns assigned to that administrator" in two components rests on the assignments, so it still is one.
    for (const phrase of ['unless it rests on more than who is acting', 'which data belongs to which owner']) expect(kind('overlapping_responsibility')).toContain(phrase);
  });

  it('concerns: a stated obligation and a detail of it only an assumed answer gives are no overlap', () => {
    // 28 of the 46 overlap concerns in the runs of 27/12/2026 were such pairs, and step 7 may not merge them (docs/adr/0013).
    const kind = third[0]!.content.split('\n').find((l) => l.startsWith('- overlapping_responsibility:')) ?? '';
    for (const phrase of ['next to a detail of it that only an assumed answer gives', '`basis` `unknown`', 'stay apart until the Solution Architect confirms the detail']) expect(kind).toContain(phrase);
  });

  it('modes: the same definition and rule as the relationships call, over the same input, with both lists of dependencies', () => {
    const [system, user] = buildModesMessages(clinic, { answered }, analysis, components, gold.relationships, ['REL3']).map((m) => m.content) as [string, string];
    expect(system).toContain(definitions('dependency', 'mode'));
    const ruleOf = (text: string) => text.split('\n').find((l) => l.startsWith('- `mode`:'));
    expect(ruleOf(system)).toBeDefined();
    expect(ruleOf(system)).toBe(ruleOf(first[0]!.content));
    for (const phrase of ['`from` is A and `to` is B', 'exactly one record for each dependency under `Dependencies to judge`', 'a dependency of the same kind gets the same mode', 'Do not invent', ASSUMED_ANSWERS_RULE.plain]) expect(system).toContain(phrase);

    const shared = first[1]!.content.slice(0, first[1]!.content.lastIndexOf('## Output language'));
    expect(user.startsWith(shared)).toBe(true);
    expect(headingsOf(user)).toEqual([...INPUT_HEADINGS, '## Other dependencies of the model', '## Dependencies to judge']);
    const [others, judged] = user.slice(shared.length).split('## Dependencies to judge') as [string, string];
    for (const text of ['[REL1] Tra cứu dữ liệu (C3) depends on Kiểm soát truy cập (C2)', '[REL2]', 'mode: sync']) expect(others).toContain(text);
    expect(others).not.toContain('[REL3]');
    for (const text of ['[REL3] Tra cứu dữ liệu (C3) depends on Quản lý lịch hẹn (C1)', gold.relationships[2]!.capability, gold.relationships[2]!.rationale!]) expect(judged).toContain(text);
    // Step 7 states neither the operations nor the mode: '(none)' and 'unknown' would suggest the answer.
    for (const field of ['operations:', 'mode:', 'basis:']) expect(judged).not.toContain(field);
  });

  describe('a recheck', () => {
    const changed = ['added to Quản lý lịch hẹn: "Từ chối hủy." (why: CN1.)'];
    const settled = [{ issueId: 'CN7', source: 'concern' as const, issueText: 'Kết quả không đạt.', decision: 'decline' as const, reason: 'Solution Architect chưa nói.', question: null }];
    const walk = buildRecheckedScenariosMessages(clinic, { answered }, analysis, components, gold.relationships, gold.scenarios.slice(2, 4), changed);
    const review = buildRecheckedConcernsMessages(clinic, { answered }, analysis, components, mapping, gold.relationships, gold.scenarios, gold.concerns, changed, settled);
    /** The rule lines of a system prompt. */
    const rulesOf = (m: typeof first) => m[0]!.content.slice(m[0]!.content.indexOf('\nRules:\n')).split('\n').filter((l) => l.startsWith('- '));

    it('scenarios: the rules of the first walk on what a walk shows, none on which scenarios to write', () => {
      const shared = rulesOf(second).filter((l) => /^- `(componentIds|walkthrough|status|uncovered|assumptions)`:|^- How the system recognises/.test(l));
      expect(shared).toHaveLength(6);
      for (const line of shared) expect(rulesOf(walk)).toContain(line);
      for (const phrase of ['exactly one record for each scenario under `Scenarios to walk again`', 'Do not add a scenario', 'judge that situation, not another exception', ASSUMED_ANSWERS_RULE.plain, 'Do not invent']) expect(walk[0]!.content).toContain(phrase);
      for (const phrase of ['For each workflow, walk through', '`sources`:', 'Settled in earlier passes']) expect(walk[0]!.content).not.toContain(phrase);
    });

    it('scenarios: the same input, then what the pass changed and only the scenarios to walk, without the old walkthrough', () => {
      const user = walk[1]!.content;
      const shared = second[1]!.content.slice(0, second[1]!.content.lastIndexOf('## Output language'));
      expect(user.startsWith(shared)).toBe(true);
      expect(headingsOf(user.slice(shared.length))).toEqual(['## What the last pass changed', '## Scenarios to walk again', '## Output language']);
      expect(user).toContain(`## What the last pass changed\n- ${changed[0]}\n`);
      const [s3] = gold.scenarios.slice(2);
      expect(user).toContain(`[S3] ${s3!.name}\n  workflow: W2; kind: normal\n  sources: ${s3!.sources.map(keyOf).join('; ')}\n  components: C1; C2\n  status before: partial\n  uncovered before: ${s3!.uncovered}\n[S4] `);
      for (const other of ['[S1]', '[S5]', s3!.walkthrough]) expect(user).not.toContain(other);
    });

    it('concerns: definitions, criteria, kinds and rules of the first review, and when a new one may be raised', () => {
      const [before, after] = [third[0]!.content, review[0]!.content];
      const block = (text: string) => text.slice(text.indexOf('Definitions:'), text.indexOf('\nRules:\n'));
      expect(block(after)).toBe(block(before));
      for (const line of rulesOf(third).filter((l) => !l.startsWith('- An empty list'))) expect(rulesOf(review)).toContain(line);
      for (const phrase of ['Leave out one that the changes resolved', '`none` for a new concern', 'only when a change under `What the last pass changed` caused it', 'was already reviewed']) expect(after).toContain(phrase);
    });

    it('concerns: the sections of the first review, what the pass changed, and the concerns to check again with their ids', () => {
      const user = review[1]!.content;
      const shared = third[1]!.content.slice(0, third[1]!.content.lastIndexOf('## Output language'));
      expect(user.startsWith(shared)).toBe(true);
      expect(headingsOf(user.slice(shared.length))).toEqual(['## Settled in earlier passes', '## What the last pass changed', '## Concerns to check again', '## Output language']);
      expect(user).toContain(`## Concerns to check again\n[CN1] missing_responsibility: ${gold.concerns[0]!.description}\n  components: C1; responsibilities: (none); requirements: R2\n`);
      expect(buildRecheckedConcernsMessages(clinic, { answered }, analysis, components, mapping, [], [], [], changed)[1]!.content).toContain('## Concerns to check again\n(none)');
    });
  });

  it('system prompts name no term of an evaluation case', () => {
    const modes = buildModesMessages(clinic, { answered }, analysis, components, gold.relationships, ['REL3']);
    const rechecks = [buildRecheckedScenariosMessages(clinic, { answered }, analysis, components, [], [], []), buildRecheckedConcernsMessages(clinic, { answered }, analysis, components, mapping, [], [], [], [])];
    for (const m of [...all, modes, ...rechecks]) expect(m[0]!.content).not.toMatch(/campaign|mandator|biker|bicycle|clinic|patient|slot|phòng khám|bệnh nhân/iu);
  });

  it('mama-crm: every requirement, component and workflow is present', () => {
    const user = buildScenariosMessages(mamaCrm, { answered: [] }, mamaAnalysis, mamaComponents, [])[1]!.content;
    for (const r of requirementsOf(mamaCrm)) expect(user).toContain(`[${r.id}]`);
    for (const c of mamaComponents.components) expect(user).toContain(`[${c.id}] ${c.name}`);
    for (const w of mamaAnalysis.workflows) expect(user).toContain(`[${w.id}] ${w.name}`);
    expect(buildConcernsMessages(mamaCrm, { answered: [] }, mamaAnalysis, mamaComponents, mamaMapping, [], [])[1]!.content).toContain('## Uncovered obligations of the requirement mapping\n(none)');
  });
});

// ---------------------------------------------------------------------------
describe('normalize.ts', () => {
  const relIds = { componentIds: COMP_IDS, operationIds: OP_IDS, requirementIds: REQ_IDS };
  const scIds = { workflowIds: WF_IDS, sourceKeys: CLINIC_KEYS, componentIds: COMP_IDS };
  const cnIds = { componentIds: COMP_IDS, responsibilityIds: RESP_IDS, requirementIds: REQ_IDS };

  it('relationship: trims, known spelling, lists, empty rationale -> null', () => {
    expect(normalizeRelationship(relRec({ from: ' c3 ', to: 'C2', capability: ' x ', operationIds: 'op3', requirementIds: null, rationale: '' }), relIds)).toEqual(
      relRec({ from: 'C3', capability: 'x', operationIds: ['OP3'], requirementIds: [], rationale: null }),
    );
  });

  it('relationship: a basis outside the three becomes unknown with a mark; case is folded', () => {
    expect(normalizeRelationship(relRec({ basis: 'Assumed' }), relIds)).toEqual({ ...relRec({ basis: 'unknown' }), replaced: { basis: 'Assumed' } });
    expect(normalizeRelationship(relRec({ basis: ' Explicit ' }), relIds)).toEqual(relRec({ basis: 'explicit' }));
  });

  it('relationship mode: case and spacing folded; odd value -> unknown with a mark; missing or null -> unknown without one', () => {
    expect(normalizeRelationship(relRec({ mode: ' Async ' }), relIds)).toEqual(relRec({ mode: 'async' }));
    expect(normalizeRelationship(relRec({ mode: 'SYNC' }), relIds)).toEqual(relRec({ mode: 'sync' }));
    expect(normalizeRelationship(relRec({ mode: 'fire-and-forget' }), relIds)).toEqual({ ...relRec({ mode: 'unknown' }), replaced: { mode: 'fire-and-forget' } });
    const { mode: _mode, ...missing } = relRec();
    expect(normalizeRelationship(missing, relIds)).toEqual(relRec({ mode: 'unknown' }));
    expect(normalizeRelationship(relRec({ mode: null }), relIds)).toEqual(relRec({ mode: 'unknown' }));
  });

  it("scenario: 'null', '' and missing workflowId -> null; known spelling otherwise", () => {
    for (const w of ['null', '', undefined, 'NULL', 'none', ' None ']) expect((normalizeScenario(scRec({ workflowId: w }), scIds) as any).workflowId).toBeNull();
    expect((normalizeScenario(scRec({ workflowId: 'w3' }), scIds) as any).workflowId).toBe('W3');
  });

  it('scenario: componentIds keep the first occurrence and order; assumptions trimmed and deduplicated', () => {
    const out: any = normalizeScenario(scRec({ componentIds: ['C3', 'c2', 'C3', ' '], assumptions: [' a ', 'a', ''], sources: 'r4#1' }), scIds);
    expect(out.componentIds).toEqual(['C3', 'C2']);
    expect(out.assumptions).toEqual(['a']);
    expect(out.sources).toEqual(['R4#1']);
  });

  it('scenario: kind and status folded; outside values marked', () => {
    expect(normalizeScenario(scRec({ kind: 'Exception', status: 'Not-Covered', uncovered: 'x' }), scIds)).toMatchObject({ kind: 'exception', status: 'not_covered' });
    expect(normalizeScenario(scRec({ kind: 'happy', status: 'maybe' }), scIds)).toMatchObject({ kind: 'unknown', status: 'unknown', replaced: { kind: 'happy', status: 'maybe' } });
  });

  it('mode record: known spelling and folded mode; an odd mode becomes unknown with a mark; a missing one is left for the rules', () => {
    const ids = ['REL4', 'REL5'];
    expect(normalizeMode({ relationshipId: ' rel4 ', mode: ' ASYNC ' }, ids)).toEqual({ relationshipId: 'REL4', mode: 'async' });
    expect(normalizeMode({ relationshipId: 'REL5', mode: 'fire-and-forget', replaced: 1 }, ids)).toEqual({ relationshipId: 'REL5', mode: 'unknown', replaced: { mode: 'fire-and-forget' } });
    expect(normalizeMode({ relationshipId: 'REL5' }, ids)).toEqual({ relationshipId: 'REL5' });
    for (const v of [null, 1, 'REL4', []]) expect(normalizeMode(v, ids)).toBe(v);
    expect(normalizeModes({ modes: [{ relationshipId: 'rel5', mode: 'Sync' }] }, ids)).toEqual([{ relationshipId: 'REL5', mode: 'sync' }]);
    for (const data of [undefined, {}, { modes: 'x' }]) expect(normalizeModes(data, ids)).toBeNull();
  });

  it('concern: lists and kind', () => {
    expect(normalizeConcern(cnRec({ kind: 'Too Broad', responsibilityIds: 'c1.r1' }), cnIds)).toEqual(cnRec({ kind: 'too_broad', responsibilityIds: ['C1.R1'] }));
    expect(normalizeConcern(cnRec({ kind: 'odd' }), cnIds)).toEqual({ ...cnRec({ kind: 'unknown' }), replaced: { kind: 'odd' } });
  });

  it('a scenario walked again: known spelling, folded status, empty gap null; a missing id is left for the rules', () => {
    const ids = { scenarioIds: ['S3'], componentIds: COMP_IDS };
    const rec = (o: Record<string, unknown> = {}) => ({ scenarioId: 'S3', componentIds: ['C1'], walkthrough: 'w', status: 'covered', uncovered: null, assumptions: [], ...o });
    expect(normalizeRecheckedScenario(rec({ scenarioId: ' s3 ', componentIds: 'c1', walkthrough: ' w ', status: 'Not Covered', uncovered: ' thiếu ', assumptions: null }), ids)).toEqual(rec({ status: 'not_covered', uncovered: 'thiếu' }));
    expect(normalizeRecheckedScenario(rec({ status: 'maybe', uncovered: '' }), ids)).toEqual({ ...rec({ status: 'unknown' }), replaced: { status: 'maybe' } });
    expect(normalizeRecheckedScenario({ walkthrough: 'w' }, ids)).not.toHaveProperty('scenarioId');
    for (const v of [null, 1, 'S3', []]) expect(normalizeRecheckedScenario(v, ids)).toBe(v);
    for (const data of [undefined, {}, { scenarios: 'x' }]) expect(normalizeRecheckedScenarios(data, ids)).toBeNull();
  });

  it("a concern of a recheck: 'none', null and a missing id are a new concern; the rest as in the first review", () => {
    const ids = { ...cnIds, concernIds: ['CN2'] };
    for (const id of ['none', ' None ', null, undefined, '']) expect(normalizeRecheckedConcern({ concernId: id, ...cnRec() }, ids)).toEqual({ concernId: null, ...cnRec() });
    expect(normalizeRecheckedConcern({ concernId: ' cn2 ', ...cnRec({ kind: 'Too Broad' }) }, ids)).toEqual({ concernId: 'CN2', ...cnRec({ kind: 'too_broad' }) });
    for (const v of [null, 1, 'CN2', []]) expect(normalizeRecheckedConcern(v, ids)).toBe(v);
    expect(normalizeRecheckedConcerns({ concerns: 1 }, ids)).toBeNull();
  });

  it('drops a raw replaced key; non-records pass on; no mutation', () => {
    const raw = deepFreeze(relRec({ replaced: { basis: 'x' } }));
    expect(normalizeRelationship(raw, relIds)).toEqual(relRec());
    for (const v of [null, 1, 'x', []]) expect(normalizeScenario(v, scIds)).toBe(v);
    const frozen = deepFreeze(scRec({ componentIds: 'c3' }));
    expect(normalizeScenario(frozen, scIds)).not.toBe(frozen);
  });

  it('list functions: null for missing data and a non-list', () => {
    expect(normalizeRelationships(undefined, relIds)).toBeNull();
    expect(normalizeScenarios({ scenarios: 1 }, scIds)).toBeNull();
    expect(normalizeConcerns({ concerns: [cnRec()] }, cnIds)).toEqual([cnRec()]);
  });
});

// ---------------------------------------------------------------------------
describe('step.ts: calls', () => {
  it('clinic: three calls in order with the generated enums', async () => {
    const { calls } = await run();
    expect(calls.map((c) => c.name)).toEqual(['relationships', 'scenarios', 'concerns']);
    expect(calls.map((c) => c.step)).toEqual(['5-interactions', '5-interactions', '5-interactions']);
    expect(enumOf(calls[0]!, 'relationships', 'from')).toEqual(COMP_IDS);
    expect(enumOf(calls[1]!, 'scenarios', 'sources')).toEqual(CLINIC_KEYS);
    expect(enumOf(calls[2]!, 'concerns', 'responsibilityIds')).toEqual(RESP_IDS);
  });

  it('later calls see the kept records of earlier calls', async () => {
    const { calls } = await run();
    expect(calls[1]!.messages[1]!.content).toContain('[REL1] Tra cứu dữ liệu (C3) depends on Kiểm soát truy cập (C2)');
    expect(calls[2]!.messages[1]!.content).toContain(`[S1] ${gold.scenarios[0]!.name}`);
  });

  it('passes sample, reasoningEffort and useCache only when given', async () => {
    const plain = await run();
    for (const c of plain.calls) expect(Object.keys(c)).not.toEqual(expect.arrayContaining(['sample']));
    for (const c of plain.calls) expect('reasoningEffort' in c || 'useCache' in c || 'sample' in c).toBe(false);
    const given = await run({}, { sample: 2, reasoningEffort: 'low', useCache: false });
    for (const c of given.calls) expect(c).toMatchObject({ sample: 2, reasoningEffort: 'low', useCache: false });
  });

  it('calls never overlap', async () => {
    const track = { inFlight: 0, max: 0 };
    await run({}, {}, { track });
    expect(track.max).toBe(1);
  });

  it('mutates none of its arguments', async () => {
    const args = [clone(clinic), clone(analysis), clone(components), clone(mapping)] as const;
    for (const a of args) deepFreeze(a);
    const fake = fakeLlm();
    await expect(analyseInteractions(args[0], args[1], args[2], args[3], { answered, artefactDir: dir }, fake.deps)).resolves.toMatchObject({ ok: true });
  });
});

describe('step.ts: recheck with the relationships of the current model', () => {
  // As step 7 leaves them: ids no longer in call order, one relationship no scenario uses.
  const current: InteractionRecord[] = [
    ...gold.relationships.map((r) => ({ ...r, id: `${r.id}x` })),
    { id: 'REL9', from: 'C1', to: 'C3', capability: 'thêm sau bước 7', sourceRequirementIds: [], basis: 'unknown', mode: 'unknown', rationale: null, operationIds: [], workflowIds: [] },
  ];

  it('skips the relationships call and keeps the given relationships and their ids', async () => {
    const { result, calls } = await run({}, { relationships: current });
    expect(calls.map((c) => c.name)).toEqual(['scenarios', 'concerns']);
    expect(result.calls).toBe(2);
    expect(result.output.relationships).toEqual(current);
    expect(calls[0]!.messages[1]!.content).toContain(`[${current[0]!.id}]`);
  });

  it('derives scenario relationshipIds and unused relationships from the given ids', async () => {
    const { result } = await run({}, { relationships: current });
    const used = new Set(result.output.scenarios.flatMap((s) => s.relationshipIds));
    for (const id of used) expect(current.map((r) => r.id)).toContain(id);
    const unused = byRule(result.findings, RULES.UNUSED_RELATIONSHIP);
    expect(unused.map((f) => f.recordId)).toEqual(current.filter((r) => !used.has(r.id)).map((r) => r.id));
    expect(unused.map((f) => f.recordId)).toContain('REL9');
  });

  it('an empty list is a recheck too: no relationships call, no relationship in the output', async () => {
    const { result, calls } = await run({}, { relationships: [] });
    expect(calls.map((c) => c.name)).toEqual(['scenarios', 'concerns']);
    expect(result.output.relationships).toEqual([]);
  });

  it('does not mutate the given relationships', async () => {
    const frozen = deepFreeze(clone(current));
    const { result } = await run({}, { relationships: frozen });
    expect(result.output.relationships).not.toBe(frozen);
    expect(result.ok).toBe(true);
  });
});

describe('step.ts: the modes call, for what step 7 added without a mode', () => {
  const added = (id: string, from: string, to: string): InteractionRecord => ({ id, from, to, capability: `việc ${id}`, sourceRequirementIds: ['R2'], basis: 'inferred', mode: 'unknown', rationale: `lý do ${id}`, operationIds: [], workflowIds: [] });
  // REL1 and REL2 are sync; REL3 is unknown and was judged in the first pass; the last pass added REL4 and REL5.
  const current = [...gold.relationships, added('REL4', 'C1', 'C3'), added('REL5', 'C2', 'C1')];
  const ASKED = ['REL4', 'REL5'];
  const md = (...modes: unknown[]) => ({ modes });
  const mode = (relationshipId: string, value: string) => ({ relationshipId, mode: value });
  const recheck = (modes: Entry, extra: Record<string, unknown> = {}, fakeOptions: FakeOptions = {}) => run({ modes }, { relationships: current, addedRelationshipIds: ASKED, ...extra }, fakeOptions);
  const modesOf = (result: { output: InteractionsOutput }) => result.output.relationships.map((r) => `${r.id} ${r.mode}`);
  /** The findings of the modes call: rule, severity, path and the relationship it is about. */
  const about = (findings: Finding[]) => findings.filter((f) => f.path.startsWith('/modes')).map((f) => [f.ruleId, f.severity, f.path, f.recordId]);

  it.each([
    ['no ids', undefined],
    ['an empty list', []],
    ['an id the model does not hold', ['REL8']],
    ['a mode that is already known', ['REL1', 'REL2']],
  ])('no call for %s: everything as before', async (_what, ids) => {
    const { result, calls } = await run({}, { relationships: current, ...(ids === undefined ? {} : { addedRelationshipIds: ids }) });
    expect(calls.map((c) => c.name)).toEqual(['scenarios', 'concerns']);
    expect(result.output.relationships).toEqual(current);
    expect(about(result.findings)).toEqual([]);
    expect(Object.keys(readOut('normalized.json'))).toEqual(['relationships', 'scenarios', 'concerns']);
    expect('addedRelationshipIds' in readOut('input.json')).toBe(ids !== undefined && ids.length > 0);
  });

  it('the first pass, which states its own relationships, makes no such call', async () => {
    const { calls } = await run({}, { addedRelationshipIds: ['REL3'] });
    expect(calls.map((c) => c.name)).toEqual(['relationships', 'scenarios', 'concerns']);
  });

  it('is made first, offers only the ids to judge, and sets nothing but their mode', async () => {
    const { result, calls } = await recheck(md(mode('REL5', 'sync'), mode('REL4', 'async')), { addedRelationshipIds: ['REL8', 'REL1', ...ASKED] });
    expect(calls.map((c) => c.name)).toEqual(['modes', 'scenarios', 'concerns']);
    expect(enumOf(calls[0]!, 'modes', 'relationshipId')).toEqual(ASKED);
    expect(result.output.relationships).toEqual([...gold.relationships, { ...current[3], mode: 'async' }, { ...current[4], mode: 'sync' }]);
    expect(about(result.findings)).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('the scenarios and concerns calls see the judged modes', async () => {
    const { calls } = await recheck(md(mode('REL4', 'async'), mode('REL5', 'sync')));
    for (const call of calls.slice(1)) {
      expect(call.messages[1]!.content).toContain('[REL4] Quản lý lịch hẹn (C1) depends on Tra cứu dữ liệu (C3)\n  capability: việc REL4\n  operations: (none)\n  source requirements: R2\n  basis: inferred\n  mode: async\n');
    }
  });

  it('mutates neither the given relationships nor the ids', async () => {
    const frozen = deepFreeze(clone(current));
    const { result } = await recheck(md(mode('REL4', 'async'), mode('REL5', 'sync')), { relationships: frozen, addedRelationshipIds: deepFreeze([...ASKED]) });
    expect(modesOf(result).slice(3)).toEqual(['REL4 async', 'REL5 sync']);
    expect(frozen).toEqual(current);
  });

  it('an unknown the LLM chose is an answer, not a finding', async () => {
    const { result } = await recheck(md(mode('REL4', 'unknown'), mode('REL5', 'unknown')));
    expect(result.output.relationships).toEqual(current);
    expect(about(result.findings)).toEqual([]);
  });

  it('UNKNOWN-RELATIONSHIP: a record for a dependency it was not asked about is dropped', async () => {
    const { result } = await recheck(md(mode('REL1', 'async'), mode('REL8', 'sync'), mode('REL4', 'async'), mode('REL5', 'sync')));
    expect(modesOf(result)).toEqual(['REL1 sync', 'REL2 sync', 'REL3 unknown', 'REL4 async', 'REL5 sync']);
    expect(about(result.findings)).toEqual([
      [RULES.UNKNOWN_RELATIONSHIP, 'warning', '/modes/0/relationshipId', undefined],
      [RULES.UNKNOWN_RELATIONSHIP, 'warning', '/modes/1/relationshipId', undefined],
    ]);
  });

  it('DUPLICATE-PAIR: the first record of a dependency wins', async () => {
    const { result } = await recheck(md(mode('REL4', 'async'), mode('rel4', 'sync'), mode('REL5', 'sync')));
    expect(modesOf(result).slice(3)).toEqual(['REL4 async', 'REL5 sync']);
    expect(about(result.findings)).toEqual([[RULES.DUPLICATE_PAIR, 'info', '/modes/1/relationshipId', 'REL4']]);
  });

  it('UNKNOWN-VALUE, MODE-MISSING and SCHEMA: an odd mode, no record, or one without a mode leaves unknown, each with a finding', async () => {
    const odd = await recheck(md(mode('REL4', 'fire-and-forget')));
    expect(odd.result.output.relationships).toEqual(current);
    expect(about(odd.result.findings)).toEqual([
      [RULES.UNKNOWN_VALUE, 'warning', '/modes/0/mode', 'REL4'],
      [RULES.MODE_MISSING, 'warning', '/modes', 'REL5'],
    ]);
    const bare = await recheck(md({ relationshipId: 'REL4' }, mode('REL5', 'sync')));
    expect(modesOf(bare.result).slice(3)).toEqual(['REL4 unknown', 'REL5 sync']);
    expect(about(bare.result.findings)).toEqual([
      [RULES.SCHEMA, 'warning', '/modes/0', undefined],
      [RULES.MODE_MISSING, 'warning', '/modes', 'REL4'],
    ]);
  });

  it('SCHEMA: an answer without its list is a warning, and the step goes on', async () => {
    const { result, calls } = await recheck({ modes: 'x' });
    expect(about(result.findings)).toEqual([
      [RULES.SCHEMA, 'warning', '/modes', undefined],
      [RULES.MODE_MISSING, 'warning', '/modes', 'REL4'],
      [RULES.MODE_MISSING, 'warning', '/modes', 'REL5'],
    ]);
    expect(calls).toHaveLength(3);
    expect(result.ok).toBe(true);
  });

  it('a failed call does not stop the step: its blocking finding becomes a warning and the modes stay unknown', async () => {
    const { result, calls } = await recheck('fail');
    expect(result.findings[0]).toEqual({ ruleId: 'LLM-TIMEOUT', severity: 'warning', path: '', message: 'Timed out.' });
    expect(about(result.findings).map(([rule, , , id]) => [rule, id])).toEqual([[RULES.MODE_MISSING, 'REL4'], [RULES.MODE_MISSING, 'REL5']]);
    expect(result.output.relationships).toEqual(current);
    expect(calls.map((c) => c.name)).toEqual(['modes', 'scenarios', 'concerns']);
    expect([result.output.scenarios.length, result.output.concerns.length]).toEqual([gold.scenarios.length, gold.concerns.length]);
    expect(result).toMatchObject({ ok: true, calls: 3 });
  });

  it('counts in calls, usage and latency, passes the options on, and writes its artefacts like the other calls', async () => {
    const answer = md(mode('REL4', 'async'), mode('REL5', 'sync'));
    const { result, calls } = await recheck(answer, { sample: 2, reasoningEffort: 'low', useCache: false }, { writeFiles: true });
    expect(result).toMatchObject({ calls: 3, latencyMs: 15, usage: { promptTokens: 300, completionTokens: 120, totalTokens: 420, reasoningTokens: 75, cachedTokens: null } });
    expect(calls[0]).toMatchObject({ step: '5-interactions', artefactDir: join(dir, 'modes'), sample: 2, reasoningEffort: 'low', useCache: false });
    expect(existsSync(join(dir, 'modes', 'raw.json'))).toBe(true);
    expect(readOut('input.json')).toMatchObject({ relationships: current, addedRelationshipIds: ASKED });
    expect(readOut('normalized.json').modes).toEqual(answer.modes);
    expect(readOut('output.json')).toEqual({ ...result.output, calls: 3 });
  });

  it('gets the assumed answers like the other calls', async () => {
    const assumed: AnsweredClarification[] = [{ question: 'Ai tạo slot khám?', requirementIds: ['R1'], answer: 'Nhân viên phòng khám tạo slot.' }];
    const { calls } = await recheck(md(), { assumed });
    expect(calls[0]!.messages).toEqual(buildModesMessages(clinic, { answered, assumed }, analysis, components, current, ASKED));
    expect(calls[0]!.messages[1]!.content).toContain(`## ${ASSUMED_ANSWERS_TITLE}`);
  });
});

describe('step.ts: a recheck judges only what the last pass touched (ADR 0018)', () => {
  const change = (kind: ChangeRecord['kind'], subjectIds: string[], issueIds: string[] = []): ChangeRecord => ({ id: 'CHG1', kind, subjectIds, reason: 'vì thế', issueIds });
  /** The gold as the previous revision, and the changes of the pass after it. S3 and S4 are open there, and so is CN1. */
  const after = (...changes: ChangeRecord[]): PreviousInteractions => ({ output: gold, concernCount: gold.concerns.length, changes, applied: changes.map((c) => `đã đổi ${c.subjectIds[0]}`) });
  const ADDED = change('add_responsibility', ['C1.R5', 'C1'], ['CN1', 'S3', 'S4']);
  const walked = (scenarioId: string, o: Record<string, unknown> = {}) => ({ scenarioId, componentIds: ['C1'], walkthrough: `Đi lại ${scenarioId}.`, status: 'covered', uncovered: null, assumptions: [], ...o });
  const checked = (concernId: string, o: Record<string, unknown> = {}) => ({ concernId, ...cnRec(o) });
  const recheck = (previous: PreviousInteractions, script: Script = {}, extra: Record<string, unknown> = {}, given = components) => {
    const fake = fakeLlm({ scenarios: scs(), concerns: cns(), ...script });
    return analyseInteractions(clinic, analysis, given, mapping, { answered, artefactDir: dir, relationships: gold.relationships, previous, ...extra }, fake.deps).then((result) => ({ result, calls: fake.calls }));
  };
  const statuses = (result: { output: InteractionsOutput }) => result.output.scenarios.map((s) => `${s.id} ${s.status}`);
  const only = (ids: string[]) => gold.scenarios.filter((s) => ids.includes(s.id));

  describe('which scenarios are walked again', () => {
    const touched = (previous: PreviousInteractions, given = components, relationships = gold.relationships) => touchedScenarios(previous, given.components, relationships).map((s) => s.id);

    it('those an applied change claims to answer; not one that was declined, asked about or left', () => {
      expect(touched(after(change('add_responsibility', ['C1.R5', 'C1'], ['S3', 'CN1']), change('decline', ['S4'], ['S4'])))).toEqual(['S3']);
      expect(touched(after(change('ask_ba', ['S3'], ['S3'])))).toEqual([]);
    });

    it.each([
      ['an operation moved away', change('move_operation', ['OP3', 'C1', 'C3']), ['S5', 'S6']],
      ['a responsibility moved away', change('move_responsibility', ['C2.R1', 'C3', 'C2']), ['S3', 'S4', 'S5', 'S6']],
      ['a responsibility merged into one of another component', change('merge_responsibility', ['C3.R1', 'C2.R1', 'C3', 'C2']), ['S5', 'S6']],
      ['a responsibility merged within the component', change('merge_responsibility', ['C1.R2', 'C1.R1', 'C1']), ['S1', 'S2', 'S3', 'S4']],
    ])('those of a component that lost something: %s', (_what, lost, ids) => {
      expect(touched(after(lost))).toEqual(ids);
    });

    it('those that held a dropped dependency, or a component that is gone', () => {
      // REL2 links C1 and C2, and S1 and S2 have only C1 in them.
      expect(touched(after(change('drop_relationship', ['REL2', 'C1', 'C2'])), components, gold.relationships.filter((r) => r.id !== 'REL2'))).toEqual(['S3', 'S4']);
      // S1 and S2 hold no dependency: only the component that is gone tells.
      const without = { components: components.components.filter((c) => c.id !== 'C1') };
      expect(touched(after(change('remove_component', ['C1'])), without, gold.relationships.filter((r) => r.id === 'REL1'))).toEqual(['S1', 'S2', 'S3', 'S4']);
    });

    it('those that use a dependency said anew, or a component with a responsibility said anew: what they took from it may be gone', () => {
      expect(touched(after(change('edit_relationship', ['REL2', 'C1', 'C2'])))).toEqual(['S3', 'S4']);
      expect(touched(after(change('edit_responsibility', ['C3.R1', 'C3'])))).toEqual(['S5', 'S6']);
    });

    it('none for what only adds or explains, also when the change gives the component more to do', () => {
      const adds = [change('add_component', ['C4']), change('add_responsibility', ['C1.R5', 'C1']), change('move_responsibility', ['C9.R1', 'C1', 'C9']), change('add_relationship', ['REL4', 'C2', 'C1']), change('update_rationale', ['C1'])];
      expect(touched(after(...adds))).toEqual([]);
    });
  });

  it('a concern about a record said anew on a comment is checked again, though no change claims to answer it', async () => {
    const [cn1] = gold.concerns;
    const about = { ...cn1!, id: 'CN9', responsibilityIds: ['C3.R1'], componentIds: ['C3'] };
    const asked = async (changed: ReturnType<typeof change>) => {
      const { calls } = await recheck({ ...after(changed), output: { ...gold, concerns: [about] } });
      return enumOf(calls.find((c) => c.name === 'concerns')!, 'concerns', 'concernId');
    };
    expect(await asked(change('edit_responsibility', ['C3.R1', 'C3']))).toContain('CN9');
    expect(await asked(change('edit_relationship', ['REL1', 'C3', 'C2']))).toContain('CN9');
    expect(await asked(change('edit_responsibility', ['C1.R1', 'C1']))).not.toContain('CN9');
  });

  it('a scenario the change fixed is covered, one that is still open keeps its id and its situation, and the others are not asked', async () => {
    const { result, calls } = await recheck(after(ADDED), { scenarios: scs(walked('S4', { status: 'partial', uncovered: 'Chưa nói ai được báo.', componentIds: ['C1', 'C2'] }), walked('S3')) });
    expect(calls.map((c) => c.name)).toEqual(['scenarios', 'concerns']);
    expect(enumOf(calls[0]!, 'scenarios', 'scenarioId')).toEqual(['S3', 'S4']);
    expect(calls[0]!.messages).toEqual(buildRecheckedScenariosMessages(clinic, { answered }, analysis, components, gold.relationships, only(['S3', 'S4']), ['đã đổi C1.R5']));
    expect(statuses(result)).toEqual(['S1 covered', 'S2 covered', 'S3 covered', 'S4 partial', 'S5 covered', 'S6 covered']);
    const [s3, s4] = only(['S3', 'S4']);
    expect(result.output.scenarios[2]).toEqual({ ...s3, componentIds: ['C1'], relationshipIds: [], walkthrough: 'Đi lại S3.', status: 'covered', uncovered: null });
    expect(result.output.scenarios[3]).toEqual({ ...s4, walkthrough: 'Đi lại S4.', status: 'partial', uncovered: 'Chưa nói ai được báo.' });
    for (const i of [0, 1, 4, 5]) expect(result.output.scenarios[i]).toEqual(gold.scenarios[i]);
    expect(InteractionsOutput.safeParse(result.output).success).toBe(true);
    expect(result).toMatchObject({ ok: true, calls: 2, judgedIds: ['S4', 'S3'] });
  });

  it('nothing to walk: no scenarios call, and every scenario stays, with its dependencies derived again', async () => {
    const added: InteractionRecord = { ...gold.relationships[1]!, id: 'REL4', from: 'C2', to: 'C1' };
    const { result, calls } = await recheck(after(change('add_relationship', ['REL4', 'C2', 'C1'], ['CN1'])), {}, { relationships: [...gold.relationships, added] });
    expect(calls.map((c) => c.name)).toEqual(['concerns']);
    expect(result.calls).toBe(1);
    expect(result.output.scenarios).toEqual(gold.scenarios.map((s) => (['S3', 'S4'].includes(s.id) ? { ...s, relationshipIds: ['REL2', 'REL4'] } : s)));
    expect(readOut('normalized.json').scenarios).toEqual([]);
  });

  it('the modes of added dependencies are judged first, and the walk sees them', async () => {
    const added: InteractionRecord = { ...gold.relationships[1]!, id: 'REL4', from: 'C2', to: 'C1', mode: 'unknown' };
    const { calls } = await recheck(after(ADDED), { modes: { modes: [{ relationshipId: 'REL4', mode: 'async' }] } }, { relationships: [...gold.relationships, added], addedRelationshipIds: ['REL4'] });
    expect(calls.map((c) => c.name)).toEqual(['modes', 'scenarios', 'concerns']);
    expect(calls[1]!.messages[1]!.content).toContain('  mode: async\n');
  });

  it('NOT-REWALKED: a scenario the answer leaves out keeps its earlier record, without the component that is gone', async () => {
    const without = { components: components.components.filter((c) => c.id !== 'C2') };
    const { result } = await recheck(after(change('remove_component', ['C2'])), { scenarios: scs(walked('S5', { componentIds: ['C3'] })) }, { relationships: [gold.relationships[2]!] }, without);
    const [s3, , , s6] = only(['S3', 'S4', 'S5', 'S6']);
    expect(result.output.scenarios[2]).toEqual({ ...s3, componentIds: ['C1'], relationshipIds: [] });
    expect(result.output.scenarios[5]).toEqual({ ...s6, componentIds: ['C3'], relationshipIds: [] });
    expect(byRule(result.findings, RULES.NOT_REWALKED).map((f) => [f.severity, f.path, f.recordId])).toEqual([['info', '/scenarios', 'S3'], ['info', '/scenarios', 'S4'], ['info', '/scenarios', 'S6']]);
    expect(result.judgedIds).toEqual(['S5']);
    expect(result.ok).toBe(true);
  });

  it('the checks of the first walk hold for the second; a record of another scenario, or a second one, is dropped', async () => {
    const { result } = await recheck(after(ADDED), {
      scenarios: scs(walked('S1'), walked('S3', { componentIds: ['C9'], status: 'maybe' }), walked('s3'), { scenarioId: 'S4' }, walked('S4', { status: 'partial' })),
    });
    expect(result.findings.filter((f) => f.path.startsWith('/scenarios')).map((f) => [f.ruleId, f.path, f.recordId])).toEqual([
      [RULES.NOT_ASKED, '/scenarios/0/scenarioId', undefined],
      [RULES.UNKNOWN_COMPONENT, '/scenarios/1/componentIds/0', 'S3'],
      [RULES.UNKNOWN_VALUE, '/scenarios/1/status', 'S3'],
      [RULES.NO_COMPONENT, '/scenarios/1/componentIds', 'S3'],
      [RULES.DUPLICATE_PAIR, '/scenarios/2/scenarioId', 'S3'],
      [RULES.SCHEMA, '/scenarios/3', undefined],
      [RULES.NO_GAP_TEXT, '/scenarios/4/uncovered', 'S4'],
    ]);
    expect(statuses(result).slice(2, 4)).toEqual(['S3 unknown', 'S4 partial']);
  });

  describe('concerns', () => {
    const CN2 = { ...gold.concerns[0]!, id: 'CN2', componentIds: ['C2', 'C3'], responsibilityIds: ['C2.R1', 'C3.R1'], description: 'Hai nơi cùng chặn.' };
    const CN3 = { ...gold.concerns[0]!, id: 'CN3', description: 'Chưa ai được báo.' };
    /** Three concerns before the pass; the change claims to answer the first two. */
    const three = (...changes: ChangeRecord[]): PreviousInteractions => ({ ...after(change('add_responsibility', ['C1.R5', 'C1'], ['CN1', 'CN2']), ...changes), output: { ...gold, concerns: [...gold.concerns, CN2, CN3] }, concernCount: 3 });

    it('one claimed that still holds keeps its id, one not returned is resolved, one nobody answered stays, a new one takes the next id', async () => {
      const { result, calls } = await recheck(three(change('decline', ['CN3'], ['CN3'])), { concerns: cns(checked('CN2', { kind: 'overlapping_responsibility', responsibilityIds: ['C2.R1'], description: 'Vẫn trùng.' }), checked('none', { description: 'Nghĩa vụ mới lặp lại nghĩa vụ cũ.' })) });
      expect(enumOf(calls[0]!, 'concerns', 'concernId')).toEqual(['CN1', 'CN2', 'none']);
      expect(calls[0]!.messages).toEqual(buildRecheckedConcernsMessages(clinic, { answered }, analysis, components, mapping, gold.relationships, gold.scenarios, [gold.concerns[0]!, CN2], ['đã đổi C1.R5', 'đã đổi CN3']));
      expect(result.output.concerns).toEqual([
        { id: 'CN2', kind: 'overlapping_responsibility', componentIds: ['C1', 'C2'], responsibilityIds: ['C2.R1'], sourceRequirementIds: ['R2'], description: 'Vẫn trùng.' },
        CN3,
        { id: 'CN4', kind: 'missing_responsibility', componentIds: ['C1'], responsibilityIds: [], sourceRequirementIds: ['R2'], description: 'Nghĩa vụ mới lặp lại nghĩa vụ cũ.' },
      ]);
      expect(result).toMatchObject({ judgedIds: ['CN2', 'CN4'], concernCount: 4 });
    });

    it('one that is carried over names no component or responsibility that is gone', async () => {
      const without = { components: components.components.filter((c) => c.id !== 'C3') };
      const { result } = await recheck({ ...three(), changes: [change('remove_component', ['C3'])] }, {}, { relationships: [gold.relationships[1]!] }, without);
      expect(result.output.concerns.map((c) => [c.id, c.componentIds, c.responsibilityIds])).toEqual([['CN1', ['C1'], []], ['CN2', ['C2'], ['C2.R1']], ['CN3', ['C1'], []]]);
    });

    it('a record of a concern that was not given, or a second one, is dropped', async () => {
      const { result } = await recheck(three(), { concerns: cns(checked('CN3'), checked('CN1', { requirementIds: ['R9'] }), checked('cn1'), checked('none', { kind: 'odd' })) });
      expect(result.findings.filter((f) => f.path.startsWith('/concerns')).map((f) => [f.ruleId, f.path, f.recordId])).toEqual([
        [RULES.NOT_ASKED, '/concerns/0/concernId', undefined],
        [RULES.UNKNOWN_REQUIREMENT, '/concerns/1/requirementIds/0', 'CN1'],
        [RULES.DUPLICATE_PAIR, '/concerns/2/concernId', 'CN1'],
        [RULES.UNKNOWN_VALUE, '/concerns/3/kind', 'CN4'],
      ]);
      expect(result.output.concerns.map((c) => c.id)).toEqual(['CN1', 'CN3', 'CN4']);
    });

    it('SCHEMA: a claimed concern that came back in a record nobody can read was not resolved: it stays as it was', async () => {
      const { result } = await recheck(three(), { concerns: cns(checked('CN2', { description: ' ' }), 7) });
      expect(byRule(result.findings, RULES.SCHEMA).map((f) => f.path)).toEqual(['/concerns/0', '/concerns/1']);
      expect(result.output.concerns).toEqual([CN2, CN3]);
      expect(result.judgedIds).toEqual([]);
    });

    it('an id is given once in the whole loop, also after the concern that had it was resolved', async () => {
      const pass = (r: { output: InteractionsOutput; concernCount: number }, ...issueIds: string[]): PreviousInteractions => ({ output: r.output, concernCount: r.concernCount, changes: [change('add_responsibility', ['C1.R5', 'C1'], issueIds)], applied: ['x'] });
      const first = (await run({ concerns: cns(cnRec(), cnRec()) })).result;
      expect(first).toMatchObject({ concernCount: 2, judgedIds: [...gold.scenarios.map((s) => s.id), 'CN1', 'CN2'] });
      const second = (await recheck(pass(first, 'CN2'), { concerns: cns(checked('none')) })).result;
      const third = (await recheck(pass(second, 'CN3'))).result;
      const fourth = (await recheck(pass(third), { concerns: cns(checked('none')) })).result;
      expect([second, third, fourth].map((r) => r.output.concerns.map((c) => c.id))).toEqual([['CN1', 'CN3'], ['CN1'], ['CN1', 'CN4']]);
      expect(fourth.output.scenarios.map((s) => s.id)).toEqual(gold.scenarios.map((s) => s.id));
    });
  });

  it('a failed scenarios call blocks, as before, and the lists still say everything that is open', async () => {
    const { result, calls } = await recheck(after(ADDED), { scenarios: 'fail' });
    expect(calls.map((c) => c.name)).toEqual(['scenarios']);
    expect(result.ok).toBe(false);
    expect(result.output).toEqual(gold);
    expect(result.findings.map((f) => f.ruleId)).toEqual(['LLM-TIMEOUT']);
    expect(result).toMatchObject({ judgedIds: [], concernCount: 1 });
  });

  it.each([['fails', 'fail' as const], ['has no list', { concerns: 'x' }]])('a concerns call that %s blocks: the walks stay, and so does every concern', async (_how, entry) => {
    const { result } = await recheck(after(ADDED), { scenarios: scs(walked('S3'), walked('S4')), concerns: entry });
    expect(result.ok).toBe(false);
    expect(statuses(result).slice(2, 4)).toEqual(['S3 covered', 'S4 covered']);
    expect(result.output.concerns).toEqual(gold.concerns);
  });

  it('set-level findings are about the whole list, carried scenarios included', async () => {
    const { result } = await recheck(after(ADDED), { scenarios: scs(walked('S3', { componentIds: ['C1', 'C2'] }), walked('S4')) });
    expect(byRule(result.findings, RULES.WORKFLOW_NOT_WALKED)).toEqual([]);
    expect(byRule(result.findings, RULES.UNUSED_RELATIONSHIP).map((f) => f.recordId)).toEqual(['REL3']);
  });

  it('no responsibility left: the concerns call is skipped and the concerns stay', async () => {
    const bare = { components: components.components.map((c) => ({ ...c, responsibilities: [] })) };
    const { result, calls } = await recheck(after(change('update_rationale', ['C1'], ['CN1'])), {}, {}, bare);
    expect(calls).toEqual([]);
    expect(result.output.concerns).toEqual(gold.concerns);
  });

  it('writes what it was given, the raw answers and the whole lists, and mutates none of it', async () => {
    const previous = deepFreeze(clone(after(ADDED)));
    const answer = { scenarios: scs(walked('S3'), walked('S4')), concerns: cns(checked('CN1')) };
    const { result } = await recheck(previous, answer, { settled: deepFreeze([{ issueId: 'S6', source: 'scenario', issueText: 't', decision: 'decline', reason: 'r', question: null }]) });
    expect(readOut('input.json').previous).toEqual(previous);
    expect(readOut('normalized.json')).toEqual({ relationships: [], scenarios: answer.scenarios.scenarios, concerns: answer.concerns.concerns });
    expect(readOut('output.json')).toEqual({ ...result.output, calls: 2 });
    expect(result.output.scenarios).toHaveLength(gold.scenarios.length);
    expect(result).toMatchObject({ usage: { totalTokens: 280 }, latencyMs: 10 });
  });
});

// ---------------------------------------------------------------------------
describe('step.ts: the reviewer changed the model by hand (ADR 0023)', () => {
  type Components = (typeof components)['components'];
  const change = (kind: ChangeRecord['kind'], ...subjectIds: string[]): ChangeRecord => ({ id: 'CHG1', kind, subjectIds, reason: 'bằng tay', issueIds: [] });
  const with_ = (edit: (c: Components[number]) => Components[number]) => ({ components: components.components.map((c) => edit(clone(c))) });
  /** The gold as the revision before, `now` after the edits. No answer is scripted: a call would be the fault. */
  const byHand = (now: { components: Components }, o: { relationships?: InteractionRecord[]; changes?: ChangeRecord[]; output?: InteractionsOutput } = {}) => {
    const output = o.output ?? gold;
    const previous: PreviousInteractions = { output, concernCount: 1, changes: o.changes ?? [], applied: [], byHand: { components: components.components } };
    const callStructured = () => { throw new Error('Nobody is asked about an edit by hand.'); };
    return analyseInteractions(clinic, analysis, now, mapping, { answered, artefactDir: dir, relationships: o.relationships ?? gold.relationships, previous }, { callStructured });
  };
  const marks = (r: { output: InteractionsOutput }) => [...r.output.scenarios, ...r.output.concerns].filter((x) => x.judgedBeforeEdit).map((x) => x.id);
  const statuses = (r: { output: InteractionsOutput }) => r.output.scenarios.map((s) => s.status);
  const GOLD = gold.scenarios.map((s) => s.status);

  it('asks nobody, keeps every id, and writes the same artefacts as a recheck', async () => {
    const r = await byHand(with_((c) => (c.id === 'C1' ? { ...c, name: 'Lịch hẹn', purpose: 'Giữ lịch.' } : c)));
    // A name and a purpose are nothing a judgement rests on.
    expect(r).toMatchObject({ ok: true, calls: 0, judgedIds: [], concernCount: 1, output: gold });
    expect(readOut('output.json')).toEqual({ ...gold, calls: 0 });
    expect(readOut('normalized.json')).toEqual({ relationships: [], scenarios: [], concerns: [] });
    expect(readOut('input.json').previous.byHand.components).toHaveLength(3);
    expect(byRule(r.findings, RULES.UNUSED_RELATIONSHIP).map((f) => f.recordId)).toEqual(['REL3']);
  });

  it('a covered scenario of a component that lost something is not known to be covered any more, and says why', async () => {
    const r = await byHand(with_((c) => (c.id === 'C3' ? { ...c, operationIds: ['OP3'] } : c.id === 'C1' ? { ...c, operationIds: [...c.operationIds, 'OP4'] } : c)));
    // S5 and S6 have C3 in them. S3, S4 and CN1 are open and about C1, which holds more now.
    expect(statuses(r)).toEqual(['covered', 'covered', 'partial', 'not_covered', 'unknown', 'unknown']);
    expect(r.output.scenarios[4]).toEqual({ ...gold.scenarios[4], status: 'unknown', uncovered: BEFORE_EDIT, judgedBeforeEdit: true });
    expect(r.output.scenarios[2]).toEqual({ ...gold.scenarios[2], judgedBeforeEdit: true });
    expect(marks(r)).toEqual(['S3', 'S4', 'S5', 'S6', 'CN1']);
    // A decision an earlier pass took on S5 or S6 was about something else.
    expect(r.judgedIds).toEqual(['S5', 'S6']);
    expect(InteractionsOutput.safeParse(r.output).success).toBe(true);
  });

  it('what moves between two components of a scenario is still in it: it stays covered, marked for the next walk', async () => {
    // C2.R3 goes from C2 to C3. S5 and S6 have both in them.
    const moved = components.components[1]!.responsibilities[2]!;
    const r = await byHand(with_((c) => ({ ...c, responsibilities: c.id === 'C2' ? c.responsibilities.slice(0, 2) : c.id === 'C3' ? [...c.responsibilities, moved] : c.responsibilities })));
    expect([statuses(r), marks(r), r.judgedIds]).toEqual([GOLD, ['S3', 'S4', 'S5', 'S6'], []]);
  });

  it('one that only gained is left alone, unless it is open: the reviewer may have answered it', async () => {
    const r = await byHand(with_((c) => (c.id === 'C1' ? { ...c, responsibilities: [...c.responsibilities, { id: 'C1.R5', text: 'Chỉ bệnh nhân hủy.', sourceRequirementIds: ['R2'], basis: 'explicit' }] } : c)));
    expect([statuses(r), marks(r), r.judgedIds]).toEqual([GOLD, ['S3', 'S4', 'CN1'], []]);
    // A dependency added or changed counts for both of its ends.
    const linked = await byHand(components, { relationships: [...gold.relationships, { ...gold.relationships[0]!, id: 'REL4', from: 'C1', to: 'C3' }] });
    expect([statuses(linked), marks(linked)]).toEqual([GOLD, ['S3', 'S4', 'CN1']]);
  });

  it('other words for a responsibility leave a scenario covered on the reviewer\'s word, marked for the next walk', async () => {
    const r = await byHand(with_((c) => (c.id === 'C3' ? { ...c, responsibilities: c.responsibilities.map((x) => (x.id === 'C3.R1' ? { ...x, text: 'Cho xem hồ sơ.' } : x)) } : c)));
    expect([statuses(r), marks(r), r.judgedIds]).toEqual([GOLD, ['S5', 'S6'], []]);
    // Its label is not what it says.
    const labelled = await byHand(with_((c) => ({ ...c, responsibilities: c.responsibilities.map((x) => ({ ...x, basis: 'inferred' as const })) })));
    expect(marks(labelled)).toEqual([]);
  });

  it('a dropped dependency takes back the scenarios that went through it', async () => {
    const r = await byHand(components, { relationships: gold.relationships.filter((x) => x.id !== 'REL1') });
    expect(statuses(r).slice(4)).toEqual(['unknown', 'unknown']);
    expect(r.output.scenarios[4]).toMatchObject({ componentIds: ['C3', 'C2'], relationshipIds: [] });
  });

  it('a merge takes nothing away: its scenarios stay covered, name the component it went into, and are marked because their words are about another one', async () => {
    const [c1, c2, c3] = components.components as [Components[number], Components[number], Components[number]];
    const merged = { components: [{ ...c1, operationIds: [...c1.operationIds, ...c3.operationIds], responsibilities: [...c1.responsibilities, ...c3.responsibilities] }, c2] };
    const concern = { ...gold.concerns[0]!, id: 'CN2', componentIds: ['C3', 'C1'], responsibilityIds: ['C3.R1'] };
    const output = { ...gold, concerns: [...gold.concerns, concern] };
    // C3 → C2 is dropped because C1 → C2 is there already, C3 → C1 because it is inside one component now.
    const r = await byHand(merged, { output, relationships: [gold.relationships[1]!], changes: [change('merge_component', 'C3', 'C1'), change('drop_relationship', 'REL1', 'C3'), change('drop_relationship', 'REL3', 'C3')] });
    expect([statuses(r), r.judgedIds]).toEqual([GOLD, []]);
    expect(r.output.scenarios.slice(4).map((s) => [s.componentIds, s.relationshipIds, s.judgedBeforeEdit])).toEqual([[['C1', 'C2'], ['REL2'], true], [['C1', 'C2'], ['REL2'], true]]);
    expect(r.output.scenarios[0]).toEqual(gold.scenarios[0]);
    expect(r.output.concerns[1]).toEqual({ ...concern, componentIds: ['C1'], judgedBeforeEdit: true });

    // Merged and then robbed of what it brought along: that is a loss.
    const robbed = await byHand({ components: [{ ...merged.components[0]!, operationIds: c1.operationIds }, c2] }, { relationships: [gold.relationships[1]!], changes: [change('merge_component', 'C3', 'C1')] });
    expect(statuses(robbed).slice(4)).toEqual(['unknown', 'unknown']);
  });

  it('records of a component that was removed name nothing of it', async () => {
    const [c1, c2] = components.components as [Components[number], Components[number]];
    const concern = { ...gold.concerns[0]!, id: 'CN2', componentIds: ['C3', 'C1'], responsibilityIds: ['C3.R1'] };
    const r = await byHand({ components: [c1, c2] }, { output: { ...gold, concerns: [concern] }, relationships: [gold.relationships[1]!], changes: [change('remove_component', 'C3')] });
    expect(r.output.scenarios[4]).toMatchObject({ componentIds: ['C2'], relationshipIds: [], status: 'unknown' });
    expect(r.output.concerns[0]).toMatchObject({ componentIds: ['C1'], responsibilityIds: [], judgedBeforeEdit: true });
  });

  it.each([['edited', 'REL1'], ['dropped and stated again between the same two', 'REL4']])('a dependency %s is in other words, not gone', async (_how, id) => {
    const [rel1, ...others] = gold.relationships as [InteractionRecord, ...InteractionRecord[]];
    const r = await byHand(components, { relationships: [{ ...rel1, id, capability: 'hỏi quyền' }, ...others] });
    // S3 and S4 are open and about C2, one of its ends.
    expect([statuses(r), marks(r)]).toEqual([GOLD, ['S3', 'S4', 'S5', 'S6']]);
    // Its mode is not what it says.
    expect(marks(await byHand(components, { relationships: [{ ...rel1, mode: 'async' }, ...others] }))).toEqual([]);
  });

  it('the next recheck that asks the model walks the marked ones again, and its answer takes the mark away', async () => {
    const marked = (await byHand(with_((c) => (c.id === 'C3' ? { ...c, operationIds: ['OP3'] } : c)))).output;
    expect(marked.scenarios.filter((s) => s.judgedBeforeEdit).map((s) => s.id)).toEqual(['S5', 'S6']);
    const concerns = [{ ...gold.concerns[0]!, judgedBeforeEdit: true }];
    const previous: PreviousInteractions = { output: { ...marked, concerns }, concernCount: 1, changes: [change('update_rationale', 'C2')], applied: ['x'] };
    const walked = { scenarioId: 'S5', componentIds: ['C3'], walkthrough: 'Đi lại.', status: 'covered', uncovered: null, assumptions: [] };
    const fake = fakeLlm({ scenarios: scs(walked), concerns: cns({ concernId: 'CN1', ...cnRec() }) });
    const r = await analyseInteractions(clinic, analysis, components, mapping, { answered, artefactDir: dir, relationships: gold.relationships, previous }, fake.deps);
    expect(enumOf(fake.calls[0]!, 'scenarios', 'scenarioId')).toEqual(['S5', 'S6']);
    expect(enumOf(fake.calls[1]!, 'concerns', 'concernId')).toEqual(['CN1', 'none']);
    expect(r.output.scenarios[4]).not.toHaveProperty('judgedBeforeEdit');
    // The answer left S6 out (NOT-REWALKED): it is as it was, mark included.
    expect(r.output.scenarios[5]).toMatchObject({ status: 'unknown', judgedBeforeEdit: true });
    expect(r.output.concerns[0]).not.toHaveProperty('judgedBeforeEdit');
    // One the answer does not return is resolved, as for a concern a change claims.
    const resolved = await analyseInteractions(clinic, analysis, components, mapping, { answered, artefactDir: dir, relationships: gold.relationships, previous }, fakeLlm({ scenarios: scs(walked), concerns: cns() }).deps);
    expect(resolved.output.concerns).toEqual([]);
  });

  it('mutates none of what it was given', async () => {
    const output = deepFreeze(clone(gold));
    await expect(byHand(deepFreeze(with_((c) => (c.id === 'C3' ? { ...c, operationIds: [] } : c))), { output })).resolves.toMatchObject({ calls: 0 });
  });
});

// ---------------------------------------------------------------------------
describe('rules.ts', () => {
  it('RULES has exactly the 24 ids, all STEP5-', () => {
    const ids = Object.values(RULES);
    expect(ids).toHaveLength(24);
    expect(new Set(ids).size).toBe(24);
    for (const id of ids) expect(id).toMatch(/^STEP5-[A-Z-]+$/);
  });

  it('SCHEMA: a bad record is dropped with a warning in each list, a good neighbour stays', async () => {
    const { result } = await run({
      relationships: rels({ from: 'C3' }, relRec()),
      scenarios: scs(scRec({ walkthrough: '' }), scRec()),
      concerns: cns(cnRec({ description: 7 }), cnRec()),
    });
    const f = byRule(result.findings, RULES.SCHEMA);
    expect(f.map((x) => x.path)).toEqual(['/relationships/0', '/scenarios/0', '/concerns/0']);
    expect(f.every((x) => x.severity === 'warning' && x.recordId === undefined)).toBe(true);
    expect([result.output.relationships.length, result.output.scenarios.length, result.output.concerns.length]).toEqual([1, 1, 1]);
  });

  it.each(['relationships', 'scenarios', 'concerns'] as const)('SCHEMA: %s not a list is blocking and stops', async (name) => {
    const { result, calls } = await run({ [name]: { [name]: 'x' } });
    expect(byRule(result.findings, RULES.SCHEMA)).toEqual([{ ruleId: RULES.SCHEMA, severity: 'blocking', path: `/${name}`, message: expect.any(String) }]);
    expect(calls.map((c) => c.name)).toEqual(['relationships', 'scenarios', 'concerns'].slice(0, ['relationships', 'scenarios', 'concerns'].indexOf(name) + 1));
    expect(result.ok).toBe(false);
  });

  it('UNKNOWN-VALUE: replaced basis, mode, kind, status and concern kind keep the record', async () => {
    const { result } = await run({
      relationships: rels(relRec({ basis: 'assumed', mode: 'queued' })),
      scenarios: scs(scRec({ kind: 'happy', status: 'maybe' })),
      concerns: cns(cnRec({ kind: 'odd' })),
    });
    expect(byRule(result.findings, RULES.UNKNOWN_VALUE).map((f) => [f.path, f.recordId])).toEqual([
      ['/relationships/0/basis', 'REL1'],
      ['/relationships/0/mode', 'REL1'],
      ['/scenarios/0/kind', 'S1'],
      ['/scenarios/0/status', 'S1'],
      ['/concerns/0/kind', 'CN1'],
    ]);
    expect(result.output.relationships[0]).toMatchObject({ basis: 'unknown', mode: 'unknown' });
    expect(result.output.scenarios[0]).toMatchObject({ kind: 'unknown', status: 'unknown' });
  });

  it('UNKNOWN-COMPONENT: a relationship is dropped; in a scenario or concern list the id is removed', async () => {
    const { result } = await run({
      relationships: rels(relRec({ to: 'C9' }), relRec()),
      scenarios: scs(scRec({ componentIds: ['C9', 'C3'] })),
      concerns: cns(cnRec({ componentIds: ['C9', 'C1'] })),
    });
    const f = byRule(result.findings, RULES.UNKNOWN_COMPONENT);
    expect(f.map((x) => [x.path, x.recordId])).toEqual([
      ['/relationships/0/to', undefined],
      ['/scenarios/0/componentIds/0', 'S1'],
      ['/concerns/0/componentIds/0', 'CN1'],
    ]);
    expect(result.output.relationships).toHaveLength(1);
    expect(result.output.scenarios[0]!.componentIds).toEqual(['C3']);
    expect(result.output.concerns[0]!.componentIds).toEqual(['C1']);
  });

  it('SELF-DEPENDENCY and DUPLICATE-PAIR: dropped; the reverse pair is kept', async () => {
    const { result } = await run({ relationships: rels(relRec({ to: 'C3' }), relRec(), relRec({ capability: 'khác' }), relRec({ from: 'C2', to: 'C3' })) });
    expect(byRule(result.findings, RULES.SELF_DEPENDENCY).map((f) => f.severity)).toEqual(['warning']);
    expect(byRule(result.findings, RULES.DUPLICATE_PAIR).map((f) => [f.path, f.severity])).toEqual([['/relationships/2/to', 'info']]);
    expect(result.output.relationships.map((r) => [r.id, r.from, r.to])).toEqual([
      ['REL1', 'C3', 'C2'],
      ['REL2', 'C2', 'C3'],
    ]);
  });

  it('UNKNOWN-OPERATION and UNKNOWN-REQUIREMENT: ids removed, record stays', async () => {
    const { result } = await run({ relationships: rels(relRec({ operationIds: ['OP9', 'OP3'], requirementIds: ['R9', 'R4'] })), concerns: cns(cnRec({ requirementIds: ['R9'] })) });
    expect(byRule(result.findings, RULES.UNKNOWN_OPERATION).map((f) => f.path)).toEqual(['/relationships/0/operationIds/0']);
    expect(byRule(result.findings, RULES.UNKNOWN_REQUIREMENT).map((f) => f.path)).toEqual(['/relationships/0/requirementIds/0', '/concerns/0/requirementIds/0']);
    expect(result.output.relationships[0]).toMatchObject({ operationIds: ['OP3'], sourceRequirementIds: ['R4'] });
  });

  it('NO-SOURCE: explicit with no requirement left; not for inferred or unknown', async () => {
    const { result } = await run({
      relationships: rels(relRec({ basis: 'explicit', requirementIds: ['R9'] }), relRec({ from: 'C1', basis: 'inferred', requirementIds: [] }), relRec({ from: 'C1', to: 'C3', basis: 'unknown', requirementIds: [] })),
    });
    expect(byRule(result.findings, RULES.NO_SOURCE).map((f) => f.recordId)).toEqual(['REL1']);
  });

  it('UNKNOWN-WORKFLOW: set to null; UNKNOWN-SOURCE: key removed', async () => {
    const { result } = await run({ scenarios: scs(scRec({ workflowId: 'W9', sources: ['R9#1', 'R4#2'] })) });
    expect(byRule(result.findings, RULES.UNKNOWN_WORKFLOW).map((f) => f.path)).toEqual(['/scenarios/0/workflowId']);
    expect(byRule(result.findings, RULES.UNKNOWN_SOURCE).map((f) => f.path)).toEqual(['/scenarios/0/sources/0']);
    expect(result.output.scenarios[0]).toMatchObject({ workflowId: null, sources: [{ requirementId: 'R4', criterionIndex: 1 }] });
  });

  it('NO-COMPONENT, NO-GAP-TEXT and GAP-ON-COVERED', async () => {
    const { result } = await run({
      scenarios: scs(scRec({ componentIds: [] }), scRec({ status: 'partial', uncovered: null }), scRec({ status: 'not_covered', uncovered: null }), scRec({ uncovered: 'thừa' })),
    });
    expect(byRule(result.findings, RULES.NO_COMPONENT).map((f) => f.recordId)).toEqual(['S1']);
    expect(byRule(result.findings, RULES.NO_GAP_TEXT).map((f) => f.recordId)).toEqual(['S2', 'S3']);
    expect(byRule(result.findings, RULES.GAP_ON_COVERED).map((f) => [f.recordId, f.severity])).toEqual([['S4', 'info']]);
    expect(result.output.scenarios[3]!.uncovered).toBeNull();
  });

  it('UNKNOWN-RESPONSIBILITY: id removed', async () => {
    const { result } = await run({ concerns: cns(cnRec({ responsibilityIds: ['C9.R1', 'C2.R3'] })) });
    expect(byRule(result.findings, RULES.UNKNOWN_RESPONSIBILITY).map((f) => f.path)).toEqual(['/concerns/0/responsibilityIds/0']);
    expect(result.output.concerns[0]!.responsibilityIds).toEqual(['C2.R3']);
  });

  it('WORKFLOW-NOT-WALKED: one warning per workflow without a kept scenario', async () => {
    const { result } = await run({ scenarios: scs(scRec({ workflowId: 'W3' }), scRec({ workflowId: null })) });
    const f = byRule(result.findings, RULES.WORKFLOW_NOT_WALKED);
    expect(f.map((x) => x.severity)).toEqual(['warning', 'warning']);
    expect(f.map((x) => x.message)).toEqual([expect.stringContaining('W1'), expect.stringContaining('W2')]);
  });

  it('UNUSED-RELATIONSHIP: info with the record id for a relationship no scenario holds', async () => {
    const { result } = await run({ relationships: rels(relRec(), relRec({ from: 'C1', to: 'C2' })), scenarios: scs(scRec({ componentIds: ['C3', 'C2'] })) });
    expect(byRule(result.findings, RULES.UNUSED_RELATIONSHIP).map((f) => [f.recordId, f.path, f.severity])).toEqual([['REL2', '/relationships/1', 'info']]);
  });

  it('EMPTY-INPUT: no component or no operation, no call', async () => {
    const cases: [ComponentsOutput, WorkflowAnalysis][] = [
      [{ components: [] }, analysis],
      [components, { ...analysis, operations: [] }],
    ];
    for (const [comps, ops] of cases) {
      const fake = fakeLlm();
      const result = await analyseInteractions(clinic, ops, comps, mapping, { artefactDir: dir }, fake.deps);
      expect(fake.calls).toHaveLength(0);
      expect(result.findings).toEqual([{ ruleId: RULES.EMPTY_INPUT, severity: 'blocking', path: '', message: expect.any(String) }]);
      expect(result).toMatchObject({ ok: false, calls: 0, output: { relationships: [], scenarios: [], concerns: [] } });
    }
  });

  it('every finding parses and names a field', async () => {
    const { result } = await run({ relationships: rels(relRec({ basis: 'odd', operationIds: ['OP9'] })), scenarios: scs(scRec({ workflowId: 'W9', status: 'partial', uncovered: null })) });
    expect(result.findings.length).toBeGreaterThan(3);
    for (const f of result.findings) {
      expect(Finding.safeParse(f).success).toBe(true);
      expect(f.message).toMatch(/Field|Fields|record/);
    }
  });
});

// ---------------------------------------------------------------------------
describe('step.ts: ids, derived fields and failure paths', () => {
  it('ids follow kept order; workflowIds and relationshipIds are derived', async () => {
    const { result } = await run({
      relationships: rels(relRec({ to: 'C9' }), relRec({ operationIds: ['OP4', 'OP2'] }), relRec({ from: 'C1', to: 'C2', operationIds: [] })),
      scenarios: scs(scRec({ componentIds: ['C1', 'C3', 'C2'] }), scRec({ componentIds: ['C3'] })),
    });
    expect(result.output.relationships.map((r) => [r.id, r.workflowIds])).toEqual([
      ['REL1', ['W2', 'W3']],
      ['REL2', []],
    ]);
    expect(result.output.scenarios.map((s) => [s.id, s.relationshipIds])).toEqual([
      ['S1', ['REL1', 'REL2']],
      ['S2', []],
    ]);
  });

  it('a concern gets the owners of its responsibilities after its own components', async () => {
    const { result } = await run({ concerns: cns(cnRec({ componentIds: ['C3'], responsibilityIds: ['C1.R3', 'C2.R1', 'C1.R4'] })) });
    expect(result.output.concerns[0]).toMatchObject({ id: 'CN1', componentIds: ['C3', 'C1', 'C2'], sourceRequirementIds: ['R2'] });
  });

  it('empty lists are valid answers', async () => {
    const { result, calls } = await run({ relationships: rels(), scenarios: scs(), concerns: cns() });
    expect(calls).toHaveLength(3);
    expect(result.ok).toBe(true);
    expect(byRule(result.findings, RULES.WORKFLOW_NOT_WALKED)).toHaveLength(3);
  });

  it('first call fails: one call, only the wrapper finding', async () => {
    const { result, calls } = await run({ relationships: 'fail' });
    expect(calls).toHaveLength(1);
    expect(result.findings.map((f) => f.ruleId)).toEqual(['LLM-TIMEOUT']);
    expect(result.ok).toBe(false);
  });

  it('scenarios call fails: relationships kept, no set-level finding, no concerns call', async () => {
    const { result, calls } = await run({ scenarios: 'fail' });
    expect(calls.map((c) => c.name)).toEqual(['relationships', 'scenarios']);
    expect(result.output.relationships).toHaveLength(3);
    expect(byRule(result.findings, RULES.UNUSED_RELATIONSHIP)).toHaveLength(0);
    expect(byRule(result.findings, RULES.WORKFLOW_NOT_WALKED)).toHaveLength(0);
  });

  it('concerns call fails: relationships and scenarios kept', async () => {
    const { result } = await run({ concerns: 'fail' });
    expect([result.output.relationships.length, result.output.scenarios.length, result.output.concerns.length]).toEqual([3, 6, 0]);
    expect(result.ok).toBe(false);
  });

  it('no responsibility at all: the concerns call is skipped', async () => {
    const bare = ComponentsOutput.parse({ components: components.components.map((c) => ({ ...c, responsibilities: [] })) });
    const fake = fakeLlm();
    const result = await analyseInteractions(clinic, analysis, bare, mapping, { artefactDir: dir }, fake.deps);
    expect(fake.calls.map((c) => c.name)).toEqual(['relationships', 'scenarios']);
    expect(result.ok).toBe(true);
  });

  it('usage and latency are summed; a wrapper info finding comes first', async () => {
    const info: Finding = { ruleId: 'LLM-FENCED-JSON', severity: 'info', path: '', message: 'Fenced.' };
    const { result } = await run({}, {}, { findings: [info] });
    expect(result).toMatchObject({ ok: true, calls: 3, latencyMs: 15 });
    expect(result.usage).toEqual({ promptTokens: 300, completionTokens: 120, totalTokens: 420, reasoningTokens: 75, cachedTokens: null });
    expect(result.findings[0]).toEqual(info);
  });
});

// ---------------------------------------------------------------------------
describe('rules.ts: dependency graph', () => {
  const nodes = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `C${i + 1}`, kind: 'component' as const }));
  const link = (from: number, to: number) => ({ id: `REL${from}-${to}`, from: `C${from}`, to: `C${to}` });

  it('finds nothing on the clinic gold model', () => {
    expect(checkGraph(components.components, gold.relationships)).toEqual([]);
  });

  it('reports one warning per dependency cycle, naming its components and relationships', () => {
    const found = checkGraph(nodes(3), [link(1, 2), link(2, 3), link(3, 1)]);
    expect(found).toEqual([{ ruleId: RULES.DEPENDENCY_CYCLE, severity: 'warning', path: '/relationships', record: null, message: expect.stringContaining('C1, C2, C3') }]);
    expect(found[0]!.message).toContain('REL3-1');
  });

  it('does not count external systems in a cycle', () => {
    const external = [{ id: 'C1', kind: 'component' as const }, { id: 'C2', kind: 'external_system' as const }];
    expect(checkGraph(external, [link(1, 2), link(2, 1)])).toEqual([]);
  });

  it('reports a hub from four distinct neighbours that are at least half of the other components', () => {
    const fanIn = checkGraph(nodes(9), [2, 3, 4, 5].map((n) => link(n, 1)));
    expect(fanIn).toMatchObject([{ ruleId: RULES.HUB, severity: 'info', recordId: 'C1', message: expect.stringContaining('4 other components depend on C1') }]);
    const fanOut = checkGraph(nodes(5), [2, 3, 4, 5].map((n) => link(1, n)));
    expect(fanOut).toMatchObject([{ ruleId: RULES.HUB, recordId: 'C1', message: expect.stringContaining('C1 depends on 4') }]);
    expect(checkGraph(nodes(10), [2, 3, 4, 5].map((n) => link(n, 1)))).toEqual([]);
    expect(checkGraph(nodes(4), [2, 3, 4].map((n) => link(n, 1)))).toEqual([]);
  });

  it('is part of the step findings and never blocks', async () => {
    const [a, b] = COMP_IDS;
    const { result } = await run({ relationships: rels(relRec({ from: a, to: b }), relRec({ from: b, to: a })) });
    expect(byRule(result.findings, RULES.DEPENDENCY_CYCLE)).toHaveLength(1);
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('rules.ts: component size', () => {
  /** One component per size, with that many responsibilities. */
  const sized = (sizes: number[], kind: ComponentKind = 'component') =>
    sizes.map((n, i) => ({ id: `${kind === 'component' ? 'C' : 'X'}${i + 1}`, kind, responsibilities: Array.from({ length: n }) }));
  const large = (...models: ReturnType<typeof sized>[]) => checkSize(models.flat()).map((f) => f.recordId);

  it('reports a component from 13 responsibilities on, naming it, its size and the median', () => {
    expect(checkSize(sized([5, 13, 6]))).toEqual([
      { ruleId: RULES.LARGE_COMPONENT, severity: 'warning', path: '/components', record: null, recordId: 'C2', message: 'Component C2 holds 13 responsibilities, while the median of the internal components is 6.' },
    ]);
    expect(large(sized([5, 12, 6]))).toEqual([]);
  });

  it('reports it from twice the median on, not when the others are about as large', () => {
    expect(large(sized([14, 7, 7]))).toEqual(['C1']);
    expect(large(sized([14, 8, 8]))).toEqual([]);
    expect(large(sized([15, 14, 13, 14]))).toEqual([]);
    expect(large(sized([20]))).toEqual([]);
  });

  it('takes the mean of the two middle sizes as the median of an even number of components', () => {
    expect(checkSize(sized([13, 7, 6, 1]))).toMatchObject([{ recordId: 'C1', message: expect.stringContaining('is 6.5.') }]);
    expect(large(sized([13, 8, 6, 1]))).toEqual([]);
  });

  it('reports every large component of a model', () => {
    expect(large(sized([14, 3, 4, 13, 5]))).toEqual(['C1', 'C4']);
  });

  it('neither reports nor counts external systems', () => {
    expect(large(sized([3, 2]), sized([20], 'external_system'))).toEqual([]);
    // Counted, the small ones would lower the median from 7 to 1 and the big ones raise it from 6 to 13.
    expect(large(sized([13, 7, 1]), sized([1, 1], 'external_system'))).toEqual([]);
    expect(large(sized([13, 6, 6]), sized([20, 20], 'external_system'))).toEqual(['C1']);
  });

  it('finds nothing in an empty model or in the gold models', () => {
    for (const none of [[], sized([20], 'external_system'), components.components, mamaComponents.components]) expect(checkSize(none)).toEqual([]);
  });

  // Final models of the runs of 27/12/2026 the thresholds come from: the four to report, and the largest that are not.
  it.each([
    ['cmp-opus56-mama-crm-r1', [21, 8, 7, 7, 5, 5, 4, 3, 3, 2], ['C1']],
    ['cmp-opus56-mama-crm-r2', [14, 8, 7, 7, 6, 5, 4, 3, 3, 3, 3, 2], ['C1']],
    ['cmp-opus56-mama-crm-r3', [17, 9, 8, 7, 6, 6, 5, 4, 4, 3, 3, 2], ['C1']],
    ['cmp-sonnet56-mama-crm-r3', [15, 7, 6, 6, 5, 5, 4, 3, 3], ['C1']],
    ['cmp-opus56-clinic-r3', [12, 5, 3], []],
    ['cmp-sonnet56-clinic-r3', [12, 3, 1], []],
    ['cmp-opus56-biking2-r1', [11, 7, 6, 6, 6, 5, 4], []],
  ])('the sizes of %s', (_run, sizes, expected) => {
    expect(large(sized(sizes))).toEqual(expected);
  });

  it('is part of the step findings on every revision, never blocks and is no concern for step 7', async () => {
    const grown = clone(components);
    const [first] = grown.components;
    first!.responsibilities = Array.from({ length: 13 }, (_, i) => ({ ...first!.responsibilities[0]!, id: `${first!.id}.R${i + 1}` }));
    for (const revision of [{}, { relationships: gold.relationships }]) {
      const result = await analyseInteractions(clinic, analysis, grown, mapping, { answered, artefactDir: dir, ...revision }, fakeLlm().deps);
      expect(byRule(result.findings, RULES.LARGE_COMPONENT)).toEqual([{ ruleId: RULES.LARGE_COMPONENT, severity: 'warning', path: '/components', message: expect.any(String), recordId: first!.id }]);
      expect(result.ok).toBe(true);
      expect(result.output.concerns).toHaveLength(gold.concerns.length);
    }
  });
});

describe('artefacts', () => {
  it('a clean run writes the four files and a sub-directory per call', async () => {
    const { result, calls } = await run({}, {}, { writeFiles: true });
    expect(calls.map((c) => c.artefactDir)).toEqual(['relationships', 'scenarios', 'concerns'].map((n) => join(dir, n)));
    for (const n of ['relationships', 'scenarios', 'concerns']) expect(existsSync(join(dir, n, 'raw.json'))).toBe(true);
    expect(readOut('input.json')).toEqual({ input: clinic, answered, assumed: [], analysis, components, mapping });
    expect(readOut('output.json')).toEqual({ ...result.output, calls: 3 });
    expect(readOut('findings.json')).toEqual(result.findings);
    expect(Object.keys(readOut('normalized.json'))).toEqual(['relationships', 'scenarios', 'concerns']);
  });

  it('normalized.json keeps the replaced mark', async () => {
    await run({ scenarios: scs(scRec({ kind: 'happy' })) });
    expect(readOut('normalized.json').scenarios[0].replaced).toEqual({ kind: 'happy' });
  });

  it.each([
    ['empty input', () => analyseInteractions(clinic, analysis, { components: [] }, mapping, { artefactDir: dir }, fakeLlm().deps)],
    ['first call fails', () => run({ relationships: 'fail' }).then((r) => r.result)],
    ['not a list', () => run({ scenarios: { scenarios: 1 } }).then((r) => r.result)],
  ])('failure path %s writes all four files', async (_name, go) => {
    const result = await go();
    expect(readOut('output.json')).toEqual({ ...result.output, calls: result.calls });
    expect(readOut('findings.json')).toEqual(result.findings);
    expect(existsSync(join(dir, 'normalized.json'))).toBe(true);
    expect(readOut('input.json').input.title).toBe(clinic.title);
  });
});

// ---------------------------------------------------------------------------
describe('clinic gold fixture', () => {
  const raw = readJson('clinic/gold/5-interactions.json');
  const model = readJson('clinic/gold/model.json');
  const owners = new Map(components.components.flatMap((c) => c.responsibilities.map((r) => [r.id, c.id] as const)));

  it('has a Vietnamese note', () => {
    expect(raw.note).toContain('viết tay');
    expect(raw.note).toContain('chủ đồ án review');
  });

  it('relationships are those of gold/model.json plus the operations they serve', () => {
    expect(gold.relationships.map(({ operationIds: _o, workflowIds: _w, ...rest }) => rest)).toEqual(model.relationships);
  });

  it('references exist and derived fields agree', () => {
    for (const r of gold.relationships) {
      for (const id of [r.from, r.to]) expect(COMP_IDS).toContain(id);
      for (const id of r.operationIds) expect(OP_IDS).toContain(id);
      expect(r.workflowIds).toEqual(analysis.workflows.filter((w) => w.operationIds.some((id) => r.operationIds.includes(id))).map((w) => w.id));
    }
    for (const s of gold.scenarios) {
      expect(WF_IDS).toContain(s.workflowId);
      for (const ref of s.sources) expect(CLINIC_KEYS).toContain(keyOf(ref));
      const inside = new Set(s.componentIds);
      expect(s.relationshipIds).toEqual(gold.relationships.filter((r) => inside.has(r.from) && inside.has(r.to)).map((r) => r.id));
      expect(s.uncovered !== null).toBe(s.status === 'partial' || s.status === 'not_covered');
    }
    for (const c of gold.concerns) for (const id of c.responsibilityIds) expect(c.componentIds).toContain(owners.get(id));
    expect(gold.scenarios.map((s) => s.id)).toEqual(gold.scenarios.map((_, i) => `S${i + 1}`));
  });

  it('every workflow has a normal and an exception scenario; the R2 gap is recorded', () => {
    for (const w of WF_IDS) expect(gold.scenarios.filter((s) => s.workflowId === w).map((s) => s.kind)).toEqual(['normal', 'exception']);
    expect(gold.scenarios.filter((s) => s.status !== 'covered').every((s) => s.sources.some((ref) => ref.requirementId === 'R2'))).toBe(true);
    expect(gold.concerns.map((c) => [c.kind, c.sourceRequirementIds])).toEqual([['missing_responsibility', ['R2']]]);
  });

  it('round trip through the step gives the same output; only info findings (REL3 is in no scenario)', async () => {
    const fake = fakeLlm();
    const result = await analyseInteractions(clinic, analysis, components, mapping, { answered, artefactDir: dir }, fake.deps);
    expect(result.output).toEqual(gold);
    expect(result.ok).toBe(true);
    expect(result.findings.map((f) => [f.ruleId, f.severity, f.recordId])).toEqual([[RULES.UNUSED_RELATIONSHIP, 'info', 'REL3']]);
  });

  it('expectation files', () => {
    const clinicExpect = readJson('clinic/gold/5-interactions.expect.json');
    expect(Object.keys(clinicExpect).sort()).toEqual(['gapRequirementId', 'minRelationships', 'minScenarios', 'note', 'samples']);
    expect(clinicExpect.note).toContain('Đo lần đầu');
    expect(gold.relationships.length).toBeGreaterThanOrEqual(clinicExpect.minRelationships);
    expect(gold.scenarios.length).toBeGreaterThanOrEqual(clinicExpect.minScenarios);
    const mamaExpect = readJson('mama-crm/gold/5-interactions.expect.json');
    expect(Object.keys(mamaExpect).sort()).toEqual(['minRelationships', 'minScenarios', 'note']);
    expect(mamaExpect.note).toContain('provisional');
  });

  it('mama-crm step 4 fixture is a recorded run, not gold', () => {
    const recorded = readJson('mama-crm/gold/4-mapping.json');
    expect(recorded.note).toContain('KHÔNG phải gold viết tay');
    expect(mamaMapping.mappings).toHaveLength(51);
  });
});

// ---------------------------------------------------------------------------
describe('directory structure', () => {
  const stepDir = new URL('./', import.meta.url);
  const files = readdirSync(stepDir);
  const ALLOWED = ['contract.ts', 'prompt.ts', 'normalize.ts', 'rules.ts', 'step.ts', 'step.test.ts', 'step.live.test.ts'];
  // Only import and export statements: a quoted 'from' in a message or a field list is not an import.
  const specifiers = (text: string) => [...text.matchAll(/^\s*(?:import|export)\s[^;]*?from\s*['"]([^'"]+)['"]/gm)].map((m) => m[1]!);

  it('holds exactly the step files', () => {
    expect([...files].sort()).toEqual([...ALLOWED].sort());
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
      if (file.pathname.includes('/steps/5-interactions/')) continue;
      // pipeline/ is the one place that knows the order of the steps (CLAUDE.md).
      if (file.pathname.includes('/src/pipeline/')) continue;
      for (const s of specifiers(readFileSync(file, 'utf8'))) expect(s, file.pathname).not.toContain('5-interactions');
    }
  });
});
