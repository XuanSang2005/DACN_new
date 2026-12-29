import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { BoundaryProposal, CharacteristicRecord, CharacteristicsOutput, QualityKind } from '../../contracts/characteristics.js';
import type { AnsweredClarification } from '../../contracts/clarification.js';
import { ASSUMED_ANSWERS_RULE, ASSUMED_ANSWERS_TITLE } from '../../contracts/glossary.js';
import { ComponentsOutput } from '../../contracts/components.js';
import { Finding } from '../../contracts/finding.js';
import { SystemInput } from '../../contracts/input.js';
import { InteractionsOutput } from '../../contracts/interactions.js';
import { WorkflowAnalysis } from '../../contracts/workflows.js';
import { toProviderSchema } from '../../llm/schema.js';
import type { StructuredCall, StructuredResult } from '../../llm/structured.js';
import { buildCharacteristicsSchema, buildProposalsSchema } from './contract.js';
import { normalizeCharacteristic, normalizeCharacteristics, normalizeProposal, normalizeProposals } from './normalize.js';
import { buildCharacteristicsMessages, buildProposalsMessages } from './prompt.js';
import { RULES } from './rules.js';
import { analyseCharacteristics } from './step.js';

const readJson = (path: string): any => JSON.parse(readFileSync(new URL(`../../../cases/${path}`, import.meta.url), 'utf8'));
const clinic = SystemInput.parse(readJson('clinic/input.json'));
const mamaCrm = SystemInput.parse(readJson('mama-crm/input.json'));
const answered: AnsweredClarification[] = readJson('clinic/answers.json').answers;
const analysis = WorkflowAnalysis.parse(readJson('clinic/gold/2-workflows.json').analysis);
const components = ComponentsOutput.parse(readJson('clinic/gold/3-components.json').output);
const interactions = InteractionsOutput.parse(readJson('clinic/gold/5-interactions.json').output);
const mamaAnalysis = WorkflowAnalysis.parse(readJson('mama-crm/gold/2-workflows.json').analysis);
const mamaComponents = ComponentsOutput.parse(readJson('mama-crm/gold/3-components.json').output);
const mamaInteractions = InteractionsOutput.parse(readJson('mama-crm/gold/5-interactions.json').output);
const gold = CharacteristicsOutput.parse(readJson('clinic/gold/6-characteristics.json').output);

const USAGE = { promptTokens: 100, completionTokens: 40, totalTokens: 140, reasoningTokens: 25, cachedTokens: null };
const requirementsOf = (input: SystemInput) => [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints];
const REQ_IDS = requirementsOf(clinic).map((r) => r.id);
const OP_IDS = analysis.operations.map((o) => o.id);
const COMP_IDS = components.components.map((c) => c.id);
const QUALITIES = QualityKind.options.filter((q) => q !== 'unknown');

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const goldAnswers = {
  characteristics: {
    characteristics: gold.characteristics.map((c) => ({
      quality: c.quality,
      name: c.name,
      requirementIds: c.sourceRequirementIds,
      operationIds: c.operationIds,
      goal: c.goal,
      conditions: c.conditions,
      architectural: c.architectural,
      effect: c.effect,
      verification: c.verification,
      question: c.question,
    })),
  },
  proposals: { proposals: [] as unknown[] },
};

const chRec = (o: Record<string, unknown> = {}) => ({
  quality: 'security',
  name: 'Phân quyền',
  requirementIds: ['R4'],
  operationIds: ['OP3'],
  goal: 'Chặn truy cập sai.',
  conditions: null,
  architectural: true,
  effect: 'Tách quyền.',
  verification: null,
  question: null,
  ...o,
});
const prRec = (o: Record<string, unknown> = {}) => ({
  componentId: 'C3',
  operationIds: ['OP3'],
  targetComponentId: null,
  characteristicIds: ['CH1'],
  reason: 'Khác nhu cầu.',
  benefit: 'Tách tải.',
  tradeoffs: ['Thêm dependency.'],
  assumptions: [],
  ...o,
});
const chs = (...records: unknown[]) => ({ characteristics: records });
const prs = (...records: unknown[]) => ({ proposals: records });
/** Characteristics covering R3 and R5 too, so no REQUIREMENT-NOT-ANALYSED noise. */
const covering = (...records: unknown[]) => chs(...records, chRec({ quality: 'performance', requirementIds: ['R3', 'R5'], operationIds: [], architectural: false }));

type Entry = Record<string, unknown> | 'fail';
type Script = Partial<Record<'characteristics' | 'proposals', Entry>>;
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
  dir = mkdtempSync(join(tmpdir(), 'characteristics-'));
});

const byRule = (findings: Finding[], ruleId: string) => findings.filter((f) => f.ruleId === ruleId);
const readOut = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
const run = (script: Script = {}, extra: Record<string, unknown> = {}, fakeOptions: FakeOptions = {}) => {
  const fake = fakeLlm(script, fakeOptions);
  return analyseCharacteristics(clinic, analysis, components, interactions, { answered, artefactDir: dir, ...extra }, fake.deps).then((result) => ({ result, calls: fake.calls }));
};
const enumOf = (call: StructuredCall, list: string, field: string) => {
  const p = (toProviderSchema(call.schema) as any).properties[list].items.properties[field];
  return p.items?.enum ?? p.enum;
};

// ---------------------------------------------------------------------------
describe('contracts/characteristics.ts', () => {
  it('parses the gold records and rejects an extra field', () => {
    for (const c of gold.characteristics) expect(CharacteristicRecord.safeParse(c).success).toBe(true);
    expect(CharacteristicRecord.safeParse({ ...gold.characteristics[0], extra: 1 }).success).toBe(false);
    const proposal = { id: 'P1', ...prRec() };
    expect(BoundaryProposal.safeParse(proposal).success).toBe(true);
    expect(BoundaryProposal.safeParse({ ...proposal, extra: 1 }).success).toBe(false);
  });

  it.each(['', '  '])('rejects blank text %j', (blank) => {
    expect(CharacteristicRecord.safeParse({ ...gold.characteristics[0], goal: blank }).success).toBe(false);
    expect(CharacteristicRecord.safeParse({ ...gold.characteristics[0], question: blank }).success).toBe(false);
    expect(BoundaryProposal.safeParse({ id: 'P1', ...prRec({ tradeoffs: [blank] }) }).success).toBe(false);
  });

  it('quality has unknown, testability and simplicity; priority only must, should, could or null', () => {
    expect(QualityKind.options).toEqual(expect.arrayContaining(['unknown', 'testability', 'simplicity']));
    expect(CharacteristicRecord.safeParse({ ...gold.characteristics[0], priority: 'high' }).success).toBe(false);
  });

  it('imports only zod and ./input.js', () => {
    const text = readFileSync(new URL('../../contracts/characteristics.ts', import.meta.url), 'utf8');
    expect([...text.matchAll(/^\s*(?:import|export)\s[^;]*?from\s*['"]([^'"]+)['"]/gm)].map((m) => m[1]).sort()).toEqual(['./input.js', 'zod']);
  });
});

// ---------------------------------------------------------------------------
describe('contract.ts', () => {
  it('characteristics provider schema', () => {
    const item = (toProviderSchema(buildCharacteristicsSchema(REQ_IDS, OP_IDS)) as any).properties.characteristics.items;
    expect([...item.required].sort()).toEqual(['architectural', 'conditions', 'effect', 'goal', 'name', 'operationIds', 'quality', 'question', 'requirementIds', 'verification']);
    expect(item.properties.quality.enum).toEqual(QUALITIES);
    expect(item.properties.requirementIds.items.enum).toEqual(REQ_IDS);
    expect(item.properties.operationIds.items.enum).toEqual(OP_IDS);
    expect(item.properties.architectural).toEqual({ type: 'boolean' });
    for (const f of ['conditions', 'verification', 'question']) expect(item.properties[f]).toEqual({ type: ['string', 'null'] });
  });

  it('proposals provider schema', () => {
    const item = (toProviderSchema(buildProposalsSchema(COMP_IDS, OP_IDS, ['CH1', 'CH3'])) as any).properties.proposals.items;
    expect([...item.required].sort()).toEqual(['assumptions', 'benefit', 'characteristicIds', 'componentId', 'operationIds', 'reason', 'targetComponentId', 'tradeoffs']);
    expect(item.properties.componentId.enum).toEqual(COMP_IDS);
    // A nullable enum is rejected by Claude (HTTP 400, run 2026-11-18T16-30-51-202Z).
    expect(item.properties.targetComponentId).toEqual({ type: 'string', enum: [...COMP_IDS, 'none'] });
    expect(item.properties.characteristicIds.items.enum).toEqual(['CH1', 'CH3']);
  });

  it('mama-crm schemas build', () => {
    expect(() => toProviderSchema(buildCharacteristicsSchema(requirementsOf(mamaCrm).map((r) => r.id), mamaAnalysis.operations.map((o) => o.id)))).not.toThrow();
  });

  it('zod schemas reject values outside the lists', () => {
    const s = buildCharacteristicsSchema(REQ_IDS, OP_IDS);
    expect(s.safeParse(chs(chRec())).success).toBe(true);
    expect(s.safeParse(chs(chRec({ quality: 'unknown' }))).success).toBe(false);
    expect(s.safeParse(chs(chRec({ requirementIds: ['R9'] }))).success).toBe(false);
    expect(buildProposalsSchema(COMP_IDS, OP_IDS, ['CH1']).safeParse(prs(prRec({ characteristicIds: ['CH2'] }))).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe('prompt.ts', () => {
  const first = buildCharacteristicsMessages(clinic, { answered }, analysis, components, interactions);
  const second = buildProposalsMessages(clinic, { answered }, analysis, components, interactions, gold.characteristics.filter((c) => c.architectural));
  const headingsOf = (text: string) => text.split('\n').filter((l) => l.startsWith('## '));
  const BASE = [
    '## Context',
    '## Actors',
    '## Functional requirements',
    '## Non-functional requirements',
    '## Constraints',
    '## Metric priorities (highest first)',
    '## Operating conditions',
    '## Questions already answered by the Solution Architect',
    '## Operations',
    '## Components',
    '## Dependencies',
  ];

  it('assumed answers: own section right after the Solution Architect answers, and the rule in the system prompt', () => {
    const assumed: AnsweredClarification[] = [{ question: 'Ai tạo slot khám?', requirementIds: ['R1'], answer: 'Nhân viên phòng khám tạo slot.' }];
    const heading = `## ${ASSUMED_ANSWERS_TITLE}`;
    for (const m of [buildCharacteristicsMessages(clinic, { answered, assumed }, analysis, components, interactions), buildProposalsMessages(clinic, { answered, assumed }, analysis, components, interactions, gold.characteristics.filter((c) => c.architectural))]) {
      const headings = m[1]!.content.split('\n').filter((l) => l.startsWith('## '));
      expect(headings[headings.indexOf('## Questions already answered by the Solution Architect') + 1]).toBe(heading);
      expect(m[1]!.content).toContain(`${heading}\n1. [R1] Question: Ai tạo slot khám?`);
    }
    for (const m of [first, second]) {
      expect(m[1]!.content).not.toContain(heading);
      expect(m[0]!.content).toContain(ASSUMED_ANSWERS_RULE.plain);
    }
  });

  it('questions already asked without an answer: own section in the first call, and the rule not to ask them again', () => {
    // 30 stored runs of 27/12/2026: this step asked again what step 1 had asked for later (a peak load, a coverage threshold), because it did not see those questions.
    const heading = '## Questions already asked, without an answer';
    const m = buildCharacteristicsMessages(clinic, { answered }, analysis, components, interactions, [{ question: 'Bao nhiêu người dùng cùng lúc?', requirementIds: ['R4', 'R5'] }]);
    expect(m[1]!.content).toContain(`${heading}\n- [R4, R5] Bao nhiêu người dùng cùng lúc?`);
    expect(headingsOf(m[1]!.content)).toEqual([...BASE.slice(0, 8), heading, ...BASE.slice(8), '## Output language']);
    expect(m[0]!.content).toContain('null otherwise, also when a question in the user message, answered or not, already asks for it');
    expect(first[1]!.content).not.toContain(heading);
  });

  it('headings come in order and Output language is last', () => {
    expect(headingsOf(first[1]!.content)).toEqual([...BASE, '## Output language']);
    expect(headingsOf(second[1]!.content)).toEqual([...BASE, '## Architectural characteristics', '## Output language']);
    for (const m of [first, second]) {
      expect(m.map((x) => x.role)).toEqual(['system', 'user']);
      expect(m[1]!.content.slice(m[1]!.content.lastIndexOf('## Output language'))).toContain(`"${clinic.functional_requirements[0]!.text}"`);
    }
  });

  it('shows the input, metric priorities, operations, components and dependencies', () => {
    for (const user of [first[1]!.content, second[1]!.content]) {
      for (const r of requirementsOf(clinic)) expect(user).toContain(r.text);
      clinic.design_preferences.metric_priorities.forEach((m, i) => expect(user).toContain(`${i + 1}. ${m}`));
      for (const a of answered) expect(user).toContain(a.answer);
      for (const o of analysis.operations) expect(user).toContain(`[${o.id}] ${o.name}`);
      for (const c of components.components) expect(user).toContain(`[${c.id}] ${c.name}`);
      expect(user).toContain('Tra cứu dữ liệu (C3) depends on Kiểm soát truy cập (C2) for: kiểm tra quyền xem dữ liệu [inferred]');
    }
  });

  it('the proposals message lists only the given characteristics', () => {
    const user = second[1]!.content;
    expect(user).toContain('[CH1] Slot và lịch hẹn nhất quán (data_integrity)');
    expect(user).toContain('[CH3]');
    expect(user).not.toContain('[CH2]');
    const wide = buildProposalsMessages(clinic, { answered: [] }, analysis, components, interactions, [{ ...gold.characteristics[0]!, operationIds: [] }])[1]!.content;
    expect(wide).toContain('operations: (the system as a whole)');
  });

  it('declined moves of earlier passes reach the proposals call only on a recheck', () => {
    const settled = [{ issueId: 'P1', source: 'proposal' as const, issueText: 'Move operations out of Tra cứu dữ liệu to a new component: khác tải.', decision: 'decline' as const, reason: 'Không đủ khác biệt.', question: null }];
    expect(second[1]!.content).not.toContain('Settled in earlier passes');
    const recheck = buildProposalsMessages(clinic, { answered }, analysis, components, interactions, gold.characteristics.filter((c) => c.architectural), settled);
    expect(recheck[1]!.content).toContain('## Settled in earlier passes\n- (declined) Move operations out of Tra cứu dữ liệu');
    expect(recheck[0]!.content).toContain('do not propose again a move it lists as declined');
  });

  it('system prompts state each point', () => {
    const a = first[0]!.content;
    const b = second[0]!.content;
    for (const word of ['every non-functional requirement and every constraint', 'architectural', 'operationIds', 'metric priorities', 'question', 'verification', 'false']) expect(a).toContain(word);
    // Two of the first three cases ask for an easy screen or API: that is not the simplicity stage 4.6 rates.
    expect(a).toContain('`simplicity` is about the design');
    for (const word of ['differ', 'An empty list is a valid', 'characteristicIds', 'Never empty', 'tradeoffs', 'targetComponentId', '`none` for a new component']) expect(b).toContain(word);
    for (const s of [a, b]) expect(s).toContain('Do not invent');
  });

  it('mama-crm: every requirement and component is present', () => {
    const user = buildCharacteristicsMessages(mamaCrm, { answered: [] }, mamaAnalysis, mamaComponents, mamaInteractions)[1]!.content;
    for (const r of requirementsOf(mamaCrm)) expect(user).toContain(`[${r.id}]`);
    for (const c of mamaComponents.components) expect(user).toContain(`[${c.id}] ${c.name}`);
    expect(user).not.toContain('## Questions already answered by the Solution Architect');
  });
});

// ---------------------------------------------------------------------------
describe('normalize.ts', () => {
  const chIds = { requirementIds: REQ_IDS, operationIds: OP_IDS };
  const prIds = { componentIds: COMP_IDS, operationIds: OP_IDS, characteristicIds: ['CH1', 'CH3'] };

  it('characteristic: trims, lists, nulls, boolean strings, quality folding', () => {
    expect(normalizeCharacteristic(chRec({ quality: ' Data Integrity ', requirementIds: 'r4', operationIds: null, conditions: '', question: 'null', architectural: 'False', goal: ' g ' }), chIds)).toEqual(
      chRec({ quality: 'data_integrity', requirementIds: ['R4'], operationIds: [], conditions: null, question: null, architectural: false, goal: 'g' }),
    );
  });

  it('characteristic: every quality the contract offers is kept, however it is spelt', () => {
    for (const quality of QUALITIES) {
      expect(normalizeCharacteristic(chRec({ quality }), chIds)).toEqual(chRec({ quality }));
      expect(normalizeCharacteristic(chRec({ quality: ` ${quality.toUpperCase().replaceAll('_', ' ')} ` }), chIds)).toEqual(chRec({ quality }));
    }
  });

  it('characteristic: an unknown quality becomes unknown with a mark; a non-boolean string stays', () => {
    expect(normalizeCharacteristic(chRec({ quality: 'usability' }), chIds)).toEqual({ ...chRec({ quality: 'unknown' }), replaced: { quality: 'usability' } });
    expect((normalizeCharacteristic(chRec({ architectural: 'yes' }), chIds) as any).architectural).toBe('yes');
  });

  it('proposal: ids, null target, lists', () => {
    expect(normalizeProposal(prRec({ componentId: ' c3 ', targetComponentId: 'NULL', operationIds: 'op3', characteristicIds: ['ch1', 'CH1'], tradeoffs: [' a ', ''], assumptions: null }), prIds)).toEqual(
      prRec({ tradeoffs: ['a'] }),
    );
    expect((normalizeProposal(prRec({ targetComponentId: 'c1' }), prIds) as any).targetComponentId).toBe('C1');
    for (const t of ['none', ' NONE ']) expect((normalizeProposal(prRec({ targetComponentId: t }), prIds) as any).targetComponentId).toBeNull();
  });

  it('drops a raw replaced key, passes non-records, does not mutate', () => {
    expect(normalizeCharacteristic(deepFreeze(chRec({ replaced: { quality: 'x' } })), chIds)).toEqual(chRec());
    for (const v of [null, 3, 'x', []]) expect(normalizeProposal(v, prIds)).toBe(v);
  });

  it('list functions: null for missing data and a non-list', () => {
    expect(normalizeCharacteristics(undefined, chIds)).toBeNull();
    expect(normalizeProposals({ proposals: {} }, prIds)).toBeNull();
    expect(normalizeProposals({ proposals: [prRec()] }, prIds)).toEqual([prRec()]);
  });
});

// ---------------------------------------------------------------------------
describe('step.ts: calls', () => {
  it('clinic: characteristics then proposals, with the generated enums', async () => {
    const { calls } = await run();
    expect(calls.map((c) => c.name)).toEqual(['characteristics', 'proposals']);
    expect(enumOf(calls[0]!, 'characteristics', 'requirementIds')).toEqual(REQ_IDS);
    expect(enumOf(calls[1]!, 'proposals', 'characteristicIds')).toEqual(['CH1', 'CH3']);
    expect(calls[1]!.messages[1]!.content).toContain('[CH3] Phân quyền theo chủ sở hữu và phòng khám (security)');
  });

  it('no architectural characteristic: no proposals call', async () => {
    const { calls, result } = await run({ characteristics: covering(chRec({ architectural: false })) });
    expect(calls.map((c) => c.name)).toEqual(['characteristics']);
    expect(result.ok).toBe(true);
  });

  it('passes sample, reasoningEffort and useCache only when given; calls never overlap', async () => {
    const track = { inFlight: 0, max: 0 };
    const plain = await run({}, {}, { track });
    for (const c of plain.calls) expect('reasoningEffort' in c || 'useCache' in c || 'sample' in c).toBe(false);
    expect(track.max).toBe(1);
    const given = await run({}, { sample: 1, reasoningEffort: 'low', useCache: false });
    for (const c of given.calls) expect(c).toMatchObject({ sample: 1, reasoningEffort: 'low', useCache: false });
  });

  it('mutates none of its arguments', async () => {
    const args = [clone(clinic), clone(analysis), clone(components), clone(interactions)] as const;
    for (const a of args) deepFreeze(a);
    await expect(analyseCharacteristics(args[0], args[1], args[2], args[3], { artefactDir: dir }, fakeLlm().deps)).resolves.toMatchObject({ ok: true });
  });
});

// ---------------------------------------------------------------------------
describe('step.ts: recheck after step 7 (previous)', () => {
  const proposal = (id: string): BoundaryProposal => ({ id, componentId: 'C1', operationIds: ['OP2'], targetComponentId: null, characteristicIds: ['CH3'], reason: 'r', benefit: 'b', tradeoffs: [], assumptions: [] });
  const earlier = { ...gold, proposals: [proposal('P1'), proposal('P2')] };
  /** OP2 moved from C1 to C3. */
  const moved = { components: components.components.map((c) => (c.id === 'C1' ? { ...c, operationIds: ['OP1'] } : c.id === 'C3' ? { ...c, operationIds: [...c.operationIds, 'OP2'] } : c)) };
  const recheck = (now: typeof components, openProposalIds: string[], script: Script = {}) => {
    const fake = fakeLlm(script);
    const previous = { components: components.components, output: earlier, openProposalIds };
    return analyseCharacteristics(clinic, analysis, now, interactions, { answered, artefactDir: dir, previous }, fake.deps).then((result) => ({ result, calls: fake.calls }));
  };

  it('no operation moved: no call; the characteristics stay and only the proposals step 7 left open carry over', async () => {
    const { result, calls } = await recheck(components, ['P2']);
    expect(calls).toEqual([]);
    expect(result.calls).toBe(0);
    expect(result.output.characteristics).toEqual(gold.characteristics);
    expect(result.output.proposals).toEqual([proposal('P2')]);
    expect(readOut('input.json').previous.openProposalIds).toEqual(['P2']);
  });

  it('a component added without operations does not count as a move', async () => {
    const added = { components: [...components.components, { ...components.components[1]!, id: 'C4', operationIds: [] }] };
    const { calls } = await recheck(added, []);
    expect(calls).toEqual([]);
  });

  it('an operation moved: the characteristics stay with their components derived again, and only the proposals call runs', async () => {
    const { result, calls } = await recheck(moved, ['P1', 'P2'], { proposals: prs(prRec({ componentId: 'C3', operationIds: ['OP2'] })) });
    expect(calls.map((c) => c.name)).toEqual(['proposals']);
    expect(result.output.characteristics.map((c) => c.id)).toEqual(gold.characteristics.map((c) => c.id));
    expect(result.output.characteristics.find((c) => c.id === 'CH1')!.componentIds).toEqual(['C1', 'C3']);
    expect(result.output.proposals).toEqual([expect.objectContaining({ id: 'P1', componentId: 'C3' })]);
  });

  it('the reviewer moved it by hand: nobody is asked; a proposal stays only while it still says something (ADR 0023)', async () => {
    const onto = (id: string, targetComponentId: string): BoundaryProposal => ({ ...proposal(id), operationIds: ['OP1'], targetComponentId });
    // P1 moves OP2, which has left C1. P3 moves OP1 to C2, P4 to a component that is not there.
    const output = { ...gold, proposals: [proposal('P1'), onto('P2', 'C2'), onto('P3', 'C2'), onto('P4', 'C9')] };
    const callStructured = () => { throw new Error('Nobody is asked about an edit by hand.'); };
    const previous = { components: components.components, output, openProposalIds: ['P1', 'P3', 'P4'], byHand: true };
    const result = await analyseCharacteristics(clinic, analysis, moved, interactions, { answered, artefactDir: dir, previous }, { callStructured });
    expect(result).toMatchObject({ ok: true, calls: 0 });
    expect(result.output.proposals.map((p) => p.id)).toEqual(['P3']);
    expect(result.output.characteristics.find((c) => c.id === 'CH1')!.componentIds).toEqual(['C1', 'C3']);
    expect(readOut('output.json').calls).toBe(0);
  });

  it('REQUIREMENT-NOT-ANALYSED is reported again from the kept characteristics', async () => {
    const narrow = { ...earlier, characteristics: gold.characteristics.filter((c) => !c.sourceRequirementIds.includes('R5')) };
    const fake = fakeLlm();
    const result = await analyseCharacteristics(clinic, analysis, components, interactions, { artefactDir: dir, previous: { components: components.components, output: narrow, openProposalIds: [] } }, fake.deps);
    expect(byRule(result.findings, RULES.REQUIREMENT_NOT_ANALYSED).map((f) => f.message)).toEqual([expect.stringContaining('R5')]);
  });
});

// ---------------------------------------------------------------------------
describe('rules.ts', () => {
  it('RULES has exactly the 14 ids, all STEP6-', () => {
    const ids = Object.values(RULES);
    expect(ids).toHaveLength(14);
    expect(new Set(ids).size).toBe(14);
    for (const id of ids) expect(id).toMatch(/^STEP6-[A-Z-]+$/);
  });

  it('SCHEMA: bad records dropped with a warning; not a list is blocking', async () => {
    const { result } = await run({ characteristics: covering({ quality: 'security' }, chRec()), proposals: prs({ componentId: 'C3' }) });
    expect(byRule(result.findings, RULES.SCHEMA).map((f) => [f.path, f.severity])).toEqual([
      ['/characteristics/0', 'warning'],
      ['/proposals/0', 'warning'],
    ]);
    for (const name of ['characteristics', 'proposals'] as const) {
      const r = await run({ [name]: { [name]: 1 } });
      expect(byRule(r.result.findings, RULES.SCHEMA)).toEqual([{ ruleId: RULES.SCHEMA, severity: 'blocking', path: `/${name}`, message: expect.any(String) }]);
      expect(r.result.ok).toBe(false);
    }
  });

  it('UNKNOWN-VALUE, UNKNOWN-REQUIREMENT and UNKNOWN-OPERATION keep the characteristic', async () => {
    const { result } = await run({ characteristics: covering(chRec({ quality: 'usability', requirementIds: ['R9', 'R4'], operationIds: ['OP9', 'OP3'] })) });
    expect(byRule(result.findings, RULES.UNKNOWN_VALUE).map((f) => [f.path, f.recordId])).toEqual([['/characteristics/0/quality', 'CH1']]);
    expect(byRule(result.findings, RULES.UNKNOWN_REQUIREMENT).map((f) => f.recordId)).toEqual(['CH1']);
    expect(byRule(result.findings, RULES.UNKNOWN_OPERATION).map((f) => f.path)).toEqual(['/characteristics/0/operationIds/0']);
    expect(result.output.characteristics[0]).toMatchObject({ quality: 'unknown', sourceRequirementIds: ['R4'], operationIds: ['OP3'] });
  });

  it('NO-SOURCE: a characteristic with no requirement left is dropped, its id findings carry no recordId', async () => {
    const { result } = await run({ characteristics: covering(chRec({ requirementIds: ['R9'] }), chRec()) });
    expect(byRule(result.findings, RULES.NO_SOURCE).map((f) => [f.path, f.recordId])).toEqual([['/characteristics/0/requirementIds', undefined]]);
    expect(byRule(result.findings, RULES.UNKNOWN_REQUIREMENT)[0]!.recordId).toBeUndefined();
    expect(result.output.characteristics.map((c) => c.id)).toEqual(['CH1', 'CH2']);
  });

  it('REQUIREMENT-NOT-ANALYSED: one warning per NFR or constraint no characteristic cites; FRs are not required', async () => {
    const { result } = await run({ characteristics: chs(chRec({ requirementIds: ['R4'] })) });
    const f = byRule(result.findings, RULES.REQUIREMENT_NOT_ANALYSED);
    expect(f.map((x) => x.message)).toEqual([expect.stringContaining('R3'), expect.stringContaining('R5')]);
    expect(f.every((x) => x.severity === 'warning')).toBe(true);
  });

  it('UNKNOWN-COMPONENT and SELF-TARGET drop the proposal', async () => {
    const { result } = await run({
      characteristics: covering(chRec()),
      proposals: prs(prRec({ componentId: 'C9' }), prRec({ targetComponentId: 'C9' }), prRec({ targetComponentId: 'C3' }), prRec({ targetComponentId: 'C2' })),
    });
    expect(byRule(result.findings, RULES.UNKNOWN_COMPONENT).map((f) => f.path)).toEqual(['/proposals/0/componentId', '/proposals/1/targetComponentId']);
    expect(byRule(result.findings, RULES.SELF_TARGET).map((f) => f.path)).toEqual(['/proposals/2/targetComponentId']);
    expect(result.output.proposals.map((p) => [p.id, p.targetComponentId])).toEqual([['P1', 'C2']]);
  });

  it('OPERATION-NOT-IN-COMPONENT removes the id; NO-OPERATION drops when none is left', async () => {
    const { result } = await run({ characteristics: covering(chRec()), proposals: prs(prRec({ operationIds: ['OP1', 'OP3'] }), prRec({ operationIds: ['OP1'] })) });
    expect(byRule(result.findings, RULES.OPERATION_NOT_IN_COMPONENT).map((f) => [f.path, f.recordId])).toEqual([
      ['/proposals/0/operationIds/0', 'P1'],
      ['/proposals/1/operationIds/0', undefined],
    ]);
    expect(byRule(result.findings, RULES.NO_OPERATION).map((f) => f.path)).toEqual(['/proposals/1/operationIds']);
    expect(result.output.proposals.map((p) => p.operationIds)).toEqual([['OP3']]);
  });

  it('UNKNOWN-CHARACTERISTIC and NO-SOURCE: a proposal without an architectural characteristic is dropped', async () => {
    const { result } = await run({
      characteristics: covering(chRec(), chRec({ architectural: false })),
      proposals: prs(prRec({ characteristicIds: ['CH2'] }), prRec({ characteristicIds: ['CH9', 'CH1'] })),
    });
    expect(byRule(result.findings, RULES.UNKNOWN_CHARACTERISTIC).map((f) => [f.path, f.recordId])).toEqual([
      ['/proposals/0/characteristicIds/0', undefined],
      ['/proposals/1/characteristicIds/0', 'P1'],
    ]);
    expect(byRule(result.findings, RULES.NO_SOURCE).map((f) => f.path)).toEqual(['/proposals/0/characteristicIds']);
    expect(result.output.proposals.map((p) => p.characteristicIds)).toEqual([['CH1']]);
  });

  it('MOVES-ALL and UNRELATED-SOURCE warn but keep the proposal', async () => {
    const { result } = await run({
      characteristics: covering(chRec({ operationIds: ['OP1'] })),
      proposals: prs(prRec({ operationIds: ['OP3', 'OP4'] })),
    });
    expect(byRule(result.findings, RULES.MOVES_ALL).map((f) => f.recordId)).toEqual(['P1']);
    expect(byRule(result.findings, RULES.UNRELATED_SOURCE).map((f) => f.recordId)).toEqual(['P1']);
    expect(result.output.proposals).toHaveLength(1);
  });

  it('EMPTY-INPUT: no component, no call', async () => {
    const fake = fakeLlm();
    const result = await analyseCharacteristics(clinic, analysis, { components: [] }, interactions, { artefactDir: dir }, fake.deps);
    expect(fake.calls).toHaveLength(0);
    expect(result.findings).toEqual([{ ruleId: RULES.EMPTY_INPUT, severity: 'blocking', path: '', message: expect.any(String) }]);
    expect(result).toMatchObject({ ok: false, calls: 0, output: { characteristics: [], proposals: [] } });
  });

  it('every finding parses and names a field', async () => {
    const { result } = await run({ characteristics: chs(chRec({ quality: 'odd', operationIds: ['OP9'] })), proposals: prs(prRec({ operationIds: ['OP3', 'OP4'], characteristicIds: ['CH9', 'CH1'] })) });
    expect(result.findings.length).toBeGreaterThan(4);
    for (const f of result.findings) {
      expect(Finding.safeParse(f).success).toBe(true);
      expect(f.message).toMatch(/Field|Fields|record/);
    }
  });
});

// ---------------------------------------------------------------------------
describe('step.ts: ids, derived fields and failure paths', () => {
  it('priority is the highest of the sources; componentIds hold the operations', async () => {
    const { result } = await run({
      characteristics: covering(chRec({ requirementIds: ['R4', 'R5'], operationIds: ['OP3', 'OP1', 'OP4'] }), chRec({ requirementIds: ['R1'], operationIds: [] })),
    });
    expect(result.output.characteristics.map((c) => [c.id, c.priority, c.componentIds])).toEqual([
      ['CH1', 'must', ['C3', 'C1']],
      ['CH2', null, []],
      ['CH3', 'must', []],
    ]);
  });

  it('first call fails: one call, only the wrapper finding', async () => {
    const { result, calls } = await run({ characteristics: 'fail' });
    expect(calls).toHaveLength(1);
    expect(result.findings.map((f) => f.ruleId)).toEqual(['LLM-TIMEOUT']);
    expect(result.ok).toBe(false);
  });

  it('proposals call fails: characteristics kept', async () => {
    const { result } = await run({ proposals: 'fail' });
    expect(result.output.characteristics).toHaveLength(4);
    expect(result.ok).toBe(false);
  });

  it('usage and latency are summed; a wrapper info finding comes first', async () => {
    const info: Finding = { ruleId: 'LLM-FENCED-JSON', severity: 'info', path: '', message: 'Fenced.' };
    const { result } = await run({}, {}, { findings: [info] });
    expect(result).toMatchObject({ ok: true, calls: 2, latencyMs: 10 });
    expect(result.usage).toEqual({ promptTokens: 200, completionTokens: 80, totalTokens: 280, reasoningTokens: 50, cachedTokens: null });
    expect(result.findings[0]).toEqual(info);
  });
});

// ---------------------------------------------------------------------------
describe('artefacts', () => {
  it('a clean run writes the four files and a sub-directory per call', async () => {
    const { result, calls } = await run({}, {}, { writeFiles: true });
    expect(calls.map((c) => c.artefactDir)).toEqual([join(dir, 'characteristics'), join(dir, 'proposals')]);
    for (const n of ['characteristics', 'proposals']) expect(existsSync(join(dir, n, 'raw.json'))).toBe(true);
    expect(readOut('input.json')).toEqual({ input: clinic, answered, assumed: [], analysis, components, interactions });
    expect(readOut('output.json')).toEqual({ ...result.output, calls: 2 });
    expect(readOut('findings.json')).toEqual(result.findings);
    expect(Object.keys(readOut('normalized.json'))).toEqual(['characteristics', 'proposals']);
  });

  it.each([
    ['empty input', () => analyseCharacteristics(clinic, analysis, { components: [] }, interactions, { artefactDir: dir }, fakeLlm().deps)],
    ['first call fails', () => run({ characteristics: 'fail' }).then((r) => r.result)],
  ])('failure path %s writes all four files', async (_name, go) => {
    const result = await go();
    expect(readOut('output.json')).toEqual({ ...result.output, calls: result.calls });
    expect(readOut('findings.json')).toEqual(result.findings);
    expect(existsSync(join(dir, 'normalized.json'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('clinic gold fixture', () => {
  const raw = readJson('clinic/gold/6-characteristics.json');

  it('has a Vietnamese note', () => {
    expect(raw.note).toContain('viết tay');
    expect(raw.note).toContain('chủ đồ án review');
  });

  it('references exist and derived fields agree', () => {
    const holder = new Map(components.components.flatMap((c) => c.operationIds.map((op) => [op, c.id] as const)));
    for (const c of gold.characteristics) {
      for (const id of c.sourceRequirementIds) expect(REQ_IDS).toContain(id);
      for (const id of c.operationIds) expect(OP_IDS).toContain(id);
      expect(c.componentIds).toEqual([...new Set(c.operationIds.map((op) => holder.get(op)!))]);
    }
    expect(gold.characteristics.map((c) => c.id)).toEqual(['CH1', 'CH2', 'CH3', 'CH4']);
    const cited = new Set(gold.characteristics.flatMap((c) => c.sourceRequirementIds));
    for (const r of [...clinic.non_functional_requirements, ...clinic.constraints]) expect(cited.has(r.id)).toBe(true);
  });

  it('R3 and R5 are not architectural; no proposal', () => {
    const of = (id: string) => gold.characteristics.filter((c) => c.sourceRequirementIds.includes(id));
    expect(of('R3').every((c) => !c.architectural)).toBe(true);
    expect(of('R5').every((c) => !c.architectural)).toBe(true);
    expect(gold.proposals).toEqual([]);
  });

  it('round trip through the step gives the same output with no finding', async () => {
    const { result, calls } = await run();
    expect(result.output).toEqual(gold);
    expect(result.findings).toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it('expectation files', () => {
    const clinicExpect = readJson('clinic/gold/6-characteristics.expect.json');
    expect(Object.keys(clinicExpect).sort()).toEqual(['maxProposals', 'note', 'samples']);
    expect(gold.proposals.length).toBeLessThanOrEqual(clinicExpect.maxProposals);
    const mamaExpect = readJson('mama-crm/gold/6-characteristics.expect.json');
    expect(Object.keys(mamaExpect).sort()).toEqual(['minCharacteristics', 'note']);
    expect(mamaExpect.note).toContain('provisional');
  });

  it('mama-crm step 5 fixture is a recorded run, not gold', () => {
    expect(readJson('mama-crm/gold/5-interactions.json').note).toContain('KHÔNG phải gold viết tay');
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
      if (file.pathname.includes('/steps/6-characteristics/')) continue;
      // pipeline/ is the one place that knows the order of the steps (CLAUDE.md).
      if (file.pathname.includes('/src/pipeline/')) continue;
      for (const s of specifiers(readFileSync(file, 'utf8'))) expect(s, file.pathname).not.toContain('6-characteristics');
    }
  });
});
