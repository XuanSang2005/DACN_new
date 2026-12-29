import { describe, expect, it } from 'vitest';
import {
  aggregate,
  cachedSteps,
  compareGroupings,
  costMetrics,
  findingCounts,
  flatten,
  frSets,
  groupingFromModel,
  groupingFromOperations,
  jaccard,
  modelMetrics,
  randIndex,
  replayReason,
  runIdTime,
  runMetrics,
  step1Metrics,
  step2Metrics,
  step3Metrics,
  step4Metrics,
  requirementKinds,
  type Grouping,
  type RunArtefacts,
} from './stability-metrics.js';
import { BASELINE, buildReport, parseArgs, selectRuns, toMarkdown } from './stability-report.js';

const input = {
  functional_requirements: [{ id: 'F1' }, { id: 'F2' }, { id: 'F3' }],
  non_functional_requirements: [{ id: 'N1' }, { id: 'N2' }],
  constraints: [{ id: 'K1' }],
};
const src = (...ids: string[]) => ids.map((requirementId) => ({ requirementId, criterionIndex: null }));
const workflows = {
  operations: [
    { id: 'OP1', actors: ['A'], sources: src('F1', 'N1'), reads: ['D1'], writes: ['D2'], ruleIds: ['BR1'], basis: 'explicit' as const },
    { id: 'OP2', actors: [], sources: src('F2'), reads: ['D2'], writes: [], ruleIds: ['BR1', 'BR2'], basis: 'inferred' as const },
    { id: 'OP3', actors: ['system'], sources: src('F3'), reads: [], writes: [], ruleIds: [], basis: 'explicit' as const },
  ],
  data: [{ id: 'D1' }, { id: 'D2' }, { id: 'D3' }],
  rules: [{ id: 'BR1' }, { id: 'BR2' }],
  workflows: [{ id: 'W1' }],
};
const g = (groups: Record<string, string[]>): Grouping => new Map(Object.entries(groups).map(([k, v]) => [k, new Set(v)]));

const run = (over: Partial<RunArtefacts>): RunArtefacts => ({
  runId: '2026-11-20T10-00-00-000Z',
  time: '2026-11-20T10:00:00.000Z',
  models: ['m'],
  useCache: false,
  status: 'done',
  phase: 'all',
  input,
  clarify: null,
  workflows: null,
  components: null,
  mapping: null,
  model: null,
  summary: null,
  findings: [],
  cachedRaw: [],
  ...over,
});

describe('per-step metrics', () => {
  it('step 1: questions, options with recommended, neededBy over all issues', () => {
    const m = step1Metrics({
      issues: [
        { question: 'Q?', options: ['a', 'b', 'c'], recommended: 1, neededBy: 'component_modelling' },
        { question: 'Q2?', options: ['a', 'b', 'c'], recommended: null, neededBy: 'later' },
        { question: 'Q3?', neededBy: 'component_modelling' },
        { question: null, kind: 'design_alternative', neededBy: 'later' },
      ],
    });
    expect(m).toEqual({ issues: 4, questions: 3, questionsWith3OptionsAndRecommended: 1, optionsShare: 1 / 3, neededBy: { component_modelling: 2, later: 2 } });
    expect(step1Metrics(null)).toBeNull();
    expect(step1Metrics({ issues: [] })?.optionsShare).toBeNull();
  });

  it('step 2: single-use data, shared rules, cited requirements by kind, ops without actor', () => {
    const m = step2Metrics(workflows, requirementKinds(input))!;
    expect(m.operations).toBe(3);
    expect(m.workflows).toBe(1);
    expect(m.dataSingleUseShare).toBe(1 / 3); // D1 by OP1 only; D2 by OP1+OP2; D3 by none
    expect(m.rulesSharedShare).toBe(1 / 2);
    expect(m.operationBasis).toEqual({ explicit: 2, inferred: 1 });
    expect(m.cited).toEqual({ FR: { cited: 3, total: 3, share: 1 }, NFR: { cited: 1, total: 2, share: 0.5 }, constraint: { cited: 0, total: 1, share: 0 } });
    expect(m.operationsWithoutActor).toBe(1);
  });

  it('step 3: external components, responsibility basis, unassigned operations from findings', () => {
    const components = {
      components: [
        { id: 'C1', kind: 'component' as const, responsibilities: [{ basis: 'explicit' as const }, { basis: 'inferred' as const }], operationIds: ['OP1'] },
        { id: 'C2', kind: 'external_system' as const, responsibilities: [], operationIds: [] },
      ],
    };
    const findings = [{ ruleId: 'STEP3-UNASSIGNED-OPERATION' }, { ruleId: 'STEP3-UNASSIGNED-OPERATION' }, { ruleId: 'STEP3-NO-OPERATION' }];
    expect(step3Metrics(components, findings)).toEqual({ components: 2, external: 1, responsibilities: 2, responsibilityBasis: { explicit: 1, inferred: 1 }, unassignedOperations: 2 });
    expect(step3Metrics(components, null)?.unassignedOperations).toBeNull();
    expect(runMetrics(run({ components, findings: [{ path: '3-components/findings.json', findings }] })).step3?.unassignedOperations).toBe(2);
  });

  it('step 4: coverage as stored, plus shares', () => {
    const coverage = { targets: 10, mapped: 8, unmapped: 2, criterionTargets: 4, criterionCovered: 3 };
    expect(step4Metrics({ coverage })).toEqual({ ...coverage, mappedShare: 0.8, criterionCoveredShare: 0.75 });
    expect(step4Metrics({})).toBeNull();
  });

  it('model: unsupported edges, basis splits, assumed questions and the records they touch', () => {
    const m = modelMetrics({
      components: [{ id: 'C1', kind: 'component', responsibilities: [{ basis: 'explicit', sourceRequirementIds: ['F1'] }] }, { id: 'C2', kind: 'external_system', responsibilities: [] }],
      relationships: [
        { id: 'REL1', sourceRequirementIds: ['F1'], basis: 'explicit' },
        { id: 'REL2', sourceRequirementIds: [], basis: 'inferred' },
      ],
      openQuestions: [
        { id: 'I1', assumedAnswer: 'yes', componentIds: ['C1'], responsibilityIds: ['C1.R1'], relationshipIds: ['REL1'] },
        { id: 'I2', assumedAnswer: 'no', componentIds: ['C1', 'C2'], responsibilityIds: [], relationshipIds: [] },
        { id: 'I3', assumedAnswer: null, componentIds: ['C3'], responsibilityIds: [], relationshipIds: [] },
      ],
      stopped: 'limit',
      revision: 2,
    })!;
    expect(m).toMatchObject({ components: 2, external: 1, responsibilities: 1, relationships: 2, unsupportedEdges: 1, unsupportedEdgesShare: 0.5, openQuestions: 3, assumedQuestions: 2, stopped: 'limit', revision: 2 });
    expect(m.relationshipBasis).toEqual({ explicit: 1, inferred: 1 });
    expect(m.touchedByAssumed).toEqual({ components: 2, responsibilities: 1, relationships: 1 });
    // Old models have no openQuestions: unknown, not zero.
    expect(modelMetrics({ components: [], relationships: [], revision: 0 })).toMatchObject({ openQuestions: null, assumedQuestions: null, touchedByAssumed: null, unsupportedEdgesShare: null, stopped: null });
  });

  it('a step whose LLM call failed counts as missing, not as an empty output', () => {
    const m = runMetrics(run({ clarify: { issues: [] }, findings: [{ path: '1-clarify/findings.json', findings: [{ ruleId: 'LLM-HTTP-ERROR', severity: 'blocking' }] }, { path: '5-interactions/rev-0/findings.json', findings: [{ ruleId: 'LLM-TIMEOUT', severity: 'blocking' }] }] }));
    expect(m.step1).toBeNull();
    expect(m.failedSteps).toEqual(['1-clarify', '5-interactions']);
    expect(runMetrics(run({ clarify: { issues: [] }, findings: [{ path: '1-clarify/findings.json', findings: [{ ruleId: 'STEP1-X', severity: 'blocking' }] }] })).step1?.issues).toBe(0);
  });

  it('cost: sums the summary rows', () => {
    expect(costMetrics({ rows: [{ calls: 1, prompt: 100, completion: 50, ms: 1500 }, { calls: 2, prompt: 10, completion: 5, ms: 250 }] })).toEqual({ calls: 3, tokens: 165, llmSeconds: 1.75 });
    expect(costMetrics(null)).toBeNull();
  });
});

describe('FR grouping', () => {
  const frIds = new Set(['F1', 'F2', 'F3']);

  it('places each FR in the components holding operations that cite it', () => {
    const grouping = groupingFromOperations({ components: [{ id: 'C1', operationIds: ['OP1', 'OP2'] }, { id: 'C2', operationIds: ['OP3', 'OPX'] }] }, workflows, frIds)!;
    expect([...grouping].map(([k, v]) => [k, [...v]])).toEqual([['C1', ['F1', 'F2']], ['C2', ['F3']]]);
    expect(groupingFromOperations(null, workflows, frIds)).toBeNull();
  });

  it('places each FR in the final model by responsibility sources, FRs only', () => {
    const grouping = groupingFromModel({ components: [{ id: 'C1', responsibilities: [{ sourceRequirementIds: ['F1', 'N1'] }, { sourceRequirementIds: ['F3'] }] }] }, frIds)!;
    expect([...grouping.get('C1')!]).toEqual(['F1', 'F3']);
  });

  it('Rand index counts FR pairs on which two groupings agree; an FR in two components is with both', () => {
    const ids = ['F1', 'F2', 'F3', 'F4'];
    const a = g({ C1: ['F1', 'F2'], C2: ['F3', 'F4'] });
    expect(randIndex(a, a, ids)).toBe(1);
    // a: 12 and 34 together. b: 23, 24, 34 together. Agree on 13, 14, 34 = 3/6.
    const b = g({ X: ['F1'], Y: ['F2', 'F3', 'F4'] });
    expect(randIndex(a, b, ids)).toBe(3 / 6);
    // F2 held by two components: together with F1 and with F3.
    const c = g({ C1: ['F1', 'F2'], C2: ['F2', 'F3'] });
    expect(randIndex(c, g({ C: ['F1', 'F2', 'F3'] }), ['F1', 'F2', 'F3'])).toBe(2 / 3);
    expect(randIndex(a, b, ['F1'])).toBeNull();
  });

  it('Jaccard of the sets of components\' FR sets ignores ids, order and empty components', () => {
    const a = frSets(g({ C1: ['F2', 'F1'], C2: ['F3'], C3: [] }));
    const b = frSets(g({ X: ['F1', 'F2'], Y: ['F3', 'F4'] }));
    expect([...a]).toEqual(['F1,F2', 'F3']);
    expect(jaccard(a, b)).toBe(1 / 3);
    expect(jaccard(new Set(), new Set())).toBeNull();
  });

  it('compares runs over the FRs all of them have and lists unstable pairs', () => {
    const r = compareGroupings('test', [
      { runId: 'a', grouping: g({ C1: ['F1', 'F2'], C2: ['F3'] }), frIds: new Set(['F1', 'F2', 'F3']) },
      { runId: 'b', grouping: g({ C1: ['F1', 'F2', 'F3'] }), frIds: new Set(['F1', 'F2', 'F3']) },
      { runId: 'c', grouping: g({ C1: ['F1', 'F2'] }), frIds: new Set(['F1', 'F2', 'F3', 'F9']) },
    ]);
    expect(r.frIds).toEqual(['F1', 'F2', 'F3']);
    expect(r.unplaced).toEqual({ a: 0, b: 0, c: 1 });
    expect(r.rand[0]).toEqual([1, 1 / 3, 1]);
    expect(r.unstablePairs).toEqual([
      { pair: ['F1', 'F3'], together: 1, apart: 2 },
      { pair: ['F2', 'F3'], together: 1, apart: 2 },
    ]);
  });
});

describe('across runs', () => {
  it('flattens numeric leaves and aggregates; a missing split value is 0 for a run that has the split', () => {
    expect(flatten({ a: 1, b: { c: 2, d: null, e: 'x' } })).toEqual({ a: 1, 'b.c': 2 });
    const one = runMetrics(run({ workflows }));
    const two = runMetrics(run({ workflows: { ...workflows, operations: workflows.operations.map((o) => ({ ...o, basis: 'explicit' as const })) } }));
    const none = runMetrics(run({}));
    const agg = aggregate([one, two, none]);
    expect(agg['step2.operationBasis.inferred']).toEqual({ n: 2, min: 0, mean: 0.5, max: 1 });
    expect(agg['step2.operations']).toEqual({ n: 2, min: 3, mean: 3, max: 3 });
    expect(agg['step1.issues']).toBeUndefined();
  });

  it('counts findings by step and rule, revisions summed, review left out', () => {
    const counts = findingCounts([
      { runId: 'a', findings: [{ path: '5-interactions/rev-0/findings.json', findings: [{ ruleId: 'STEP5-X', severity: 'info' }] }, { path: '5-interactions/rev-1/findings.json', findings: [{ ruleId: 'STEP5-X', severity: 'info' }] }] },
      { runId: 'b', findings: [{ path: '5-interactions/rev-0/findings.json', findings: [{ ruleId: 'STEP5-X', severity: 'info' }] }, { path: '9-review/t/findings.json', findings: [{ ruleId: 'STEP9-Y' }] }] },
    ]);
    expect(counts).toEqual([{ step: '5-interactions', ruleId: 'STEP5-X', severity: 'info', total: 3, runs: 2 }]);
  });
});

describe('replays', () => {
  it('a run counts only when its summary says useCache false and no raw.json is cached', () => {
    expect(replayReason({ useCache: false, cachedRaw: [] })).toBeNull();
    expect(replayReason({ useCache: true, cachedRaw: [] })).toBe('useCache');
    expect(replayReason({ useCache: null, cachedRaw: [] })).toBe('useCache unknown');
    expect(replayReason({ useCache: false, cachedRaw: ['2-workflows/ops-1/raw.json', '1-clarify/raw.json', '2-workflows/wf/raw.json'] })).toBe('cached 1-clarify,2-workflows');
    expect(cachedSteps({ cachedRaw: ['5-interactions/rev-0/concerns/raw.json'] })).toEqual(['5-interactions']);
  });

  it('the report lists replayed runs but leaves them out of the across-run sections', () => {
    const opts = parseArgs(['clinic'])!;
    const live = run({ runId: 'live', workflows });
    const replay = run({ runId: 'replay', useCache: true, workflows, findings: [{ path: '2-workflows/findings.json', findings: [{ ruleId: 'STEP2-NO-ACTOR' }] }] });
    const report = buildReport([live, replay], opts, 't');
    expect(report.runs.map((r) => [r.runId, r.counted, r.replay])).toEqual([['live', true, null], ['replay', false, 'useCache']]);
    expect(report.excludedReplays).toEqual([{ runId: 'replay', reason: 'useCache' }]);
    expect(report.aggregate['step2.operations']?.n).toBe(1);
    expect(report.findings).toEqual([]);
    expect(buildReport([live, replay], { ...opts, includeReplays: true }, 't').aggregate['step2.operations']?.n).toBe(2);
    const md = toMarkdown(report);
    expect(md).toContain('1 replayed runs excluded');
    expect(md).toContain('## Across runs (1 counted)');
  });
});

describe('options', () => {
  it('parses flags and rejects bad ones', () => {
    expect(parseArgs(['mama-crm', '--last', '3', '--model', 'opus', '--label', 'before', '--include-replays'])).toMatchObject({ caseName: 'mama-crm', last: 3, model: 'opus', label: 'before', includeReplays: true });
    expect(parseArgs(['clinic', '--runs', 'a, b'])?.runs).toEqual(['a', 'b']);
    expect(parseArgs(['clinic', '--since', '2026-11-18T16:30:00Z'])?.since).toBe('2026-11-18T16:30:00.000Z');
    expect(parseArgs([])).toBeNull();
    expect(parseArgs(['../x'])).toBeNull();
    expect(parseArgs(['clinic', '--last', '0'])).toBeNull();
    expect(parseArgs(['clinic', '--label', 'a/b'])).toBeNull();
    expect(parseArgs(['clinic', '--what', 'x'])).toBeNull();
  });

  it('selects by ids, time and model, then keeps the newest N, oldest first', () => {
    const meta = (runId: string, model: string) => ({ runId, time: runIdTime(runId), models: [model], useCache: false, cachedRaw: [] });
    const runs = [meta('2026-11-19T00-00-00-000Z', 'claude-opus-5-5'), meta('2026-11-16T00-00-00-000Z', 'kimi-k3'), meta('2026-11-18T00-00-00-000Z', 'claude-opus-5-5')];
    const o = parseArgs(['clinic'])!;
    expect(selectRuns(runs, o).map((r) => r.runId.slice(8, 10))).toEqual(['16', '18', '19']);
    expect(selectRuns(runs, { ...o, model: 'opus', last: 1 }).map((r) => r.runId.slice(8, 10))).toEqual(['19']);
    expect(selectRuns(runs, { ...o, since: '2026-11-17T00:00:00.000Z' }).length).toBe(2);
    expect(selectRuns(runs, { ...o, runs: ['2026-11-16T00-00-00-000Z'] }).length).toBe(1);
  });

  it('leaves a baseline (eval/baseline.ts) out of the runs of the pipeline, unless it is named', () => {
    const run = (runId: string, phase: string | null) => ({ runId, time: runId, models: ['m'], useCache: false, cachedRaw: [], phase });
    const runs = [run('a', 'all'), run('b', BASELINE), run('c', null)];
    const o = parseArgs(['clinic'])!;
    expect(selectRuns(runs, o).map((r) => r.runId)).toEqual(['a', 'c']);
    expect(selectRuns(runs, { ...o, last: 2 }).map((r) => r.runId)).toEqual(['a', 'c']);
    expect(selectRuns(runs, { ...o, runs: ['b', 'c'] }).map((r) => r.runId)).toEqual(['b', 'c']);
  });

  it('reads a time from a run id', () => {
    expect(runIdTime('2026-11-18T16-30-51-202Z')).toBe('2026-11-18T16:30:51.202Z');
    expect(runIdTime('opt-demo')).toBeNull();
  });
});
