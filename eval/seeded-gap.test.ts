import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ClarificationRecord } from '../src/contracts/clarification.js';
import { SystemInput } from '../src/contracts/input.js';
import { validateInput } from '../src/steps/0-input/step.js';
import type { ClarifyResult } from '../src/steps/1-clarify/step.js';
import { askForSeeds, scoreDirectory } from './seeded-gap.js';
import { applySeed, type Asked, labelFile, type LabelRun, labelsOf, scoreSeed, type Seed, type SeedFile, toMarkdown, UNCHANGED } from './seeded-gap-score.js';

const CASES = new URL('../cases/', import.meta.url);
const readJson = (path: string): any => JSON.parse(readFileSync(new URL(path, CASES), 'utf8'));
const seeded = readdirSync(CASES).filter((name) => existsSync(new URL(`${name}/gold/seeded-gaps.json`, CASES)));
const requirementsOf = (input: SystemInput) => [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints];

const seed = (over: Partial<Seed> = {}): Seed => ({
  id: 'S1', requirementId: 'L2', lostFact: 'A loan lasts 14 days.', decision: 'The due date rule.', control: 'L2 says it.', edits: [{ in: 'L2.text', words: ' lasts 14 days and', with: '' }], gone: ['14 days'], ...over,
});
const requirement = (id: string, text: string, criteria: string[] = [], title: string | null = null) => ({ id, title, text, priority: null, acceptance_criteria: criteria });
const library = () => SystemInput.parse({
  title: 'Library', context: 'A library lends books.', actors: ['Member'],
  functional_requirements: [requirement('L1', 'A member borrows a copy.', ['One loan per copy.', 'The member is told why a loan is refused.'], 'Borrow'), requirement('L2', 'A loan lasts 14 days and is recorded.')],
  non_functional_requirements: [requirement('L3', 'Search answers within 1 second.')], constraints: [],
  design_preferences: { metric_priorities: ['response_time_p95', 'sustainable_throughput', 'cpu_utilisation', 'scaling_gain'] },
  operating_conditions: { critical_scenarios: null, expected_load: null, peak_load: '100 users.', data_volume: null, growth: null, resource_budget: null },
});

describe('the seeds of every case', () => {
  it('are there for the three cases, as drafts', () => {
    expect(seeded).toEqual(expect.arrayContaining(['biking2', 'clinic', 'mama-crm']));
    for (const name of ['biking2', 'clinic', 'mama-crm']) expect(readJson(`${name}/gold/seeded-gaps.json`).status, name).toBe('draft');
  });

  const all = seeded.flatMap((name) => (readJson(`${name}/gold/seeded-gaps.json`) as SeedFile).seeds.map((s) => [name, s.id, s] as const));
  it.each(all)('%s %s: its words stand in the input, the fact is gone after the edit, and the input is still valid', (name, _id, s) => {
    const raw = readJson(`${name}/input.json`);
    const input = SystemInput.parse(raw);
    expect(requirementsOf(input).map((r) => r.id)).toContain(s.requirementId);
    expect(s.edits.some((e) => e.in.startsWith(s.requirementId))).toBe(true);
    for (const field of [s.lostFact, s.decision, s.control]) expect(field.trim().length).toBeGreaterThan(20);
    const without = applySeed(input, s);
    expect(validateInput(without)).toMatchObject({ ok: true });
    const words = (value: unknown) => JSON.stringify(value).toLowerCase();
    expect(s.gone.length).toBeGreaterThan(0);
    for (const gone of s.gone) {
      expect(words(input)).toContain(gone.toLowerCase());
      expect(words(without)).not.toContain(gone.toLowerCase());
    }
    // Nothing but the edited places differs, and nothing reads as cut.
    expect(requirementsOf(without).filter((r) => !s.edits.some((e) => e.in.startsWith(r.id)))).toEqual(requirementsOf(input).filter((r) => !s.edits.some((e) => e.in.startsWith(r.id))));
    for (const r of requirementsOf(without)) for (const t of [r.text, ...r.acceptance_criteria]) expect(t).toMatch(/^[\p{Lu}\d].*[^\s,;]\.$/u);
    expect(raw).toEqual(readJson(`${name}/input.json`));
  });

  it('have ids of their own within a case', () => {
    for (const name of seeded) {
      const ids = (readJson(`${name}/gold/seeded-gaps.json`) as SeedFile).seeds.map((s) => s.id);
      expect(new Set(ids).size, name).toBe(ids.length);
    }
  });
});

describe('applySeed', () => {
  it('edits a copy, and takes out a criterion, a requirement and a condition that are left empty', () => {
    const input = library();
    const without = applySeed(input, seed({ edits: [
      { in: 'L1#1', words: 'One loan per copy.', with: '' }, { in: 'L1.title', words: 'Borrow', with: '' }, { in: 'L2.text', words: ' lasts 14 days and', with: '' },
      { in: 'L3.text', words: 'Search answers within 1 second.', with: '' }, { in: 'operating_conditions.peak_load', words: '100 users.', with: '' }, { in: 'context', words: 'lends books', with: 'lends copies' },
    ] }));
    expect(without.functional_requirements).toMatchObject([{ id: 'L1', title: null, acceptance_criteria: ['The member is told why a loan is refused.'] }, { id: 'L2', text: 'A loan is recorded.' }]);
    expect(without.non_functional_requirements).toEqual([]);
    expect(without.operating_conditions.peak_load).toBeNull();
    expect(without.context).toBe('A library lends copies.');
    expect(input).toEqual(library());
  });

  it('refuses words that are not in the place it names, or stand there twice', () => {
    const wrong: [Seed['edits'][number], RegExp][] = [
      [{ in: 'L2.text', words: '21 days', with: '' }, /S1.*21 days.*L2\.text/], [{ in: 'L9.text', words: 'x', with: '' }, /L9\.text/], [{ in: 'L1#3', words: 'x', with: '' }, /L1#3/], [{ in: 'L2.text', words: 'a', with: '' }, /L2\.text/],
    ];
    for (const [edit, message] of wrong) expect(() => applySeed(library(), seed({ edits: [edit] }))).toThrow(message);
  });
});

const asked = (arm: string, sample: number, ...questions: string[]): Asked => ({ arm, sample, questions: questions.map((question) => ({ question, options: ['a', 'b', 'c'] })) });

describe('the label file', () => {
  const runs = [
    asked(UNCHANGED, 0, 'Who may borrow?', 'May a loan be extended?'), asked(UNCHANGED, 1, 'who may  borrow?'),
    asked('S1', 0, 'How long does a loan last?', 'Who may borrow?'), asked('S1', 1, 'After how many days is a copy due?'), asked('S2', 0, 'A question of another seed?'),
  ];
  const file = labelFile(seed(), library(), runs);

  it('holds every question asked with or without the fact once, with its options, and no label', () => {
    expect(file.items.map((i) => i.question).sort()).toEqual(['After how many days is a copy due?', 'How long does a loan last?', 'May a loan be extended?', 'Who may borrow?']);
    expect(file.items.map((i) => i.id)).toEqual(['Q1', 'Q2', 'Q3', 'Q4']);
    expect(file.items.every((i) => i.asksLostFact === null && i.options.length === 3)).toBe(true);
    expect(file).toMatchObject({ seed: 'S1', lostFact: 'A loan lasts 14 days.', requirement: { id: 'L2', text: 'A loan lasts 14 days and is recorded.' } });
  });

  it('does not say which questions were asked without the fact, nor puts them together', () => {
    expect(JSON.stringify(file)).not.toMatch(/unchanged|sample|arm/i);
    // By a hash of the question: the order of the runs has no part in it.
    expect(labelFile(seed(), library(), [...runs].reverse()).items.map((i) => i.question)).toEqual(file.items.map((i) => i.question));
  });
});

describe('labels and recall', () => {
  const runs = [
    asked(UNCHANGED, 0, 'Who may borrow?'), asked(UNCHANGED, 1, 'May a loan be extended?'), asked(UNCHANGED, 2),
    asked('S1', 0, 'How long does a loan last?', 'Who may borrow?'), asked('S1', 1, 'After how many days is a copy due?'), asked('S1', 2, 'Who may borrow?'),
  ];
  const file = labelFile(seed(), library(), runs);
  const id = (question: string) => file.items.find((i) => i.question === question)!.id;
  const run = (n: number, yes: string[]): LabelRun => ({ labeller: 'gap-labeler', run: n, items: file.items.map((i) => ({ id: i.id, asksLostFact: yes.includes(i.question), confidence: 'high', reason: '' })) });
  const ASKS = ['How long does a loan last?', 'After how many days is a copy due?'];

  it('takes the word of a person first, then the majority of the labellers, and none when they are split or silent', () => {
    const labels = labelsOf(file, [run(1, ASKS), run(2, ASKS), run(3, ['How long does a loan last?'])]);
    expect(labels.get('how long does a loan last?')).toEqual({ asks: true, unsure: false });
    expect(labels.get('after how many days is a copy due?')).toEqual({ asks: true, unsure: true });
    expect(labels.get('who may borrow?')).toEqual({ asks: false, unsure: false });
    const byHand = { ...file, items: file.items.map((i) => (i.id === id('After how many days is a copy due?') ? { ...i, asksLostFact: false } : i)) };
    expect(labelsOf(byHand, [run(1, ASKS), run(2, [])]).get('after how many days is a copy due?')).toEqual({ asks: false, unsure: false });
    expect(labelsOf(file, [run(1, ASKS), run(2, [])]).get('how long does a loan last?')).toEqual({ asks: null, unsure: true });
    expect([...labelsOf(file, []).values()]).toEqual(Array(4).fill({ asks: null, unsure: false }));
  });

  it('leaves a person the questions a labeller was unsure of', () => {
    const low: LabelRun = { ...run(1, ASKS), items: run(1, ASKS).items.map((i) => (i.id === id('Who may borrow?') ? { ...i, confidence: 'low' } : i)) };
    const scored = scoreSeed(seed(), runs, labelsOf(file, [low]));
    expect(scored).toMatchObject({ hits: ASKS, unsure: ['Who may borrow?'] });
    const md = toMarkdown('library', { samples: 3, model: 'stub', draft: false }, [scored]);
    expect(md.split('For a person to check')[1]).toContain('- S1: Who may borrow?');
    expect(toMarkdown('library', { samples: 3, model: 'stub', draft: false }, [scoreSeed(seed(), runs, labelsOf(file, [run(1, ASKS)]))])).not.toContain('For a person');
  });

  it('counts the calls that asked for the fact, and calls the seed asked when most of them did', () => {
    expect(scoreSeed(seed(), runs, labelsOf(file, [run(1, ASKS)]))).toMatchObject({ asked: 2, samples: 3, control: 0, controlSamples: 3, open: 0, result: 'asked' });
    expect(scoreSeed(seed(), runs, labelsOf(file, [run(1, ASKS.slice(0, 1))]))).toMatchObject({ asked: 1, result: 'sometimes' });
    expect(scoreSeed(seed(), runs, labelsOf(file, [run(1, [])]))).toMatchObject({ asked: 0, result: 'missed' });
  });

  it('takes a question that the unchanged input gets too for no evidence, however often the seeded one gets it', () => {
    const both = scoreSeed(seed(), runs, labelsOf(file, [run(1, [...ASKS, 'May a loan be extended?'])]));
    expect(both).toMatchObject({ asked: 2, control: 1, result: 'no evidence' });
    const clean = scoreSeed(seed({ id: 'S2' }), [...runs.slice(0, 3), asked('S2', 0, 'Where?'), asked('S2', 1, 'Where?'), asked('S2', 2)], new Map([['where?', true], ['who may borrow?', false], ['may a loan be extended?', false]].map(([q, asks]) => [q as string, { asks: asks as boolean, unsure: false }])));
    const md = toMarkdown('library', { samples: 3, model: 'stub', draft: true }, [both, clean]);
    expect(md).toContain('| S1 | L2 | A loan lasts 14 days. | 2/3 | 1/3 | no evidence: also asked with the fact stated |');
    expect(md).toContain('| S2 | L2 | A loan lasts 14 days. | 2/3 | 0/3 | asked |');
    // S1 is in neither number.
    expect(md).toContain('Recall (draft gold): the lost fact was asked for in 2 of 3 calls (67 %), and in most calls for 1 of 1 seeds.');
    expect(md).toContain('Left out: S1');
  });

  it('gives no result for a seed with questions that have no label, and leaves it out of the recall', () => {
    const open = scoreSeed(seed(), runs, labelsOf(file, []));
    expect(open).toMatchObject({ open: 4, result: 'open' });
    const done = scoreSeed(seed({ id: 'S2' }), [...runs.slice(0, 3), asked('S2', 0, 'Who may borrow?')], new Map([['who may borrow?', { asks: false, unsure: false }]]));
    const md = toMarkdown('library', { samples: 3, model: 'stub', draft: false }, [open, done]);
    expect(md).toContain('| S1 | L2 | A loan lasts 14 days. | – | – | questions without a label: 4 |');
    expect(md).toContain('Recall: the lost fact was asked for in 0 of 1 calls (0 %), and in most calls for 0 of 1 seeds.');
    expect(md).toContain('Not final: some questions of S1 have no label.');
    expect(toMarkdown('library', { samples: 3, model: 'stub', draft: false }, [open])).toContain('Recall: none yet.');
  });
});

let dirs: string[] = [];
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'dacn-gap-')); dirs.push(d); return `${d}/`; };
const USAGE = { promptTokens: 1, completionTokens: 1, totalTokens: 2, reasoningTokens: null, cachedTokens: null };
const issue = (question: string | null): ClarificationRecord => ({ id: 'I1', kind: 'business_gap', requirementIds: ['L2'], summary: 's', affects: 'a', question, options: question ? ['a', 'b', 'c'] : [], recommended: null, neededBy: 'component_modelling', raisedBy: '1-clarify', status: 'open', answer: null });

describe('the script', () => {
  /** Step 1 without the provider: it asks for the loan period only when the input does not state it. */
  const step1 = () => {
    const got: { text: string; sample: number | undefined }[] = [];
    const clarify = async (input: SystemInput, options: { sample?: number }): Promise<ClarifyResult> => {
      const { text } = input.functional_requirements[1]!;
      got.push({ text, sample: options.sample });
      const issues = [issue('Who may borrow?'), issue(null), ...(text.includes('14 days') ? [] : [issue('How long does a loan last?')])];
      return { ok: true, issues, findings: [], usage: USAGE, latencyMs: 1, attempts: 1, firstAttempt: { cached: false, empty: false } };
    };
    return { got, clarify };
  };

  it('asks step 1 about the unchanged input and about each copy without a fact, as often as told, and scores the labels', async () => {
    const dir = tmp();
    const { got, clarify } = step1();
    await askForSeeds(library(), { status: 'draft', note: '', seeds: [seed()] }, { caseName: 'library', samples: 2, useCache: true, dir }, { clarify, config: { model: 'stub', reasoningEffort: null } });
    expect(got).toEqual([
      { text: 'A loan lasts 14 days and is recorded.', sample: 0 }, { text: 'A loan lasts 14 days and is recorded.', sample: 1 }, { text: 'A loan is recorded.', sample: 0 }, { text: 'A loan is recorded.', sample: 1 },
    ]);
    const labels = JSON.parse(readFileSync(`${dir}labels/S1.json`, 'utf8'));
    expect(labels.items.map((i: { question: string }) => i.question).sort()).toEqual(['How long does a loan last?', 'Who may borrow?']);
    expect(scoreDirectory(dir)).toContain('questions without a label: 2');

    const answer = { labeller: 'gap-labeler', run: 1, items: labels.items.map((i: { id: string; question: string }) => ({ id: i.id, asksLostFact: /how long/i.test(i.question), confidence: 'high', reason: '' })) };
    writeFileSync(`${dir}labels/S1.claude.run1.json`, JSON.stringify(answer));
    const md = scoreDirectory(dir);
    expect(md).toContain('| S1 | L2 | A loan lasts 14 days. | 2/2 | 0/2 | asked |');
    expect(md).toContain('2 of 2 calls (100 %)');
    expect(existsSync(`${dir}recall.json`)).toBe(true);
    expect(readFileSync(`${dir}report.md`, 'utf8')).toContain('How long does a loan last?');
  });

  it('stops at a call that fails, saying that the answers so far are kept', async () => {
    const clarify = async (): Promise<ClarifyResult> => ({ ok: false, issues: [], findings: [{ ruleId: 'LLM-HTTP-ERROR', severity: 'blocking', path: '', message: 'HTTP 401.' }], usage: USAGE, latencyMs: 1, attempts: 1, firstAttempt: { cached: false, empty: false } });
    await expect(askForSeeds(library(), { note: '', seeds: [seed()] }, { caseName: 'library', samples: 1, useCache: true, dir: tmp() }, { clarify, config: { model: 'stub', reasoningEffort: null } })).rejects.toThrow(/HTTP 401.*cache/);
  });
});
