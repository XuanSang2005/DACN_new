import { describe, expect, it } from 'vitest';
import { column, type Group, parseArgs, toMarkdown } from './compare.js';
import type { PipelineArtefacts } from './pipeline-metrics.js';

/** A run whose final model holds the given functional requirements per component, one responsibility each. */
const run = (runId: string, components: string[][], over: Partial<PipelineArtefacts> = {}): PipelineArtefacts => ({
  caseName: 'shop', runId, summary: null, input: { functional_requirements: ['F1', 'F2', 'F3'].map((id) => ({ id })) }, clarify: null, workflows: null, mapping: null, finalMapping: null,
  model: {
    revision: 0, stopped: 'no_issues', openIssueIds: [], relationships: [],
    components: components.map((ids, i) => ({ id: `C${i + 1}`, name: `Part ${i + 1}`, kind: 'component', responsibilities: ids.map((id) => ({ sourceRequirementIds: [id] })) })),
  },
  passes: [], attempts: [], reviews: null, quantum: { rounds: 0, proposal: null, analysis: null, options: null, selection: null }, style: { output: null, decisions: null },
  integration: { output: null, findings: null, decisions: null }, deployment: { state: null, model: null, findings: null, decisions: null }, carry: null, cachedRaw: [],
  ...over,
});
const call = (promptTokens: number, completionTokens: number, ms: number) => `${JSON.stringify({ attempt: 1, ms, promptTokens, completionTokens })}\n`;
const group = (label: string, price: Group['price'] = null): Group => ({ label, runIds: [], price });

/** The cells of the row whose name starts with `name`. */
const cells = (markdown: string, name: string) => {
  const line = markdown.split('\n').find((l) => l.startsWith(`| ${name}`));
  return line?.split(' | ').slice(1).map((c) => c.replace(/ \|$/, ''));
};

describe('arguments', () => {
  it('reads the case, the labels in the order given, their runs and prices', () => {
    expect(parseArgs(['mama-crm', 'Opus 5.5=a-1,a-2', '--price', 'Sonnet 5.6=2/10', 'Sonnet 5.6=b-1, b-2'])).toEqual({
      caseName: 'mama-crm',
      groups: [{ label: 'Opus 5.5', runIds: ['a-1', 'a-2'], price: null }, { label: 'Sonnet 5.6', runIds: ['b-1', 'b-2'], price: { input: 2, output: 10 } }],
    });
  });

  it('says what does not make sense', () => {
    const wrong: [string[], RegExp][] = [
      [[], /case/], [['shop'], /label/], [['shop', 'a-1'], /"a-1"/], [['shop', 'A='], /run id/], [['shop', 'A=a/1'], /run id/],
      [['shop', 'A=a', 'A=b'], /"A" .*twice/], [['shop', 'A=a,b,a'], /"a" .*twice/],
      [['shop', 'A=a', '--price', 'B=1/2'], /"B"/], [['shop', 'A=a', '--price', 'A=cheap'], /price/], [['shop', 'A=a', '--price'], /--price/],
    ];
    for (const [argv, message] of wrong) expect(() => parseArgs(argv), argv.join(' ')).toThrow(message);
  });
});

describe('table', () => {
  it('gives the runs of a label in order, and one mean where the row says mean', () => {
    const a = column(group('A', { input: 2, output: 10 }), [
      run('a-1', [['F1', 'F2'], ['F3']], { attempts: [call(100_000, 20_000, 30_000), call(100_000, 0, 10_000)] }),
      run('a-2', [['F1'], ['F2', 'F3']], { attempts: [call(300_000, 40_000, 60_000)] }),
      run('a-3', [['F1', 'F2'], ['F3', 'F3', 'F3']]),
    ], null);
    // Pairs of requirements that agree: 1/3 between a-1 and a-2, all between a-1 and a-3, 1/3 between a-2 and a-3.
    expect(a.rand).toBeCloseTo(5 / 9);
    const md = toMarkdown('shop', [a, column(group('B'), [run('b-1', [['F1']])], null)]);
    expect(md.split('\n')[0]).toBe('| `shop` | A | B |');
    expect(cells(md, 'Components, without')).toEqual(['2 · 2 · 2', '1']);
    expect(cells(md, 'Largest component')).toEqual(['2 · 2 · 3', '1']);
    expect(cells(md, 'Dependency cycles')).toEqual(['– · – · –', '–']);
    expect(cells(md, 'Grouping of functional')).toEqual(['0.56', '–']);
    expect(cells(md, 'Tokens per run')).toEqual(['187k', '0k']);
    expect(cells(md, 'LLM seconds')).toEqual(['33', '0']);
    // (0.4 + 0.2) + (0.6 + 0.4) USD over three runs; B has no price.
    expect(cells(md, 'Cost per run')).toEqual(['$0.53', '–']);
    expect(cells(toMarkdown('shop', [column(group('B'), [run('b-1', [['F1']])], null)]), 'Cost per run')).toBeUndefined();
  });

  it('shows the loop, the cycles, the 4.5 and the 4.6 result of each run, and – for what a run does not have', () => {
    const issues = (n: number) => ({ issues: Array.from({ length: n }, (_, i) => ({ id: `CN${i + 1}` })) });
    const model = (stopped: string, openIssueIds: string[], edges: string[][]) => ({
      revision: 2, stopped, openIssueIds, components: ['C1', 'C2', 'C3', 'C4'].map((id) => ({ id, name: id, kind: 'component', responsibilities: [] })),
      relationships: edges.map(([from, to]) => ({ from, to, sourceRequirementIds: from === 'C1' ? ['F1'] : [] })),
    });
    const quantum = (k: number, options: object) => ({ rounds: 1, proposal: {}, analysis: null, options, selection: { k, option: 'A', guardStatus: 'PASSED' } });
    const c = column(group('A'), [
      run('a-1', [], {
        model: model('limit', ['CN1', 'S1'], [['C1', 'C2'], ['C2', 'C1'], ['C3', 'C4'], ['C4', 'C3']]), passes: [issues(20), issues(11), null],
        quantum: quantum(2, { labelSensitivity: { checked: 5, changes: [{ componentId: 'C4' }] } }),
        style: { output: { state: 'RECOMMENDED', bundles: [{ l1: 'layered', b: 0.5055012224938875 }, { l1: 'pipeline', b: 0.5 }] }, decisions: null },
        deployment: { state: {}, model: { nodes: [{}, {}, {}] }, findings: null, decisions: null },
      }),
      run('a-2', [], {
        model: model('settled', [], []), passes: [issues(3), null, issues(1)], quantum: quantum(1, { labelSensitivity: { checked: 4, changes: [] } }),
        style: { output: { state: 'NOT_ENOUGH_EVIDENCE', bundles: [{ l1: 'microkernel', b: 0.501 }] }, decisions: null },
      }),
      run('a-3', [], { model: null }),
    ], null);
    const md = toMarkdown('shop', [c]);
    expect(cells(md, 'Relationships')).toEqual(['4 · 0 · –']);
    expect(cells(md, 'Relationships without')).toEqual(['3 · 0 · –']);
    expect(cells(md, 'Dependency cycles')).toEqual(['2, 2 · – · –']);
    expect(cells(md, 'Issues given to step 7')).toEqual(['20 → 11 → 2 · 3 → 1 → 0 · –']);
    expect(cells(md, 'Issues open')).toEqual(['2 · 0 · –']);
    expect(cells(md, 'Loop stopped by the pass limit')).toEqual(['1/3']);
    expect(cells(md, '4.5 confirmed quanta')).toEqual(['2 · 1 · –']);
    expect(cells(md, '4.5 one label')).toEqual(['yes (1 of 5) · no (0 of 4) · –']);
    expect(cells(md, '4.6 top L1 style')).toEqual(['layered (Δ0.006) · microkernel (not enough evidence) · –']);
    expect(cells(md, '4.8 nodes')).toEqual(['3 · – · –']);
  });

  it('marks every figure that rests on draft gold, and names the runs and replayed calls under the table', () => {
    const clarify = { issues: [{ requirementIds: ['F1'], question: 'Who may read it?' }] };
    const gold = { draft: true, mustRaise: [{ id: 'G1', requirementId: 'F1', questionPattern: 'who' }, { id: 'G2', requirementId: 'F2', questionPattern: 'who' }], alreadyInInput: [] };
    const runs = [run('a-1', [], { clarify }), run('a-2', [], { clarify: { issues: [] }, cachedRaw: ['1-clarify/raw.json'] })];
    const draft = toMarkdown('shop', [column(group('A', { input: 4, output: 20 }), runs, gold)]);
    expect(cells(draft, '4.2 questions to')).toEqual(['1 · 0']);
    expect(cells(draft, '4.2 gold: must-raise')).toEqual(['1/2 · 0/2 (draft gold)']);
    expect(cells(draft, '4.2 gold: questions')).toEqual(['0 · 0 (draft gold)']);
    expect(draft).toContain('not confirmed');
    expect(draft).toContain('- A: `a-1`, `a-2`; USD 4 / 20 per million');
    expect(draft).toContain('`a-2` 1');
    const confirmed = toMarkdown('shop', [column(group('A'), runs, { ...gold, draft: false })]);
    expect(cells(confirmed, '4.2 gold: must-raise')).toEqual(['1/2 · 0/2']);
    expect(confirmed).not.toContain('draft');
    expect(cells(toMarkdown('shop', [column(group('A'), runs, null)]), '4.2 gold: must-raise')).toEqual(['no gold']);
  });
});
