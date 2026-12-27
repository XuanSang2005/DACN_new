import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CharacteristicsOutput } from '../contracts/characteristics.js';
import { ComponentsOutput } from '../contracts/components.js';
import { SystemInput } from '../contracts/input.js';
import { InteractionsOutput } from '../contracts/interactions.js';
import { MappingOutput } from '../contracts/mapping.js';
import type { IssueRecord, RestructuredModel } from '../contracts/restructure.js';
import { WorkflowAnalysis } from '../contracts/workflows.js';
import type { CharacteristicsResult } from '../steps/6-characteristics/step.js';
import type { InteractionsResult } from '../steps/5-interactions/step.js';
import type { RestructureResult } from '../steps/7-restructure/step.js';
import { MAX_PASSES, refine, type RefineSteps } from './refine.js';

const readJson = (path: string): any => JSON.parse(readFileSync(new URL(`../../cases/${path}`, import.meta.url), 'utf8'));
const input = SystemInput.parse(readJson('clinic/input.json'));
const analysis = WorkflowAnalysis.parse(readJson('clinic/gold/2-workflows.json').analysis);
const components = ComponentsOutput.parse(readJson('clinic/gold/3-components.json').output).components;
const mapping = MappingOutput.parse(readJson('clinic/gold/4-mapping.json').output);
const interactions = InteractionsOutput.parse(readJson('clinic/gold/5-interactions.json').output);
const characteristics = CharacteristicsOutput.parse(readJson('clinic/gold/6-characteristics.json').output);

const USAGE = { promptTokens: 1, completionTokens: 1, totalTokens: 2, reasoningTokens: null, cachedTokens: null };
const base = { findings: [], usage: USAGE, latencyMs: 1, calls: 1 };
const ISSUE: IssueRecord = { id: 'CN1', source: 'concern', text: 'concern' };

interface Script {
  /** Issues collectIssues reports after steps 5-6 on each revision; missing revisions report none. */
  issues?: Record<number, IssueRecord[]>;
  /** Whether step 7 changes the model on each revision; default true. */
  changes?: Record<number, boolean>;
  /** Revisions on which step 5 has a blocking finding. */
  block5?: number[];
  /** Revisions on which step 7 asks the Solution Architect about CN1 (and changes the model only if `changes` says so). */
  askBa?: number[];
}

/** Fake steps 5-7 recording what each call received. */
function fakeSteps(script: Script = {}) {
  const seen: { step: string; artefactDir: string; relationships?: unknown; components: string[]; mapping: MappingOutput; settled?: unknown; earlier?: unknown }[] = [];
  const steps: RefineSteps = {
    analyseInteractions: async (_i, _a, comps, map, options) => {
      seen.push({ step: '5', artefactDir: options.artefactDir, relationships: options.relationships, components: comps.components.map((c) => c.id), mapping: map, settled: options.settled });
      const revision = Number(/rev-(\d+)$/.exec(options.artefactDir)![1]);
      const ok = !(script.block5 ?? []).includes(revision);
      return { ...base, ok, output: { ...interactions, relationships: options.relationships ? [...options.relationships] : interactions.relationships } } as InteractionsResult;
    },
    analyseCharacteristics: async (_i, _a, comps, _int, options) => {
      seen.push({ step: '6', artefactDir: options.artefactDir, components: comps.components.map((c) => c.id), mapping, settled: options.settled });
      return { ...base, ok: true, output: characteristics } as CharacteristicsResult;
    },
    collectIssues: (model) => script.issues?.[model.revision] ?? [],
    restructure: async (_i, _a, model, map, _int, _ch, options) => {
      seen.push({ step: '7', artefactDir: options.artefactDir, components: model.components.map((c) => c.id), mapping: map, settled: options.settled, earlier: options.earlier });
      const changed = script.changes?.[model.revision] ?? true;
      const ask = (script.askBa ?? []).includes(model.revision);
      const next: RestructuredModel = changed
        ? { revision: model.revision + 1, components: [...model.components, { ...model.components[0]!, id: `C${model.components.length + 1}` }], relationships: [...model.relationships.slice(1)] }
        : model;
      const revisedMapping = { ...map, coverage: { ...map.coverage, covered: map.coverage.covered + (changed ? 1 : 0) } };
      const changes = ask ? [{ id: 'CHG1', kind: 'ask_ba' as const, subjectIds: ['CN1'], reason: `Input không nói (rev ${model.revision}).`, issueIds: ['CN1'] }] : [];
      const questions = ask ? [{ issueId: 'CN1', issueText: 'concern', question: `Hỏi Solution Architect ở rev ${model.revision}?` }] : [];
      const open = changed || ask ? [] : ['CN1'];
      return { ...base, ok: true, changed, applied: changed ? [`added at rev ${model.revision}`] : [], output: { model: next, mapping: revisedMapping, issues: [ISSUE], changes, openIssueIds: open, questions } } as RestructureResult;
    },
  };
  return { steps, seen };
}

const run = (script: Script = {}, maxPasses?: number) => {
  const fake = fakeSteps(script);
  return refine(input, analysis, components, mapping, { answered: [], runDir: '/run', ...(maxPasses === undefined ? {} : { maxPasses }) }, fake.steps).then((result) => ({ result, seen: fake.seen }));
};
const order = (seen: { step: string; artefactDir: string }[]) => seen.map((s) => `${s.step}@${/rev-\d+$/.exec(s.artefactDir)![0]}`);

describe('refine', () => {
  it('no issue after steps 5-6: step 7 does not run, revision 0 is the model', async () => {
    const { result, seen } = await run();
    expect(order(seen)).toEqual(['5@rev-0', '6@rev-0']);
    expect(result).toMatchObject({ stopped: 'no_issues', openIssueIds: [] });
    expect(result.model).toEqual({ revision: 0, components, relationships: interactions.relationships });
    expect(seen[0]!.relationships).toBeUndefined();
  });

  it('one change, then no issue: steps 5-6 recheck revision 1 with its relationships, components and mapping', async () => {
    const { result, seen } = await run({ issues: { 0: [ISSUE] } });
    expect(order(seen)).toEqual(['5@rev-0', '6@rev-0', '7@rev-0', '5@rev-1', '6@rev-1']);
    expect(result.stopped).toBe('no_issues');
    expect(result.model.revision).toBe(1);
    expect(seen[3]!.relationships).toEqual(interactions.relationships.slice(1));
    expect(seen[3]!.components).toHaveLength(components.length + 1);
    expect(seen[3]!.mapping.coverage.covered).toBe(mapping.coverage.covered + 1);
    expect(result.mapping.coverage.covered).toBe(mapping.coverage.covered + 1);
    expect(result.runs.map((r) => `${r.step}@${r.revision}`)).toEqual(['5-interactions@0', '6-characteristics@0', '7-restructure@0', '5-interactions@1', '6-characteristics@1']);
  });

  it(`stops at the limit of ${MAX_PASSES} passes and leaves the last issues open`, async () => {
    const always = { 0: [ISSUE], 1: [ISSUE], 2: [{ ...ISSUE, id: 'S4' }] };
    const { result, seen } = await run({ issues: always });
    expect(order(seen)).toEqual(['5@rev-0', '6@rev-0', '7@rev-0', '5@rev-1', '6@rev-1', '7@rev-1', '5@rev-2', '6@rev-2']);
    expect(result).toMatchObject({ stopped: 'limit', openIssueIds: ['S4'] });
    expect(result.model.revision).toBe(2);
  });

  it('maxPasses 0 runs steps 5-6 once and no restructure', async () => {
    const { result, seen } = await run({ issues: { 0: [ISSUE] } }, 0);
    expect(order(seen)).toEqual(['5@rev-0', '6@rev-0']);
    expect(result).toMatchObject({ stopped: 'limit', openIssueIds: ['CN1'] });
  });

  it('step 7 changes nothing: no progress, its open issues stay open, steps 5-6 do not run again', async () => {
    const { result, seen } = await run({ issues: { 0: [ISSUE] }, changes: { 0: false } });
    expect(order(seen)).toEqual(['5@rev-0', '6@rev-0', '7@rev-0']);
    expect(result).toMatchObject({ stopped: 'no_progress', openIssueIds: ['CN1'] });
    expect(result.model.revision).toBe(0);
  });

  it('every issue declined or asked about, nothing changed: settled, not no_progress; the questions come out', async () => {
    const { result, seen } = await run({ issues: { 0: [ISSUE] }, changes: { 0: false }, askBa: [0] });
    expect(order(seen)).toEqual(['5@rev-0', '6@rev-0', '7@rev-0']);
    expect(result).toMatchObject({ stopped: 'settled', openIssueIds: [], questions: [{ issueId: 'CN1', question: 'Hỏi Solution Architect ở rev 0?' }] });
  });

  it('a later pass is told what every earlier pass changed, so it does not undo it', async () => {
    const { seen } = await run({ issues: { 0: [ISSUE], 1: [ISSUE], 2: [ISSUE] } }, 3);
    expect(seen.filter((s) => s.step === '7').map((s) => s.earlier)).toEqual([[], ['added at rev 0'], ['added at rev 0', 'added at rev 1']]);
  });

  it('a later pass receives what earlier passes settled, and questions accumulate', async () => {
    const { result, seen } = await run({ issues: { 0: [ISSUE], 1: [ISSUE] }, changes: { 0: true, 1: false }, askBa: [0, 1] });
    const sevens = seen.filter((s) => s.step === '7');
    expect(sevens[0]!.settled).toEqual([]);
    const first = { issueId: 'CN1', source: 'concern', issueText: 'concern', decision: 'ask_ba', reason: 'Input không nói (rev 0).', question: 'Hỏi Solution Architect ở rev 0?' };
    expect(sevens[1]!.settled).toEqual([first]);
    // Steps 5-6 see nothing on revision 0 and the settled issues on the recheck, so they do not raise them again.
    expect(seen.filter((s) => s.step === '5' || s.step === '6').map((s) => s.settled)).toEqual([undefined, undefined, [first], [first]]);
    expect(result.questions.map((q) => q.question)).toEqual(['Hỏi Solution Architect ở rev 0?', 'Hỏi Solution Architect ở rev 1?']);
    expect(result.stopped).toBe('settled');
  });

  it('a question asked again by a later pass reaches the Solution Architect once', async () => {
    const steps = fakeSteps({ issues: { 0: [ISSUE], 1: [ISSUE] }, changes: { 0: true, 1: false }, askBa: [0, 1] }).steps;
    const restructure = steps.restructure;
    steps.restructure = async (...args) => {
      const r = await restructure(...args);
      return { ...r, output: { ...r.output, questions: r.output.questions.map((q) => ({ ...q, question: ' Hỏi  Solution Architect? ' })) } };
    };
    const result = await refine(input, analysis, components, mapping, { answered: [], runDir: '/run' }, steps);
    expect(result.questions).toHaveLength(1);
  });

  it("gives steps 5-7 the Solution Architect's answers and the assumed ones apart, on every revision", async () => {
    const answered = [{ question: 'Solution Architect?', requirementIds: ['R1'], answer: 'Của Solution Architect.' }];
    const assumed = [{ question: 'Giả định?', requirementIds: ['R2'], answer: 'Được giả định.' }];
    const got: unknown[] = [];
    const steps = fakeSteps({ issues: { 0: [ISSUE] } }).steps;
    const wrap = <F extends (...args: any[]) => any>(f: F, at: number): F => (async (...args: any[]) => {
      const { answered: a, assumed: s } = args[at];
      got.push({ answered: a, assumed: s });
      return f(...args);
    }) as F;
    steps.analyseInteractions = wrap(steps.analyseInteractions, 4);
    steps.analyseCharacteristics = wrap(steps.analyseCharacteristics, 4);
    steps.restructure = wrap(steps.restructure, 6);
    await refine(input, analysis, components, mapping, { answered, assumed, runDir: '/run' }, steps);
    expect(got).toHaveLength(5);
    for (const g of got) expect(g).toEqual({ answered, assumed });
  });

  it('a blocking recheck stops the loop and keeps the revision step 7 produced', async () => {
    const { result, seen } = await run({ issues: { 0: [ISSUE] }, block5: [1] });
    expect(order(seen)).toEqual(['5@rev-0', '6@rev-0', '7@rev-0', '5@rev-1']);
    expect(result.stopped).toBe('blocked');
    expect(result.model.revision).toBe(1);
  });
});
