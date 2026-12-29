import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { AnsweredClarification, ClarificationRecord } from '../../contracts/clarification.js';
import type { Finding } from '../../contracts/finding.js';
import { SystemInput } from '../../contracts/input.js';
import { toProviderSchema } from '../../llm/schema.js';
import type { StructuredCall, StructuredResult } from '../../llm/structured.js';
import { buildLlmSchema } from './contract.js';
import { normalizeIssue } from './normalize.js';
import { buildMessages } from './prompt.js';
import { clarify } from './step.js';

const readJson = (path: string): any => JSON.parse(readFileSync(new URL(`../../../cases/${path}`, import.meta.url), 'utf8'));
const clinic = SystemInput.parse(readJson('clinic/input.json'));
const mamaCrm = SystemInput.parse(readJson('mama-crm/input.json'));
const answers = readJson('clinic/answers.json');
const gold = readJson('clinic/gold/1-clarify.json');
const labels = readJson('clinic/gold/1-clarify.labels.json');
const mamaCrmGold = readJson('mama-crm/gold/1-clarify.json');

const requirementsOf = (input: SystemInput) => [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints];
const idsOf = (input: SystemInput) => requirementsOf(input).map((r) => r.id);

const USAGE = { promptTokens: 100, completionTokens: 40, totalTokens: 140, reasoningTokens: 25, cachedTokens: null };

function issue(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'business_gap',
    requirementIds: ['R2'],
    summary: 'R2 không nói ai được hủy lịch.',
    affects: 'Trách nhiệm kiểm tra quyền hủy lịch.',
    question: 'Ai được phép hủy lịch hẹn?',
    options: [...OPTIONS],
    recommended: '1',
    neededBy: 'component_modelling',
    ...overrides,
  };
}
const OPTIONS = ['Chỉ bệnh nhân hủy lịch của mình.', 'Chỉ nhân viên phòng khám.', 'Cả bệnh nhân và nhân viên phòng khám.'] as const;
/** What a design_alternative carries: no question, so no options. */
const UNASKED = { question: null, options: [], recommended: 'none' };

/** Fake callStructured answering with `issues`; records the calls it received. */
function fakeLlm(issues: unknown, extra: Partial<StructuredResult> = {}) {
  const calls: StructuredCall[] = [];
  const callStructured = async (call: StructuredCall): Promise<StructuredResult> => {
    calls.push(call);
    return { ok: true, data: { issues }, findings: [], usage: USAGE, latencyMs: 5, attempts: 1, cached: false, ...extra };
  };
  return { calls, deps: { callStructured } };
}

/** Fake callStructured answering call n with `answers[n]` (the last one repeats); writes raw.json like the wrapper does. */
function fakeLlmSequence(...answers: unknown[]) {
  const calls: StructuredCall[] = [];
  const callStructured = async (call: StructuredCall): Promise<StructuredResult> => {
    const issues = answers[Math.min(calls.length, answers.length - 1)];
    calls.push(call);
    mkdirSync(call.artefactDir, { recursive: true });
    writeFileSync(join(call.artefactDir, 'raw.json'), JSON.stringify({ issues }));
    writeFileSync(join(call.artefactDir, 'request.json'), JSON.stringify({ sample: call.sample ?? 0 }));
    return { ok: true, data: { issues }, findings: [], usage: USAGE, latencyMs: 5, attempts: 1, cached: false };
  };
  return { calls, deps: { callStructured } };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

let artefactDir: string;
beforeEach(() => {
  artefactDir = mkdtempSync(join(tmpdir(), 'clarify-'));
});

async function run(issues: unknown) {
  const llm = fakeLlm(issues);
  const result = await clarify(clinic, { artefactDir }, llm.deps);
  return { ...result, calls: llm.calls };
}

const rule = (findings: Finding[], ruleId: string) => findings.filter((f) => f.ruleId === ruleId);
/** Words of the shipped cases: a prompt that holds one would be tuned to the case it is measured on. */
const CASE_TERMS = /campaign|mandator|biker|bicycle|odometer|clinic|patient|slot|phòng khám|bệnh nhân|club|volunteer|metadata|researcher/iu;

describe('1-clarify prompt', () => {
  it('1. contains every id, text and acceptance criterion, and the operating conditions', () => {
    for (const input of [clinic, mamaCrm]) {
      const messages = buildMessages(input, []);
      expect(messages.map((m) => m.role)).toEqual(['system', 'user']);
      const user = messages[1]!.content;
      for (const text of [input.title, input.context, ...input.actors, ...input.design_preferences.metric_priorities]) {
        expect(user).toContain(text);
      }
      for (const r of requirementsOf(input)) {
        expect(user).toContain(r.id);
        expect(user).toContain(r.text);
        for (const criterion of r.acceptance_criteria) expect(user).toContain(criterion);
      }
      for (const [key, value] of Object.entries(input.operating_conditions)) {
        expect(user).toContain(key);
        if (value !== null) expect(user).toContain(value);
      }
    }
  });

  it('1b. the system message names the kinds, affects and neededBy values', () => {
    const system = buildMessages(clinic, [])[0]!.content;
    for (const word of ['business_gap', 'conflict', 'design_alternative', 'affects', 'component_modelling', 'later', 'null', '`options`', '`recommended`', 'exactly three']) {
      expect(system).toContain(word);
    }
  });

  it('1c. the recommended option falls back to option 1, which the prompt defines as the least answer', () => {
    // Before: "the one the input supports best, else the least" let identical calls on clinic pick different slot answers.
    const system = buildMessages(clinic, [])[0]!.content;
    expect(system).toContain('Option 1 is always the least answer');
    expect(system).toContain('(c) otherwise "1"');
  });

  /** The rule line on one field, or the line that starts with `start`. */
  const line = (start: string) => buildMessages(clinic, [])[0]!.content.split('\n').find((l) => l.startsWith(`- ${start}`)) ?? '';

  it('1d. the least answer agrees with the whole input: what the input states or offers wins over a narrower answer', () => {
    // biking2: the context offers to share a rider's location, yet 3/3 runs of 29/11/2026 and 2 of the 4 Sonnet runs of 27/12/2026 went on with "only the biker may see it".
    expect(line('`options`')).toContain('the least answer that agrees with the whole input');
    expect(line('`options`')).toContain('It denies nothing the input states or offers, including what the input calls optional');
    expect(line('`recommended`')).toContain('(b) the option that the context, a requirement');
  });

  it('1e. the least answer adds no link and no prohibition the input does not name', () => {
    // mama-crm runs of 27/12/2026: 10 of 10 assumed "only the campaigns explicitly assigned to that administrator" and 6 of 10
    // "no configuration changes once execution has started"; no requirement names an assignment or such a ban.
    const options = line('`options`');
    for (const phrase of ['no link or assignment between things it names', 'It forbids nothing the input does not forbid', 'not offered, rather than prohibited', 'each limited to what is theirs only when the input says whose a record is']) expect(options).toContain(phrase);
    // Kept from ADR 0003: who may act stays narrow, and a "later" question gets no invented number.
    for (const phrase of ['the fewest actors', 'sets no number, bound or estimate']) expect(options).toContain(phrase);
    // final-sonnet56-mama-crm-r1, with the lines above: "only the campaigns for which that administrator has been authorized", read
    // from "Authorized administrators shall be able to initialize, configure and operate each campaign instance".
    for (const phrase of ['Otherwise each of them may act on every record the action is about', 'names who holds a permission and divides no records among them']) expect(options).toContain(phrase);
  });

  it('1f. a conflict goes on with an option that satisfies both statements, before any other', () => {
    // biking2 asks for 90 and for 95 percent coverage: 6 of the 10 runs of 27/12/2026 went on with 90, although 95 satisfies both.
    const recommended = line('`recommended`');
    expect(recommended).toContain('(a) for a conflict, the first option that satisfies both statements');
    expect(recommended.indexOf('(a)')).toBeLessThan(recommended.indexOf('(b)'));
  });

  it('1g. asks where a business object comes from', () => {
    // biking2 FR-006 shows activities no requirement records: no run asked it here, 8 of 10 asked it in step 7, too late to be answered.
    const checks = line('For every requirement, check four things');
    for (const phrase of ['who may perform the action', 'under which conditions', 'which limits apply', 'which requirement, actor or party records or supplies it']) expect(checks).toContain(phrase);
  });

  it('1h. the system prompt names no term of an evaluation case', () => {
    expect(buildMessages(clinic, [])[0]!.content).not.toMatch(CASE_TERMS);
  });

  it('2. with answered clarifications, contains each question and answer', () => {
    const without = buildMessages(clinic, [])[1]!.content;
    const withAnswers = buildMessages(clinic, answers.answers)[1]!.content;
    for (const a of answers.answers) {
      expect(without).not.toContain(a.answer);
      expect(withAnswers).toContain(a.question);
      expect(withAnswers).toContain(a.answer);
    }
  });

  it('2b. clarify passes answered through to the prompt', async () => {
    const llm = fakeLlm([]);
    await clarify(clinic, { artefactDir, answered: answers.answers }, llm.deps);
    expect(llm.calls[0]!.messages[1]!.content).toContain(answers.answers[0].answer);
  });

  it('2c. the user message ends by anchoring the output language on the first requirement text', () => {
    // Live runs of 15-16/11/2026: every mama-crm run (6 of 6) asked its questions in German although the input is English.
    for (const input of [clinic, mamaCrm]) {
      for (const answered of [[], answers.answers]) {
        const user = buildMessages(input, answered)[1]!.content;
        const headings = user.split('\n').filter((l) => l.startsWith('## '));
        expect(headings.at(-1)).toBe('## Output language');
        expect(user.slice(user.lastIndexOf('## Output language'))).toContain(`"${input.functional_requirements[0]!.text}"`);
      }
    }
  });
});

describe('1-clarify contract', () => {
  it('3. requirementIds only accepts ids of the input; fits the provider subset', () => {
    for (const input of [clinic, mamaCrm]) {
      const ids = idsOf(input);
      const schema = buildLlmSchema(ids);
      const provider: any = toProviderSchema(schema);
      expect(provider.properties.issues.items.properties.requirementIds.items.enum).toEqual(ids);
      expect(schema.safeParse({ issues: [issue({ requirementIds: [ids[0]] })] }).success).toBe(true);
      expect(schema.safeParse({ issues: [issue({ requirementIds: ['NOPE'] })] }).success).toBe(false);
      expect(schema.safeParse({ issues: [issue({ requirementIds: [ids[0]], question: null })] }).success).toBe(true);
      expect(schema.safeParse({ issues: [] }).success).toBe(true);
      // `unknown` is never offered to the LLM.
      expect(schema.safeParse({ issues: [issue({ requirementIds: [ids[0]], kind: 'unknown' })] }).success).toBe(false);
      expect(schema.safeParse({ issues: [issue({ requirementIds: [ids[0]], neededBy: 'unknown' })] }).success).toBe(false);
    }
  });

  it('3b. every field of an issue is required', () => {
    const provider: any = toProviderSchema(buildLlmSchema(idsOf(clinic)));
    expect([...provider.properties.issues.items.required].sort()).toEqual(['affects', 'kind', 'neededBy', 'options', 'question', 'recommended', 'requirementIds', 'summary']);
  });

  it('3c. a question carries a list of options and the position of the recommended one, or "none"', () => {
    const schema = buildLlmSchema(idsOf(clinic));
    const provider: any = toProviderSchema(schema);
    expect(provider.properties.issues.items.properties.recommended.enum).toEqual(['1', '2', '3', 'none']);
    expect(provider.properties.issues.items.properties.options.items.type).toBe('string');
    expect(schema.safeParse({ issues: [issue({ recommended: '3' })] }).success).toBe(true);
    expect(schema.safeParse({ issues: [issue({ kind: 'design_alternative', ...UNASKED })] }).success).toBe(true);
    expect(schema.safeParse({ issues: [issue({ recommended: '4' })] }).success).toBe(false);
    expect(schema.safeParse({ issues: [issue({ recommended: 1 })] }).success).toBe(false);
  });
});

describe('1-clarify normalize', () => {
  it('4. trims strings, removes repeated ids, turns an empty question into null', () => {
    expect(
      normalizeIssue(issue({ kind: ' business_gap ', requirementIds: [' R2', 'R2', 'R1 ', 'R1'], summary: '  s  ', affects: '\ta\n', question: '   ', neededBy: 'later ' })),
    ).toEqual({ kind: 'business_gap', requirementIds: ['R2', 'R1'], summary: 's', affects: 'a', question: null, options: [...OPTIONS], recommended: 0, neededBy: 'later' });
    expect(normalizeIssue(issue({ question: '  Ai?  ' }))).toMatchObject({ question: 'Ai?' });
  });

  it('4b. leaves values it does not understand alone and does not mutate its argument', () => {
    expect(normalizeIssue('x')).toBe('x');
    expect(normalizeIssue(null)).toBe(null);
    const raw = deepFreeze(issue({ requirementIds: 'R2', question: 7 }));
    expect(normalizeIssue(raw)).toMatchObject({ requirementIds: 'R2', question: 7 });
  });

  it('4c. options are trimmed, empty and repeated ones dropped; a single string is one option, a missing list is empty', () => {
    expect(normalizeIssue(issue({ options: ['  Một. ', '', 'Hai.', 'một.', '   '] }))).toMatchObject({ options: ['Một.', 'Hai.'] });
    expect(normalizeIssue(issue({ options: 'Chỉ một câu.' }))).toMatchObject({ options: ['Chỉ một câu.'] });
    const { options: _options, recommended: _recommended, ...bare } = issue();
    expect(normalizeIssue(bare)).toMatchObject({ options: [], recommended: null });
    // Not a list of strings: left for the contract to reject.
    expect(normalizeIssue(issue({ options: ['a', 2] }))).toMatchObject({ options: ['a', 2] });
  });

  it('4d. recommended becomes a 0-based index and follows its option when the list shrinks', () => {
    const index = (recommended: unknown, options: unknown = [...OPTIONS]) => (normalizeIssue(issue({ recommended, options })) as { recommended: unknown }).recommended;
    expect(['1', '2', '3', 2, ' 3 ', 'B', 'c', 'Option 2'].map((r) => index(r))).toEqual([0, 1, 2, 1, 2, 1, 2, 1]);
    expect(['none', null, undefined, 'maybe', 0, 1.5, '0'].map((r) => index(r))).toEqual([null, null, null, null, null, null, null]);
    // The second option repeats the first: the third moves up to index 1.
    expect(index('3', ['Một.', 'một.', 'Ba.'])).toBe(1);
    // The recommended option is the repeated one: it is the option it repeats.
    expect(index('2', ['Một.', 'một.', 'Ba.'])).toBe(0);
    // Past the end of the list: nothing is recommended.
    expect(index('3', ['Một.', 'Hai.'])).toBe(null);
  });
});

describe('1-clarify rules', () => {
  it('5a. STEP1-SCHEMA: a record that breaks the contract is dropped with a warning', async () => {
    const result = await run([issue({ kind: 7 }), issue({ summary: '' }), 'text', { kind: 'conflict' }]);
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
    const findings = rule(result.findings, 'STEP1-SCHEMA');
    expect(findings.map((f) => [f.severity, f.path])).toEqual([
      ['warning', '/issues/0'],
      ['warning', '/issues/1'],
      ['warning', '/issues/2'],
      ['warning', '/issues/3'],
    ]);
    expect(findings[0]!.message).toContain('kind');
  });

  it('5a2. STEP1-SCHEMA: issues that is not an array is blocking → ok false, no record', async () => {
    const result = await run('nothing');
    expect(result).toMatchObject({ ok: false, issues: [] });
    expect(result.findings).toEqual([expect.objectContaining({ ruleId: 'STEP1-SCHEMA', severity: 'blocking', path: '/issues' })]);
  });

  it('5b. STEP1-UNKNOWN-REQ: the unknown id is removed, the record stays', async () => {
    const result = await run([issue({ requirementIds: ['R2', 'R99'] })]);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]!.requirementIds).toEqual(['R2']);
    expect(result.findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP1-UNKNOWN-REQ', severity: 'warning', path: '/issues/0/requirementIds/1', recordId: 'I1' }),
    ]);
    expect(result.findings[0]!.message).toContain('R99');
  });

  it('5c. STEP1-NO-QUESTION: business_gap or conflict without a question is kept with a warning', async () => {
    const result = await run([issue({ question: null }), issue({ kind: 'conflict', question: '  ' }), issue()]);
    expect(result.issues.map((i) => i.question)).toEqual(['Ai được phép hủy lịch hẹn?', null, null]);
    expect(rule(result.findings, 'STEP1-NO-QUESTION').map((f) => [f.severity, f.recordId])).toEqual([
      ['warning', 'I2'],
      ['warning', 'I3'],
    ]);
  });

  it('5d. STEP1-QUESTION-ON-DESIGN: the question of a design_alternative is set to null', async () => {
    const result = await run([issue({ kind: 'design_alternative', ...UNASKED, question: 'Dùng lock hay queue?' })]);
    expect(result.issues[0]).toMatchObject({ kind: 'design_alternative', question: null });
    expect(result.findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP1-QUESTION-ON-DESIGN', severity: 'info', path: '/issues/0/question', recordId: 'I1' }),
    ]);
  });

  it('5e. STEP1-NO-SOURCE: an issue without requirement ids is kept with an info finding', async () => {
    const result = await run([issue({ requirementIds: [] }), issue({ requirementIds: ['R77'], question: 'Khác?' })]);
    expect(result.issues.map((i) => i.requirementIds)).toEqual([[], []]);
    expect(rule(result.findings, 'STEP1-NO-SOURCE').map((f) => [f.severity, f.recordId])).toEqual([
      ['info', 'I1'],
      ['info', 'I2'],
    ]);
  });

  it('5f. STEP1-DUPLICATE-ISSUE: same kind, id set and question → the later one is dropped', async () => {
    const result = await run([
      issue({ requirementIds: ['R1', 'R2'] }),
      issue({ requirementIds: ['R2', 'R1', 'R2'], question: ' Ai được phép hủy lịch hẹn? ', summary: 'Nói cách khác.' }),
      issue({ requirementIds: ['R1', 'R2'], kind: 'conflict' }),
      issue({ requirementIds: ['R1'] }),
    ]);
    expect(result.issues.map((i) => i.id)).toEqual(['I1', 'I2', 'I3']);
    expect(result.issues.map((i) => i.kind)).toEqual(['business_gap', 'conflict', 'business_gap']);
    const findings = rule(result.findings, 'STEP1-DUPLICATE-ISSUE');
    expect(findings).toEqual([expect.objectContaining({ severity: 'info', path: '/issues/1' })]);
    expect(findings[0]!.recordId).toBeUndefined();
  });

  it('5h. STEP1-UNKNOWN-VALUE: a kind or neededBy outside the list becomes unknown, the record stays', async () => {
    const result = await run([issue({ kind: 'question', neededBy: 'soon' }), issue({ kind: 'Business-Gap', neededBy: ' LATER ', question: 'Khác?' })]);
    expect(result.ok).toBe(true);
    expect(result.issues.map((i) => [i.kind, i.neededBy])).toEqual([
      ['unknown', 'unknown'],
      ['business_gap', 'later'],
    ]);
    expect(result.findings.map((f) => [f.ruleId, f.severity, f.path, f.recordId])).toEqual([
      ['STEP1-UNKNOWN-VALUE', 'warning', '/issues/0/kind', 'I1'],
      ['STEP1-UNKNOWN-VALUE', 'warning', '/issues/0/neededBy', 'I1'],
    ]);
    for (const record of result.issues) expect(ClarificationRecord.safeParse(record).success).toBe(true);
  });

  it('5i. STEP1-EMPTY-RESULT: no issue left for an input with requirements is a warning', async () => {
    for (const issues of [[], [issue({ summary: '' })]]) {
      const result = await run(issues);
      expect(result).toMatchObject({ ok: true, issues: [] });
      expect(rule(result.findings, 'STEP1-EMPTY-RESULT')).toEqual([expect.objectContaining({ severity: 'warning', path: '/issues' })]);
    }
    expect(rule((await run([issue()])).findings, 'STEP1-EMPTY-RESULT')).toEqual([]);
  });

  it('5j. STEP1-OPTIONS: fewer than two options makes the question an open one; more than three are cut to three', async () => {
    const result = await run([
      issue({ options: ['Chỉ một.'], recommended: '1' }),
      issue({ question: 'Hai?', options: ['A.', 'B.'], recommended: '2' }),
      issue({ question: 'Bốn?', options: ['A.', 'B.', 'C.', 'D.'], recommended: '2' }),
    ]);
    expect(result.issues.map((i) => [i.options, i.recommended])).toEqual([[[], null], [['A.', 'B.'], 1], [['A.', 'B.', 'C.'], 1]]);
    expect(result.findings.map((f) => [f.ruleId, f.severity, f.path, f.recordId])).toEqual([
      ['STEP1-OPTIONS', 'warning', '/issues/0/options', 'I1'],
      ['STEP1-OPTIONS', 'warning', '/issues/1/options', 'I2'],
      ['STEP1-OPTIONS', 'warning', '/issues/2/options', 'I3'],
    ]);
  });

  it('5k. STEP1-NO-RECOMMENDATION: a question whose recommendation names no option keeps its options and assumes nothing', async () => {
    const result = await run([
      issue({ recommended: 'none' }),
      issue({ question: 'Bốn?', options: ['A.', 'B.', 'C.', 'D.'], recommended: '4' }),
    ]);
    expect(result.issues.map((i) => [i.options.length, i.recommended])).toEqual([[3, null], [3, null]]);
    expect(result.findings.map((f) => [f.ruleId, f.path])).toEqual([
      ['STEP1-NO-RECOMMENDATION', '/issues/0/recommended'],
      ['STEP1-OPTIONS', '/issues/1/options'],
      ['STEP1-NO-RECOMMENDATION', '/issues/1/recommended'],
    ]);
    expect(result.findings.every((f) => f.severity === 'warning')).toBe(true);
  });

  it('5l. STEP1-OPTIONS-WITHOUT-QUESTION: an issue that asks nothing carries no options', async () => {
    const result = await run([
      issue({ kind: 'design_alternative', question: null }),
      issue({ question: null, requirementIds: ['R1'] }),
    ]);
    expect(result.issues.map((i) => [i.options, i.recommended])).toEqual([[[], null], [[], null]]);
    expect(result.findings.map((f) => [f.ruleId, f.severity, f.recordId])).toEqual([
      ['STEP1-OPTIONS-WITHOUT-QUESTION', 'info', 'I1'],
      ['STEP1-NO-QUESTION', 'warning', 'I2'],
      ['STEP1-OPTIONS-WITHOUT-QUESTION', 'info', 'I2'],
    ]);
  });

  it('5g. no per-record rule of this step is blocking', async () => {
    const result = await run([issue({ kind: 'x' }), issue({ requirementIds: ['R99'], question: null }), issue({ kind: 'design_alternative' }), issue(), issue()]);
    expect(result.ok).toBe(true);
    expect(result.findings.length).toBeGreaterThanOrEqual(5);
    expect(result.findings.filter((f) => f.severity === 'blocking')).toEqual([]);
    for (const f of result.findings) expect(f.ruleId).toMatch(/^STEP1-/);
  });
});

describe('1-clarify step', () => {
  it('6. a broken record is dropped, the others stay', async () => {
    const result = await run([issue(), { kind: 'business_gap' }, issue({ requirementIds: ['R4'], question: 'Khác?' })]);
    expect(result.ok).toBe(true);
    expect(result.issues.map((i) => i.requirementIds)).toEqual([['R2'], ['R4']]);
    expect(result.findings.map((f) => f.ruleId)).toEqual(['STEP1-SCHEMA']);
  });

  it('7. assigns I1, I2, ... in order; raisedBy, status and answer are set by code', async () => {
    const design = { kind: 'design_alternative', ...UNASKED, requirementIds: ['R5'], neededBy: 'later' };
    const result = await run([issue({ recommended: '2' }), issue({ summary: '' }), issue(design)]);
    expect(result.findings.map((f) => f.ruleId)).toEqual(['STEP1-SCHEMA']);
    expect(result.issues).toEqual([
      { id: 'I1', ...issue(), recommended: 1, raisedBy: '1-clarify', status: 'open', answer: null },
      { id: 'I2', ...issue(design), recommended: null, raisedBy: '1-clarify', status: 'open', answer: null },
    ]);
    for (const record of result.issues) expect(ClarificationRecord.safeParse(record).success).toBe(true);
    expect(result.usage).toEqual(USAGE);
    expect(result.latencyMs).toBe(5);
  });

  it('7b. calls the wrapper once with the step name, schema, sample and reasoning effort', async () => {
    const llm = fakeLlm([issue()]);
    await clarify(clinic, { artefactDir, sample: 2, reasoningEffort: 'high' }, llm.deps);
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]).toMatchObject({ step: '1-clarify', artefactDir, sample: 2, reasoningEffort: 'high' });
    expect(toProviderSchema(llm.calls[0]!.schema)).toEqual(toProviderSchema(buildLlmSchema(idsOf(clinic))));
  });

  it('7c. useCache is passed to the wrapper only when given', async () => {
    const byDefault = fakeLlm([issue()]);
    await clarify(clinic, { artefactDir }, byDefault.deps);
    expect('useCache' in byDefault.calls[0]!).toBe(false);
    const fresh = fakeLlm([]);
    await clarify(clinic, { artefactDir, useCache: false }, fresh.deps);
    expect(fresh.calls.map((c) => c.useCache)).toEqual([false, false]);
  });

  it('8. a blocking finding of the wrapper → ok false, no issues, finding kept as is', async () => {
    const blocking: Finding = { ruleId: 'LLM-TIMEOUT', severity: 'blocking', path: '', message: 'No complete response within 2000 ms (attempt 3).' };
    const llm = fakeLlm([issue()], { ok: false, data: undefined, findings: [blocking] });
    const result = await clarify(clinic, { artefactDir }, llm.deps);
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([]);
    expect(result.findings).toEqual([blocking]);
    expect(JSON.parse(readFileSync(join(artefactDir, 'findings.json'), 'utf8'))).toEqual([blocking]);
  });

  it('8b. a non-blocking finding of the wrapper is kept next to the step findings', async () => {
    const fenced: Finding = { ruleId: 'LLM-FENCED-JSON', severity: 'info', path: '', message: 'Content was fenced.' };
    const llm = fakeLlm([issue({ requirementIds: [] })], { findings: [fenced] });
    const result = await clarify(clinic, { artefactDir }, llm.deps);
    expect(result.ok).toBe(true);
    expect(result.findings.map((f) => f.ruleId)).toEqual(['LLM-FENCED-JSON', 'STEP1-NO-SOURCE']);
  });

  it('9. an empty issue list is a valid result, flagged with a warning', async () => {
    const result = await run([]);
    expect(result).toMatchObject({ ok: true, issues: [] });
    expect(result.findings.map((f) => f.ruleId)).toEqual(['STEP1-RETRIED', 'STEP1-EMPTY-RESULT']);
  });

  it('10. writes input.json, normalized.json, output.json and findings.json', async () => {
    const llm = fakeLlm([issue({ summary: '  có khoảng trắng ', requirementIds: ['R2', 'R2', 'R99'] })]);
    const result = await clarify(clinic, { artefactDir, answered: answers.answers }, llm.deps);
    const read = (name: string) => JSON.parse(readFileSync(join(artefactDir, name), 'utf8'));
    for (const name of ['input.json', 'normalized.json', 'output.json', 'findings.json']) expect(existsSync(join(artefactDir, name)), name).toBe(true);
    expect(read('input.json')).toEqual({ input: clinic, answered: answers.answers });
    expect(read('normalized.json')).toEqual({ issues: [issue({ summary: 'có khoảng trắng', requirementIds: ['R2', 'R99'], recommended: 0 })] });
    expect(read('output.json')).toEqual({ issues: result.issues, attempts: 1 });
    expect(read('findings.json')).toEqual(result.findings);
    expect(result.issues[0]!.requirementIds).toEqual(['R2']);
  });

  it('10b. creates the artefact directory when it does not exist', async () => {
    const nested = join(artefactDir, 'a', 'b');
    await clarify(clinic, { artefactDir: nested }, fakeLlm([]).deps);
    expect(existsSync(join(nested, 'output.json'))).toBe(true);
  });

  it('11. does not mutate the input or the answered list', async () => {
    const input = deepFreeze(structuredClone(clinic));
    const answered = deepFreeze(structuredClone(answers.answers));
    const result = await clarify(input, { artefactDir, answered }, fakeLlm([issue()]).deps);
    expect(result.ok).toBe(true);
    expect(input).toEqual(clinic);
    expect(answered).toEqual(answers.answers);
  });
});

describe('1-clarify order of the questions', () => {
  // The model answers in an order of its own: 11 of the 12 biking2 runs of 5-27/12/2026 opened with a question on code coverage,
  // which is needed only later. Report 4.2.2: questions that block the current analysis take priority.
  const now = (question: string) => issue({ question });
  const later = (question: string) => issue({ question, neededBy: 'later' });
  const design = (summary: string, neededBy = 'component_modelling') => issue({ kind: 'design_alternative', ...UNASKED, summary, neededBy });
  const read = (name: string) => JSON.parse(readFileSync(join(artefactDir, name), 'utf8'));

  it('14a. questions the component model needs come first, then those needed later, then what is not asked; the order within each stays', async () => {
    const result = await run([later('L1?'), now('N1?'), design('D1.'), later('L2?'), now('N2?'), design('D2.', 'later'), now('N3?')]);
    expect(result.issues.map((i) => [i.id, i.question ?? i.summary])).toEqual([
      ['I1', 'N1?'], ['I2', 'N2?'], ['I3', 'N3?'], ['I4', 'L1?'], ['I5', 'L2?'], ['I6', 'D1.'], ['I7', 'D2.'],
    ]);
    expect(read('output.json').issues.map((i: { id: string }) => i.id)).toEqual(result.issues.map((i) => i.id));
  });

  it('14b. a need that is not on the list counts as needed for the component model, as the assumed answers do (pipeline/answers.ts)', async () => {
    const result = await run([now('N1?'), issue({ question: 'U1?', neededBy: 'soon' }), later('L1?'), now('N2?')]);
    expect(result.issues.map((i) => i.question)).toEqual(['N1?', 'U1?', 'N2?', 'L1?']);
  });

  it('14c. a finding keeps the place of its record in the response and names the record by its new id', async () => {
    const result = await run([{ ...later('L1?'), requirementIds: ['R2', 'R99'] }, issue({ summary: '' }), { ...now('N1?'), requirementIds: [] }]);
    expect(result.issues.map((i) => [i.id, i.question])).toEqual([['I1', 'N1?'], ['I2', 'L1?']]);
    expect(result.findings.map((f) => [f.ruleId, f.path, f.recordId])).toEqual([
      ['STEP1-UNKNOWN-REQ', '/issues/0/requirementIds/1', 'I2'],
      ['STEP1-SCHEMA', '/issues/1', undefined],
      ['STEP1-NO-SOURCE', '/issues/2/requirementIds', 'I1'],
    ]);
    // normalized.json is what the paths point into: it stays in the order of the response.
    expect(read('normalized.json').issues.map((i: { question: string }) => i.question)).toEqual(['L1?', 'Ai được phép hủy lịch hẹn?', 'N1?']);
  });
});

describe('1-clarify retry on an empty result', () => {
  const read = (...path: string[]) => JSON.parse(readFileSync(join(artefactDir, ...path), 'utf8'));

  it('13a. a non-empty first response is not retried', async () => {
    const llm = fakeLlmSequence([issue()], [issue({ question: 'Khác?' })]);
    const result = await clarify(clinic, { artefactDir }, llm.deps);
    expect(llm.calls).toHaveLength(1);
    expect(result).toMatchObject({ ok: true, attempts: 1, findings: [], usage: USAGE, latencyMs: 5 });
    expect(existsSync(join(artefactDir, 'empty-attempt-1'))).toBe(false);
  });

  it('13b. an empty first response is retried once with another sample; usage and time are summed', async () => {
    const llm = fakeLlmSequence([], [issue()]);
    const result = await clarify(clinic, { artefactDir, sample: 2 }, llm.deps);
    expect(llm.calls.map((c) => c.sample)).toEqual([2, 1002]);
    expect(llm.calls[1]!.messages).toEqual(llm.calls[0]!.messages);
    expect(result).toMatchObject({ ok: true, attempts: 2, latencyMs: 10 });
    expect(result.issues.map((i) => i.id)).toEqual(['I1']);
    expect(result.findings).toEqual([expect.objectContaining({ ruleId: 'STEP1-RETRIED', severity: 'info', path: '/issues' })]);
    expect(result.usage).toEqual({ promptTokens: 200, completionTokens: 80, totalTokens: 280, reasoningTokens: 50, cachedTokens: null });
    expect(read('output.json')).toEqual({ issues: result.issues, attempts: 2 });
  });

  it('13c. the raw response of both attempts is kept', async () => {
    const llm = fakeLlmSequence([], [issue()]);
    const result = await clarify(clinic, { artefactDir }, llm.deps);
    expect(read('empty-attempt-1', 'raw.json')).toEqual({ issues: [] });
    expect(read('empty-attempt-1', 'request.json')).toEqual({ sample: 0 });
    expect(read('empty-attempt-1', 'findings.json').map((f: Finding) => f.ruleId)).toEqual(['STEP1-EMPTY-RESULT']);
    expect(read('raw.json')).toEqual({ issues: [issue()] });
    expect(read('request.json')).toEqual({ sample: 1000 });
    expect(read('findings.json')).toEqual(result.findings);
    expect(existsSync(join(artefactDir, 'input.json'))).toBe(true);
  });

  it('13d. at most one retry: a second empty response stays an empty result with a warning', async () => {
    const llm = fakeLlmSequence([], [issue({ summary: '' })], [issue()]);
    const result = await clarify(clinic, { artefactDir }, llm.deps);
    expect(llm.calls).toHaveLength(2);
    expect(result).toMatchObject({ ok: true, issues: [], attempts: 2 });
    expect(result.findings.map((f) => [f.ruleId, f.severity])).toEqual([
      ['STEP1-RETRIED', 'info'],
      ['STEP1-SCHEMA', 'warning'],
      ['STEP1-EMPTY-RESULT', 'warning'],
    ]);
  });

  it('13g. firstAttempt says whether the first call was a cache replay and whether it was empty', async () => {
    const retriedRun = await clarify(clinic, { artefactDir }, fakeLlmSequence([], [issue()]).deps);
    expect(retriedRun.firstAttempt).toEqual({ cached: false, empty: true });
    const replayed = await clarify(clinic, { artefactDir }, fakeLlm([issue()], { cached: true }).deps);
    expect(replayed.firstAttempt).toEqual({ cached: true, empty: false });
    const blocked = await clarify(clinic, { artefactDir }, fakeLlm([], { ok: false, data: undefined, findings: [{ ruleId: 'LLM-TIMEOUT', severity: 'blocking', path: '', message: 'Timed out.' }] }).deps);
    expect(blocked.firstAttempt).toEqual({ cached: false, empty: false });
  });

  it('13e. no retry when the wrapper blocks or the response has no issue list', async () => {
    const blocked = fakeLlm([], { ok: false, data: undefined, findings: [{ ruleId: 'LLM-TIMEOUT', severity: 'blocking', path: '', message: 'Timed out.' }] });
    expect(await clarify(clinic, { artefactDir }, blocked.deps)).toMatchObject({ ok: false, attempts: 1 });
    expect(blocked.calls).toHaveLength(1);
    const notAList = fakeLlmSequence('nothing', [issue()]);
    expect(await clarify(clinic, { artefactDir }, notAList.deps)).toMatchObject({ ok: false, attempts: 1 });
    expect(notAList.calls).toHaveLength(1);
  });

  it('13f. a retry that the wrapper blocks ends with ok false and keeps both findings', async () => {
    const calls: StructuredCall[] = [];
    const timeout: Finding = { ruleId: 'LLM-TIMEOUT', severity: 'blocking', path: '', message: 'Timed out.' };
    const callStructured = async (call: StructuredCall): Promise<StructuredResult> => {
      calls.push(call);
      const base = { usage: USAGE, latencyMs: 5, attempts: 1, cached: false };
      return calls.length === 1 ? { ok: true, data: { issues: [] }, findings: [], ...base } : { ok: false, findings: [timeout], ...base };
    };
    const result = await clarify(clinic, { artefactDir }, { callStructured });
    expect(result).toMatchObject({ ok: false, issues: [], attempts: 2 });
    expect(result.findings.map((f) => f.ruleId)).toEqual(['STEP1-RETRIED', 'LLM-TIMEOUT']);
  });
});

describe('1-clarify fixtures', () => {
  it('12. clinic gold and answers are readable; every questionPattern compiles with flags iu', () => {
    expect(answers.answers.length).toBeGreaterThan(0);
    const ids = idsOf(clinic);
    for (const a of answers.answers) {
      expect(AnsweredClarification.safeParse(a).success).toBe(true);
      for (const id of a.requirementIds) expect(ids).toContain(id);
    }
    const entries = [...gold.mustRaise, ...gold.alreadyInInput];
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(ids).toContain(entry.requirementId);
      expect(() => new RegExp(entry.questionPattern, 'iu')).not.toThrow();
    }
    expect(gold.thresholds).toMatchObject({ samples: expect.any(Number), mustRaiseMinHits: expect.any(Number), alreadyInInputMaxHits: expect.any(Number) });
    expect(gold.minIssues).toBe(3);
    expect(mamaCrmGold.minIssues).toBe(5);
    // N1 (gold v2): asking whether the 50 users are concurrent is redundant; asking for the operational peak is not.
    const n1 = new RegExp(gold.alreadyInInput[0].questionPattern, 'iu');
    expect(n1.test('50 người dùng trong R3 là đồng thời hay tổng số?')).toBe(true);
    expect(n1.test('Có phải cùng lúc 50 người dùng không?')).toBe(true);
    expect(n1.test('Tải đỉnh dự kiến trong vận hành thực tế là bao nhiêu người dùng đồng thời?')).toBe(false);
    expect(n1.test('R3 đo với 50 người dùng trên phần cứng nào?')).toBe(false);
    // The answered question is the one G1 expects, so run B can check it is not asked again.
    expect(new RegExp(gold.mustRaise[0].questionPattern, 'iu').test(answers.answers[0].question)).toBe(true);
  });

  it('12b. the G1 pattern agrees with every label in 1-clarify.labels.json (gold v5)', () => {
    // The labels are questions real runs asked about R2, each marked by a person: does it ask who may cancel?
    const g1 = new RegExp(gold.mustRaise[0].questionPattern, 'iu');
    const labelled: { id: string; question: string; asksWhoCanCancel: boolean | null }[] = labels.items.filter((item: any) => item.asksWhoCanCancel !== null);
    expect(labelled.length).toBeGreaterThanOrEqual(50);
    const wrong = labelled.filter((item) => g1.test(item.question) !== item.asksWhoCanCancel).map((item) => `${item.id} should be ${item.asksWhoCanCancel}: ${item.question}`);
    expect(wrong).toEqual([]);
    // A bare "được phép" (allowed) says nothing about who: v3 matched these by mistake.
    expect(g1.test('Lịch ở trạng thái nào thì được phép hủy?')).toBe(false);
    expect(g1.test('Ai được phép xem lịch sử hủy?')).toBe(false);
    // A role followed by a question about time or conditions is not a question about who (gold v5).
    expect(g1.test('Bệnh nhân có thể hủy lịch đến bao lâu trước giờ hẹn?')).toBe(false);
    expect(g1.test('Nhân viên phòng khám có được hủy lịch hẹn không?')).toBe(true);
  });
});
