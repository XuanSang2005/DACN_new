import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CharacteristicsOutput } from '../contracts/characteristics.js';
import { ComponentsOutput } from '../contracts/components.js';
import { SystemInput } from '../contracts/input.js';
import { InteractionsOutput } from '../contracts/interactions.js';
import { MappingOutput } from '../contracts/mapping.js';
import type { ChangeRecord, IssueRecord, RestructuredModel } from '../contracts/restructure.js';
import { WorkflowAnalysis } from '../contracts/workflows.js';
import type { StructuredCall, StructuredResult } from '../llm/structured.js';
import type { CharacteristicsResult } from '../steps/6-characteristics/step.js';
import { analyseInteractions, type InteractionsResult } from '../steps/5-interactions/step.js';
import { collectIssues, restructure, type RestructureResult } from '../steps/7-restructure/step.js';
import { MAX_PASSES, refine, type RefineSteps } from './refine.js';

const readJson = (path: string): any => JSON.parse(readFileSync(new URL(`../../cases/${path}`, import.meta.url), 'utf8'));
const input = SystemInput.parse(readJson('clinic/input.json'));
const analysis = WorkflowAnalysis.parse(readJson('clinic/gold/2-workflows.json').analysis);
const components = ComponentsOutput.parse(readJson('clinic/gold/3-components.json').output).components;
const mapping = MappingOutput.parse(readJson('clinic/gold/4-mapping.json').output);
const interactions = InteractionsOutput.parse(readJson('clinic/gold/5-interactions.json').output);
const characteristics = CharacteristicsOutput.parse(readJson('clinic/gold/6-characteristics.json').output);

const USAGE = { promptTokens: 1, completionTokens: 1, totalTokens: 2, reasoningTokens: null, cachedTokens: null };
const base = { findings: [], usage: USAGE, latencyMs: 1, calls: 1, judgedIds: [], concernCount: 1 };
const ISSUE: IssueRecord = { id: 'CN1', source: 'concern', text: 'concern' };

interface Script {
  /** Issues collectIssues reports after steps 5-6 on each revision; missing revisions report none. */
  issues?: Record<number, IssueRecord[]>;
  /** Whether step 7 changes the model on each revision; default true. */
  changes?: Record<number, boolean>;
  /** Revisions on which step 5, or step 6, has a blocking finding. */
  block5?: number[];
  block6?: number[];
  /** Revisions on which step 7 asks the Solution Architect about CN1 (and changes the model only if `changes` says so). */
  askBa?: number[];
}

/** Fake steps 5-7 recording what each call received. */
function fakeSteps(script: Script = {}) {
  const seen: { step: string; artefactDir: string; relationships?: unknown; components: string[]; mapping: MappingOutput; settled?: unknown; earlier?: unknown; previous?: unknown; characteristics?: unknown; unanswered?: unknown }[] = [];
  const steps: RefineSteps = {
    analyseInteractions: async (_i, _a, comps, map, options) => {
      seen.push({ step: '5', artefactDir: options.artefactDir, relationships: options.relationships, components: comps.components.map((c) => c.id), mapping: map, settled: options.settled, previous: options.previous, unanswered: (options as { unanswered?: unknown }).unanswered });
      const ok = !(script.block5 ?? []).includes(revisionOf(options.artefactDir));
      return { ...base, ok, output: { ...interactions, relationships: options.relationships ? [...options.relationships] : interactions.relationships } } as InteractionsResult;
    },
    analyseCharacteristics: async (_i, _a, comps, _int, options) => {
      seen.push({ step: '6', artefactDir: options.artefactDir, components: comps.components.map((c) => c.id), mapping, settled: options.settled, previous: options.previous, unanswered: options.unanswered });
      return { ...base, ok: !(script.block6 ?? []).includes(revisionOf(options.artefactDir)), output: characteristics } as CharacteristicsResult;
    },
    collectIssues: (_a, model, _map, _int, ch) => {
      seen.push({ step: 'issues', artefactDir: `rev-${model.revision}`, components: [], mapping, characteristics: ch });
      return script.issues?.[model.revision] ?? [];
    },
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

const revisionOf = (artefactDir: string) => Number(/rev-(\d+)$/.exec(artefactDir)![1]);
const run = (script: Script = {}, maxPasses?: number) => {
  const fake = fakeSteps(script);
  return refine(input, analysis, components, mapping, { answered: [], runDir: '/run', ...(maxPasses === undefined ? {} : { maxPasses }) }, fake.steps)
    .then((result) => ({ result, seen: fake.seen.filter((s) => s.step !== 'issues'), looked: fake.seen.filter((s) => s.step === 'issues') }));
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

  it('tells step 6 alone which questions are asked already without an answer', async () => {
    const unanswered = [{ question: 'Bao nhiêu người dùng cùng lúc?', requirementIds: ['R4'] }];
    const fake = fakeSteps();
    await refine(input, analysis, components, mapping, { answered: [], unanswered, runDir: '/run' }, fake.steps);
    expect(fake.seen.filter((s) => s.step !== 'issues').map((s) => [s.step, s.unanswered])).toEqual([['5', undefined], ['6', unanswered]]);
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

  it('stops at the limit of three passes and leaves the last issues open', async () => {
    expect(MAX_PASSES).toBe(3);
    const always = { 0: [ISSUE], 1: [ISSUE], 2: [ISSUE], 3: [{ ...ISSUE, id: 'S4' }] };
    const { result, seen } = await run({ issues: always });
    expect(order(seen)).toEqual(['5@rev-0', '6@rev-0', '7@rev-0', '5@rev-1', '6@rev-1', '7@rev-1', '5@rev-2', '6@rev-2', '7@rev-2', '5@rev-3', '6@rev-3']);
    expect(result).toMatchObject({ stopped: 'limit', openIssueIds: ['S4'] });
    expect(result.model.revision).toBe(3);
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
    const { seen } = await run({ issues: { 0: [ISSUE], 1: [ISSUE], 2: [ISSUE] } });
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

  it('a question asked about several issues, in one pass or a later one, is about all of them; the output of the passes stays as it was', async () => {
    const steps = fakeSteps({ issues: { 0: [ISSUE], 1: [ISSUE] }, changes: { 0: true, 1: false }, askBa: [0, 1] }).steps;
    const restructure = steps.restructure;
    const about = [[['C1'], ['R1']], [['C2', 'C1'], ['R1', 'R2']], [['C3'], []]].map(([componentIds, requirementIds]) => ({ componentIds, requirementIds }));
    steps.restructure = async (...args) => {
      const r = await restructure(...args);
      const [question] = r.output.questions;
      const asked = args[2].revision === 0 ? [{ issueId: 'CN1', ...about[0] }, { issueId: 'S5', ...about[1] }] : [{ issueId: 'CN4', ...about[2] }, { issueId: 'CN5' }];
      return { ...r, output: { ...r.output, questions: asked.map((a) => ({ ...question!, question: 'Ai quyết?', ...a })) } } as RestructureResult;
    };
    const result = await refine(input, analysis, components, mapping, { answered: [], runDir: '/run' }, steps);
    expect(result.questions).toEqual([{ issueId: 'CN1', issueText: 'concern', question: 'Ai quyết?', componentIds: ['C1', 'C2', 'C3'], requirementIds: ['R1', 'R2'] }]);
    const first = result.runs.find((r) => r.step === '7-restructure')!.result.output as RestructureResult['output'];
    expect(first.questions.map((q) => q.componentIds)).toEqual([['C1'], ['C2', 'C1']]);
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

  it('a recheck gives step 6 its run on the revision before, with the proposals step 7 left open', async () => {
    const withProposals = { ...characteristics, proposals: ['P1', 'P2'].map((id) => ({ id, componentId: 'C1', operationIds: ['OP2'], targetComponentId: null, characteristicIds: ['CH1'], reason: 'r', benefit: 'b', tradeoffs: [], assumptions: [] })) };
    const fake = fakeSteps({ issues: { 0: [ISSUE], 1: [ISSUE] } });
    const step6 = fake.steps.analyseCharacteristics;
    fake.steps.analyseCharacteristics = async (...args) => ({ ...(await step6(...args)), output: withProposals });
    const restructure = fake.steps.restructure;
    fake.steps.restructure = async (...args) => {
      const r = await restructure(...args);
      return { ...r, output: { ...r.output, openIssueIds: ['P2', 'CN1'] } };
    };
    await refine(input, analysis, components, mapping, { answered: [], runDir: '/run' }, fake.steps);
    const sixes = fake.seen.filter((s) => s.step === '6');
    expect(sixes.map((s) => s.previous === undefined)).toEqual([true, false, false]);
    expect(sixes[1]!.previous).toEqual({ components, output: withProposals, openProposalIds: ['P2'] });
    // Revision 2 is rechecked against revision 1 and the components it had.
    expect((sixes[2]!.previous as { components: unknown[] }).components).toHaveLength(components.length + 1);
  });

  it('tells step 5 which dependencies the last pass added; the mode it gives them reaches the next pass and the final model', async () => {
    const issueIds = ['CN1'];
    const link = (from: string, to: string) => ({ from, to, capability: 'c', requirementIds: ['R2'], basis: 'inferred', rationale: 'r', issueIds });
    const patches = [
      // Adds REL4 and REL5, and empties C3: code removes that component, and REL5 with it.
      { moves: ['OP3', 'OP4', 'C3.R1', 'C3.R2'].map((id) => ({ id, toComponentId: 'C1', reason: 'r', issueIds })), addRelationships: [link('C2', 'C1'), link('C1', 'C3')] },
      { updateRationales: [{ componentId: 'C1', boundaryRationale: 'b', reason: 'r', issueIds }] },
    ];
    const told: unknown[] = [];
    const got: string[][] = [];
    const modes = (relationships: RestructuredModel['relationships']) => relationships.map((r) => `${r.id} ${r.mode}`);
    const result = await refine(input, analysis, components, mapping, { answered: [], runDir: mkdtempSync(join(tmpdir(), 'refine-')), maxPasses: 2 }, {
      analyseInteractions: async (_i, _a, _c, _m, { relationships = interactions.relationships, addedRelationshipIds }) => {
        told.push(addedRelationshipIds);
        const judged = relationships.map((r) => (addedRelationshipIds?.includes(r.id) ? { ...r, mode: 'async' as const } : r));
        return { ...base, ok: true, output: { ...interactions, relationships: judged } };
      },
      analyseCharacteristics: async () => ({ ...base, ok: true, output: characteristics }),
      // Step 7 itself, with a scripted LLM: the ids are read from its own change records.
      restructure: (i, a, model, map, int, ch, options) => {
        got.push(modes(model.relationships));
        const callStructured: NonNullable<Parameters<typeof restructure>[7]>['callStructured'] = async (call) => ({ ok: true, data: call.name === 'patch' ? patches[got.length - 1]! : { mappings: [] }, findings: [], usage: USAGE, latencyMs: 1, attempts: 1, cached: false });
        return restructure(i, a, model, map, int, ch, options, { callStructured });
      },
    });
    expect(told).toEqual([undefined, ['REL4'], undefined]);
    // Step 7 gives an added dependency no mode (ADR 0005); only step 5's answer has one.
    expect(got[1]).toEqual([modes(interactions.relationships)[1], 'REL4 async']);
    expect(modes(result.model.relationships)).toEqual(got[1]);
    expect(result.model.revision).toBe(2);
  });

  it('a recheck gives step 5 its run on the revision before and what the pass did with it, in its own words too', async () => {
    const { seen } = await run({ issues: { 0: [ISSUE], 1: [ISSUE] }, askBa: [1] });
    const fives = seen.filter((s) => s.step === '5');
    expect(fives[0]!.previous).toBeUndefined();
    expect(fives[1]!.previous).toEqual({ output: interactions, concernCount: 1, changes: [], applied: ['added at rev 0'] });
    expect(fives[2]!.previous).toMatchObject({ output: { relationships: interactions.relationships.slice(1) }, changes: [{ kind: 'ask_ba', issueIds: ['CN1'] }], applied: ['added at rev 1'] });
  });

  it.each([
    ['step 5', { block5: [1] }, ['5@rev-0', '6@rev-0', '7@rev-0', '5@rev-1']],
    ['step 6', { block6: [1] }, ['5@rev-0', '6@rev-0', '7@rev-0', '5@rev-1', '6@rev-1']],
  ])('a recheck that blocks in %s stops the loop, keeps the revision step 7 produced and says what is still open on it', async (_step, block, steps) => {
    const { result, seen } = await run({ issues: { 0: [ISSUE], 1: [ISSUE, { id: 'CY1', source: 'cycle', text: 'cycle' }] }, ...block });
    expect(order(seen)).toEqual(steps);
    expect(result).toMatchObject({ stopped: 'blocked', openIssueIds: ['CN1', 'CY1'], model: { revision: 1 } });
  });

  it("comes out with the characteristics of the last step 6 run, also when step 5 stops the loop before step 6 looks at the last revision", async () => {
    const at = (rev: number) => characteristics.characteristics.map((c) => ({ ...c, goal: `goal at rev ${rev}` }));
    const goals = async (script: Script) => {
      const fake = fakeSteps(script);
      const step6 = fake.steps.analyseCharacteristics;
      fake.steps.analyseCharacteristics = async (...args) => ({ ...(await step6(...args)), output: { ...characteristics, characteristics: at(revisionOf(args[4].artefactDir)) } });
      const { characteristics: out } = await refine(input, analysis, components, mapping, { answered: [], runDir: '/run' }, fake.steps);
      return [...new Set(out.map((c) => c.goal))];
    };
    expect(await goals({ issues: { 0: [ISSUE] } })).toEqual(['goal at rev 1']);
    expect(await goals({ issues: { 0: [ISSUE] }, block5: [1] })).toEqual(['goal at rev 0']);
    expect(await goals({ block5: [0] })).toEqual([]);
  });

  it('step 5 blocks the first analysis: what step 4 left open is still open', async () => {
    const { result, looked } = await run({ issues: { 0: [ISSUE] }, block5: [0] });
    expect(result).toMatchObject({ stopped: 'blocked', openIssueIds: ['CN1'] });
    expect(looked[0]!.characteristics).toEqual({ characteristics: [], proposals: [] });
  });

  it('step 5 blocks a recheck: step 6 has not looked, so the proposals the last pass left are the open ones', async () => {
    const proposals = ['P1', 'P2'].map((id) => ({ id, componentId: 'C1', operationIds: ['OP2'], targetComponentId: null, characteristicIds: ['CH1'], reason: 'r', benefit: 'b', tradeoffs: [], assumptions: [] }));
    const fake = fakeSteps({ issues: { 0: [ISSUE], 1: [ISSUE] }, block5: [1] });
    const { analyseCharacteristics: step6, restructure: step7 } = fake.steps;
    fake.steps.analyseCharacteristics = async (...args) => ({ ...(await step6(...args)), output: { ...characteristics, proposals } });
    fake.steps.restructure = async (...args) => {
      const r = await step7(...args);
      return { ...r, output: { ...r.output, openIssueIds: ['P2'] } };
    };
    await refine(input, analysis, components, mapping, { answered: [], runDir: '/run' }, fake.steps);
    expect(fake.seen.at(-1)).toMatchObject({ step: 'issues', characteristics: { characteristics: [], proposals: [proposals[1]] } });
  });
});

// Steps 5 and 7 themselves on a scripted LLM, so each gets what the other really says; step 6 has nothing to propose.
describe('refine: a recheck judges only what the pass touched (ADR 0018)', () => {
  type Answer = Record<string, unknown> | 'fail';
  /** `script[call]` holds the answers to the calls of that name, in order; a remap without one maps nothing again. */
  const loop = async (script: Record<string, Answer[]>, maxPasses = MAX_PASSES) => {
    const asked: { name: string; user: string }[] = [];
    const callStructured = async (call: StructuredCall): Promise<StructuredResult> => {
      const answer = script[call.name]?.[asked.filter((a) => a.name === call.name).length] ?? (call.name === 'remap' ? { mappings: [] } : undefined);
      asked.push({ name: call.name, user: call.messages[1]!.content });
      if (answer === undefined) throw new Error(`No answer to call ${asked.length}: ${asked.map((a) => a.name).join(', ')}`);
      const meta = { usage: USAGE, latencyMs: 1, attempts: 1, cached: false };
      return answer === 'fail' ? { ok: false, findings: [{ ruleId: 'LLM-TIMEOUT', severity: 'blocking', path: '', message: 'Timed out.' }], ...meta } : { ok: true, data: answer, findings: [], ...meta };
    };
    const result = await refine(input, analysis, components, mapping, { answered: [], runDir: mkdtempSync(join(tmpdir(), 'refine-')), maxPasses }, {
      analyseInteractions: (i, a, c, m, options) => analyseInteractions(i, a, c, m, options, { callStructured }),
      analyseCharacteristics: async () => ({ ...base, ok: true, output: characteristics }),
      restructure: (i, a, model, m, int, ch, options) => restructure(i, a, model, m, int, ch, options, { callStructured }),
    });
    const passes = result.runs.flatMap((r) => (r.step === '7-restructure' ? [r.result.output.issues.map((i) => i.id)] : []));
    const five = result.runs.flatMap((r) => (r.step === '5-interactions' ? [r.result.output] : []));
    return { result, passes, five, asked, calls: asked.map((a) => a.name) };
  };

  const relationships = { relationships: interactions.relationships.map((r) => ({ from: r.from, to: r.to, capability: r.capability, operationIds: [], requirementIds: ['R4'], basis: r.basis, mode: 'sync', rationale: 'r' })) };
  const scenario = (name: string, componentIds: string[], uncovered: string | null = null) => ({ name, workflowId: 'W1', kind: 'normal', sources: ['R1'], componentIds, walkthrough: 'w', status: uncovered === null ? 'covered' : 'partial', uncovered, assumptions: [] });
  const concern = (componentIds: string[], description: string) => ({ kind: 'missing_responsibility', componentIds, responsibilityIds: [], requirementIds: ['R2'], description });
  const walk = (scenarioId: string, componentIds: string[], uncovered: string | null = null) => ({ scenarioId, componentIds, walkthrough: 'w', status: uncovered === null ? 'covered' : 'partial', uncovered, assumptions: [] });
  const add = (componentId: string, ...issueIds: string[]) => ({ componentId, text: `Việc mới của ${componentId}.`, requirementIds: ['R2'], basis: 'explicit', reason: 'r', issueIds });
  const decline = (issueId: string, question = '') => ({ issueId, reason: 'Không cần.', question });
  /** Open on revision 0: S2, S3, CN1, CN2 and, from step 4, M4. */
  const first = {
    relationships: [relationships],
    scenarios: [{ scenarios: [scenario('Đặt', ['C1']), scenario('Hủy', ['C1'], 'a'), scenario('Xem', ['C2', 'C3'], 'b'), scenario('Tra', ['C3'])] }],
    concerns: [{ concerns: [concern(['C1'], 'một'), concern(['C2'], 'hai')] }],
  };

  it('fixed: gone; still open: back with its id; declined: not back; caused by the change: a new id', async () => {
    const { result, passes, five, calls } = await loop({
      relationships: first.relationships,
      scenarios: [...first.scenarios, { scenarios: [walk('S2', ['C1']), walk('S3', ['C2', 'C3'], 'c')] }],
      concerns: [...first.concerns, { concerns: [{ concernId: 'none', ...concern(['C1'], 'ba') }] }],
      patch: [{ addResponsibilities: [add('C1', 'S2', 'S3', 'CN1')], declined: [decline('CN2'), decline('M4')] }, { declined: [decline('S3', 'Ai quyết?'), decline('CN3')] }],
    });
    expect(calls).toEqual(['relationships', 'scenarios', 'concerns', 'patch', 'remap', 'scenarios', 'concerns', 'patch']);
    expect(passes).toEqual([['CN1', 'CN2', 'S2', 'S3', 'M4'], ['CN3', 'S3']]);
    expect(five[1]!.scenarios.map((s) => `${s.id} ${s.status}`)).toEqual(['S1 covered', 'S2 covered', 'S3 partial', 'S4 covered']);
    expect(five[1]!.concerns.map((c) => `${c.id} ${c.description}`)).toEqual(['CN2 hai', 'CN3 ba']);
    expect(result).toMatchObject({ stopped: 'settled', openIssueIds: [], questions: [{ issueId: 'S3', issueText: 'Xem (partial): c', question: 'Ai quyết?' }], model: { revision: 1 } });
  });

  it('a decision ends when a later change makes step 5 judge the record again; the next pass still reads it', async () => {
    const taken = { moves: [{ id: 'C2.R1', toComponentId: 'C1', reason: 'r', issueIds: ['S2'] }], declined: [decline('S3'), decline('CN1'), decline('CN2'), decline('M4')] };
    const { passes, asked, calls } = await loop({
      relationships: first.relationships,
      scenarios: [...first.scenarios, { scenarios: [walk('S2', ['C1']), walk('S3', ['C2', 'C3'], 'b')] }],
      concerns: [...first.concerns, { concerns: [] }],
      patch: [taken, { declined: [decline('S3')] }],
    });
    // C2 lost a responsibility, so S3 is walked again although the pass declined it.
    expect(passes).toEqual([['CN1', 'CN2', 'S2', 'S3', 'M4'], ['S3']]);
    expect(asked.at(-1)!.user).toContain('## Settled in earlier passes\n- (declined) Xem (partial): b\n  reason: Không cần.');
    expect(calls.at(-1)).toBe('patch');
  });

  it('an id that is gone is never given out again, in the same pass or a later one, so a carried concern cannot point at another record', async () => {
    const move = (id: string, toComponentId: string, ...issueIds: string[]) => ({ id, toComponentId, reason: 'r', issueIds });
    const link = (from: string, to: string, ...issueIds: string[]) => ({ from, to, capability: 'c', requirementIds: ['R2'], basis: 'inferred', rationale: 'r', issueIds });
    const split = (...issueIds: string[]) => ({ key: 'N1', name: 'Tách', kind: 'component', purpose: 'p', boundaryRationale: 'b', reason: 'r', issueIds });
    const named = { ...concern(['C3'], 'hai'), responsibilityIds: ['C3.R2'] };
    const { result, five } = await loop({
      relationships: first.relationships,
      scenarios: [{ scenarios: [scenario('Đặt', ['C1'])] }],
      concerns: [{ concerns: [concern(['C1'], 'một'), named] }, { concerns: [{ concernId: 'CN1', ...concern(['C1'], 'một') }] }, { concerns: [{ concernId: 'CN1', ...concern(['C1'], 'một') }] }, { concerns: [] }],
      modes: [{ modes: [] }],
      patch: [
        // Merges away the highest responsibility of C3 and adds one to it, drops the last dependency, and puts OP4 into a new component.
        {
          newComponents: [split('CN1')], moves: [move('OP4', 'N1', 'CN1')], mergeResponsibilities: [{ responsibilityId: 'C3.R2', intoResponsibilityId: 'C3.R1', text: 'Cả hai.', issueIds: ['CN1'] }],
          addResponsibilities: [add('C3', 'CN1')], dropRelationships: [{ relationshipId: 'REL3', reason: 'r', issueIds: ['CN1'] }], declined: [decline('CN2'), decline('M4')],
        },
        // Takes OP4 back, which empties the new component, and adds a dependency.
        { moves: [move('OP4', 'C3', 'CN1')], addRelationships: [link('C3', 'C1', 'CN1')] },
        { newComponents: [split('CN1')], moves: [move('OP4', 'N1', 'CN1')] },
      ],
    });
    const added = result.runs.flatMap((r) => (r.step === '7-restructure' ? [r.result.output.changes.filter((c) => c.kind.startsWith('add_')).map((c) => c.subjectIds[0])] : []));
    expect(added).toEqual([['C4', 'C3.R3'], ['REL4'], ['C5']]);
    expect(five[1]!.concerns.find((c) => c.id === 'CN2')!.responsibilityIds).toEqual([]);
  });

  it('nothing the pass touched has to be walked: no scenarios call, and what nobody answered is still there, pass after pass', async () => {
    const { result, passes, five, calls } = await loop({
      relationships: first.relationships,
      scenarios: first.scenarios,
      concerns: [...first.concerns, { concerns: [] }, { concerns: [{ concernId: 'none', ...concern(['C1'], 'ba') }] }, { concerns: [] }],
      patch: [
        { addResponsibilities: [add('C1', 'CN1')], declined: [decline('CN2'), decline('M4')] },
        { addResponsibilities: [add('C1', 'M4')] },
        { addResponsibilities: [add('C1', 'CN3')] },
      ],
    });
    expect(calls.filter((c) => c === 'scenarios')).toHaveLength(1);
    expect(passes).toEqual([['CN1', 'CN2', 'S2', 'S3', 'M4'], ['S2', 'S3'], ['CN3', 'S2', 'S3']]);
    expect(five.map((o) => o.concerns.map((c) => c.id))).toEqual([['CN1', 'CN2'], ['CN2'], ['CN2', 'CN3'], ['CN2']]);
    expect(result).toMatchObject({ stopped: 'limit', openIssueIds: ['S2', 'S3'], model: { revision: 3 } });
  });

  it('a call that fails on the recheck blocks, and what is open is said: what was not judged again, and the cycle the pass closed', async () => {
    const closes = { addResponsibilities: [add('C1', 'S2', 'CN1')], addRelationships: [{ from: 'C2', to: 'C1', capability: 'c', requirementIds: ['R2'], basis: 'inferred', rationale: 'r', issueIds: ['CN1'] }], declined: [decline('S3'), decline('CN2'), decline('M4')] };
    const script = { relationships: first.relationships, modes: [{ modes: [{ relationshipId: 'REL4', mode: 'sync' }] }], patch: [closes] };
    const walks = await loop({ ...script, scenarios: [...first.scenarios, 'fail'], concerns: first.concerns });
    expect(walks.result).toMatchObject({ stopped: 'blocked', openIssueIds: ['CN1', 'S2', 'CY1'], model: { revision: 1 } });
    const review = await loop({ ...script, scenarios: [...first.scenarios, { scenarios: [walk('S2', ['C1'])] }], concerns: [...first.concerns, 'fail'] });
    expect(review.result).toMatchObject({ stopped: 'blocked', openIssueIds: ['CN1', 'CY1'] });
  });
});

// Run mama-crm/cmp-opus55-mama-crm-r3 (2026-12-27) stopped as no_issues with nine components in a cycle: step 5 had
// reported it as a finding, and no pass was told. Here steps 5-6 leave nothing but a cycle, and collectIssues is the real one.
describe('refine on a model with a dependency cycle', () => {
  const link = (id: string, from: string, to: string) => ({ ...interactions.relationships[0]!, id, from, to });
  const PAIR = [link('REL1', 'C1', 'C2'), link('REL2', 'C2', 'C1')];
  const [one, two, three] = components.map((c) => c.name);

  /** What a pass does: its changes and the issue each answers, and the relationships it leaves when they are not the ones it got. */
  interface Pass { changes: [kind: ChangeRecord['kind'], issueId: string][]; relationships?: RestructuredModel['relationships'] }

  /** Runs the loop on `PAIR`; the last of `passes` repeats. `raised`: who is in the cycles each pass was given. */
  const loop = async (...passes: Pass[]) => {
    const raised: string[][] = [];
    const result = await refine(input, analysis, components, { ...mapping, mappings: [] }, { answered: [], runDir: '/run' }, {
      analyseInteractions: async (_i, _a, _c, _m, options) => ({ ...base, ok: true, output: { relationships: [...(options.relationships ?? PAIR)], scenarios: [], concerns: [] } }),
      analyseCharacteristics: async () => ({ ...base, ok: true, output: { characteristics: [], proposals: [] } }),
      restructure: async (_i, _a, model, map, int, ch, options) => {
        const issues = collectIssues(analysis, model, map, int, ch, options.settled);
        raised.push(issues.map((i) => i.text.split(' depend')[0]!));
        const pass = passes[Math.min(raised.length, passes.length) - 1]!;
        const changes = pass.changes.map(([kind, issueId], i): ChangeRecord => ({ id: `CHG${i + 1}`, kind, subjectIds: [issueId], reason: 'r', issueIds: [issueId] }));
        const changed = changes.some((c) => c.kind !== 'decline');
        const revised = { ...model, revision: model.revision + (changed ? 1 : 0), relationships: pass.relationships ?? model.relationships };
        return { ...base, ok: true, changed, applied: [], output: { model: revised, mapping: map, issues, changes, openIssueIds: [], questions: [] } };
      },
    });
    return { result, raised };
  };

  it('does not stop as no_issues while no pass settled it: a change that leaves it there gets it back, up to the limit', async () => {
    const { result, raised } = await loop({ changes: [['update_rationale', 'CY1']] });
    expect(raised).toEqual(Array(MAX_PASSES).fill([`${one} and ${two}`]));
    expect(result).toMatchObject({ stopped: 'limit', openIssueIds: ['CY1'] });
  });

  it('stops as no_issues once a dependency of it is dropped', async () => {
    const { result } = await loop({ changes: [['drop_relationship', 'CY1']], relationships: PAIR.slice(0, 1) });
    expect(result).toMatchObject({ stopped: 'no_issues', openIssueIds: [], model: { revision: 1 } });
  });

  it('declined: stops as settled, also when the pass changed something else and the recheck finds nothing new', async () => {
    const only = await loop({ changes: [['decline', 'CY1']] });
    expect(only.result).toMatchObject({ stopped: 'settled', openIssueIds: [], model: { revision: 0 } });
    const changed = await loop({ changes: [['decline', 'CY1'], ['update_rationale', 'CN1']] });
    // The recheck does not raise it again, but the model still has it: "no issue left" would be wrong.
    expect(changed.raised).toHaveLength(1);
    expect(changed.result).toMatchObject({ stopped: 'settled', openIssueIds: [], model: { revision: 1 } });
  });

  it('a declined cycle that the pass pulled another component into is raised again, as the new cycle it is', async () => {
    const wider = [...PAIR, link('REL3', 'C2', 'C3'), link('REL4', 'C3', 'C1')];
    const { raised } = await loop({ changes: [['decline', 'CY1'], ['add_relationship', 'CN1']], relationships: wider }, { changes: [['decline', 'CY1']] });
    expect(raised).toEqual([[`${one} and ${two}`], [`${one}, ${two} and ${three}`]]);
  });
});
