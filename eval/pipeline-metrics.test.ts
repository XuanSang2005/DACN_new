import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MemoryRunStore } from '../src/store/memory-run-store.js';
import { runOf } from '../src/store/run-store.js';
import {
  callMetrics, clarifyGold, costMetrics, counts, coverageMetrics, deploymentMetrics, integrationMetrics, loopMetrics, modelMetrics, type PipelineArtefacts, pipelineMetrics,
  quantumMetrics, questionMetrics, requirementMetrics, styleMetrics,
} from './pipeline-metrics.js';
import { load, toTable } from './pipeline-report.js';

const input = {
  functional_requirements: [
    { id: 'R1', acceptance_criteria: ['a', 'b'] },
    { id: 'R2', acceptance_criteria: ['c'] },
  ],
  non_functional_requirements: [{ id: 'N1', acceptance_criteria: ['d'] }],
  constraints: [{ id: 'K1' }],
};

const ac = (requirementId: string, criterionIndex: number, status: string, componentIds: string[]) =>
  ({ target: { requirementId, criterionIndex }, status, componentIds });

describe('pipeline metrics', () => {
  it('counts requirements and acceptance criteria', () => {
    expect(requirementMetrics(input)).toEqual({ fr: 2, nfr: 1, constraints: 1, acceptanceCriteria: 4 });
    expect(requirementMetrics(null)).toBeNull();
  });

  it('counts questions and checks them against the gold patterns', () => {
    const clarify = {
      issues: [
        { requirementIds: ['R2'], question: 'Ai được phép hủy lịch?', options: ['a', 'b', 'c'], recommended: 0, neededBy: 'component_modelling' },
        { requirementIds: ['R3'], question: 'Có 50 người dùng đồng thời không?', options: [], recommended: null, neededBy: 'later' },
        { requirementIds: ['R1'], question: null, neededBy: 'component_modelling' },
      ],
    };
    const gold = {
      draft: false,
      mustRaise: [{ id: 'G1', requirementId: 'R2', questionPattern: 'ai.*hủy' }, { id: 'G2', requirementId: 'R1', questionPattern: 'ai.*hủy' }],
      alreadyInInput: [{ id: 'N1', requirementId: 'R3', questionPattern: '50' }],
    };
    expect(questionMetrics(clarify, gold)).toEqual({
      issues: 3, questions: 2, neededBy: { component_modelling: 1, later: 1 }, withThreeOptions: 1,
      gold: { draft: false, mustRaiseHit: 1, mustRaise: 2, missed: ['G2'], alreadyInInputAsked: 1 },
    });
    expect(questionMetrics(clarify, { ...gold, draft: true })?.gold?.draft).toBe(true);
    expect(questionMetrics(clarify)?.gold).toBeNull();
  });

  it('knows a draft gold file from a confirmed one, and one without expectations on the questions', () => {
    const item = { id: 'G1', requirementId: 'R1', questionPattern: 'x' };
    expect(clarifyGold({ mustRaise: [item] })).toEqual({ draft: false, mustRaise: [item], alreadyInInput: [] });
    expect(clarifyGold({ status: 'draft', mustRaise: [item], alreadyInInput: [item] })).toEqual({ draft: true, mustRaise: [item], alreadyInInput: [item] });
    expect(clarifyGold({ minIssues: 5 })).toBeNull();
    expect(clarifyGold(null)).toBeNull();
  });

  it('measures coverage of acceptance criteria and of whole requirements against the input', () => {
    const mapping = {
      mappings: [
        { target: { requirementId: 'R1', criterionIndex: null }, status: 'covered', componentIds: ['C1'] },
        ac('R1', 0, 'covered', ['C1']), ac('R1', 1, 'partial', ['C2']), ac('R2', 0, 'not_covered', []),
      ],
    };
    expect(coverageMetrics(mapping, input)).toEqual({
      criteria: { targets: 4, covered: 1, partial: 1, systemWide: 0, mapped: 2, coveredShare: 0.25, mappedShare: 0.5 },
      requirements: { targets: 4, covered: 1, partial: 0, systemWide: 0, mapped: 1, coveredShare: 0.25, mappedShare: 0.25 },
    });
  });

  it('finds relationships without a source requirement and the unknown share', () => {
    const model = {
      revision: 1, stopped: 'no_issues', openIssueIds: ['S1'], openQuestions: [{}, {}],
      components: [
        { kind: 'component', responsibilities: [{ basis: 'explicit' }, { basis: 'unknown' }] },
        { kind: 'external_system', responsibilities: [] },
      ],
      relationships: [
        { sourceRequirementIds: ['R1'], basis: 'explicit', mode: 'sync' },
        { sourceRequirementIds: [], basis: 'inferred', mode: 'async' },
      ],
    };
    expect(modelMetrics(model)).toMatchObject({
      components: 1, externalSystems: 1, responsibilities: 2, relationships: 2, unsupportedRelationships: 1, unsupportedShare: 0.5,
      unknownShare: 0.25, modes: { sync: 1, async: 1 }, revision: 1, stopped: 'no_issues', openIssues: 1, openQuestions: 2,
    });
  });

  it('finds the largest component and the dependency cycles, both among the internal components', () => {
    const component = (id: string, responsibilities: number, kind = 'component') => ({ id, name: `Name ${id}`, kind, responsibilities: Array.from({ length: responsibilities }, () => ({})) });
    const edge = ([from, to]: string[]) => ({ from, to });
    const components = [component('C1', 2), component('C2', 3), component('C3', 1), component('C4', 1), component('C5', 1), component('X1', 9, 'external_system')];
    expect(modelMetrics({ components, relationships: [['C1', 'C2'], ['C2', 'C1'], ['C3', 'C4'], ['C4', 'C5'], ['C5', 'C3'], ['C1', 'C3']].map(edge) })).toMatchObject({
      largestComponent: { name: 'Name C2', responsibilities: 3 }, cycles: [3, 2],
    });
    // A way back through an external system is not a cycle of the model.
    expect(modelMetrics({ components, relationships: [['C1', 'X1'], ['X1', 'C1'], ['C1', 'C2']].map(edge) })?.cycles).toEqual([]);
    expect(modelMetrics({ components: [], relationships: [] })).toMatchObject({ largestComponent: null, cycles: [] });
  });

  it('counts the issues step 7 was given in each pass and those left open', () => {
    const pass = (n: number) => ({ issues: Array.from({ length: n }, (_, i) => ({ id: `CN${i + 1}` })) });
    expect(loopMetrics([pass(20), pass(11), null], { revision: 2, stopped: 'limit', openIssueIds: ['CN1', 'S2'] })).toEqual({ issuesPerPass: [20, 11], open: 2, openCycles: 0 });
    // Settled: the last pass changed nothing, so it looked at the final revision.
    expect(loopMetrics([pass(5), pass(1)], { revision: 1, stopped: 'settled', openIssueIds: [] })).toEqual({ issuesPerPass: [5, 1], open: 0, openCycles: 0 });
    // No pass runs on the final revision after no_issues or limit: this one is left from an earlier build of the run.
    expect(loopMetrics([pass(8), pass(3)], { revision: 1, stopped: 'no_issues', openIssueIds: [] })).toEqual({ issuesPerPass: [8], open: 0, openCycles: 0 });
    expect(loopMetrics([null], { revision: 0, stopped: 'no_issues', openIssueIds: [] })).toEqual({ issuesPerPass: [], open: 0, openCycles: 0 });
    // Settled by an earlier pass: no pass ran on revision 1, and the output there, which made a revision 2, is an older build's.
    expect(loopMetrics([pass(5), { ...pass(9), model: { revision: 2 } }], { revision: 1, stopped: 'settled', openIssueIds: [] })).toEqual({ issuesPerPass: [5], open: 0, openCycles: 0 });
    // Cycles are issues only since ADR 0015, so they are counted apart.
    const cyclic = { issues: [{ id: 'CN1', source: 'concern' }, { id: 'CY1', source: 'cycle' }], model: { revision: 1 } };
    expect(loopMetrics([cyclic, null], { revision: 1, stopped: 'limit', openIssueIds: ['S2', 'CY1', 'CY2'] })).toEqual({ issuesPerPass: [1], open: 1, openCycles: 2 });
    // A model stored before the loop existed says nothing about it.
    expect(loopMetrics([null, null], { revision: 1 })).toBeNull();
    expect(loopMetrics([], null)).toBeNull();
  });

  it('a run whose reviewer made the last revision: the loop is counted as it was, the mapping is that of the last revision', async () => {
    const run = runOf(new MemoryRunStore(), 'clinic', 'r1');
    await run.ensure();
    const output = (mark: string, revision: number, issues: { id: string; source: string }[]) => ({ model: { revision }, mapping: { mappings: [], mark }, issues, changes: [], questions: [] });
    const concern = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `CN${i + 1}`, source: 'concern' }));
    await run.writeJson('model.json', { revision: 2, stopped: 'reviewer', openIssueIds: ['CN1'], components: [], relationships: [] });
    await run.writeJson('7-restructure/rev-0/output.json', output('pass 0', 1, concern(5)));
    await run.writeJson('7-restructure/rev-1/output.json', output('pass 1', 1, concern(2)));
    await run.writeJson('9-review/revision-2/output.json', output('reviewer', 2, [{ id: 'SA1', source: 'reviewer' }]));
    const artefacts = await load(run);
    expect(artefacts.finalMapping).toMatchObject({ mark: 'reviewer' });
    expect(artefacts.passes.map((p) => p?.mapping.mark)).toEqual(['pass 0', 'pass 1', undefined]);
    expect(loopMetrics(artefacts.passes, artefacts.model)).toEqual({ issuesPerPass: [5, 2], open: 1, openCycles: 0 });
  });

  it('reads the 4.5 round: frontier, LLM partitions, guard caps, confirmed selection', () => {
    const m = quantumMetrics({
      rounds: 1,
      proposal: { components: [{}, {}, {}], edges: [{}], stores: [] },
      analysis: { search: { status: 'COMPLETE' }, feasibleCount: 4, frontier: [{}, {}] },
      options: {
        leader: { k: 2 },
        partitions: { summary: { llmProposed: 3, llmValid: 2, agreements: ['X'], llmAgreesWithLeader: true } },
        count: { record: { proposals: [{ llmCount: 4, guardedCount: 3 }, { llmCount: 2, guardedCount: 2 }] } },
      },
      selection: { k: 2, option: 'A', guardStatus: 'PASSED' },
    });
    expect(m).toMatchObject({
      components: 3, edges: 1, stores: 0, searchStatus: 'COMPLETE', feasible: 4, frontier: 2,
      llmPartitions: { proposed: 3, valid: 2, agreeing: 1, agreesWithLeader: true }, countProposals: [4, 2], guardCapped: 1,
      confirmed: { k: 2, option: 'A', guard: 'PASSED' }, labelSensitivity: null,
    });
  });

  it('reads whether one label decides the number of quanta; null when the round did not check it', () => {
    const round = (options: object) => quantumMetrics({ rounds: 1, proposal: {}, analysis: null, selection: null, options })?.labelSensitivity;
    const change = { componentId: 'C4', characteristic: 'Performance efficiency', labelIds: ['CH12'], k: 1 };
    expect(round({ labelSensitivity: { checked: 5, changes: [change] } })).toEqual({ checked: 5, changes: [change] });
    expect(round({ labelSensitivity: { checked: 5, changes: [] } })).toEqual({ checked: 5, changes: [] });
    expect(round({ labelSensitivity: null })).toBeNull();
    expect(round({})).toBeNull();
  });

  it('summarises 4.6, 4.7 and 4.8', () => {
    expect(styleMetrics({ output: { state: 'RECOMMENDED', bundles: [{ l1: 'modular_monolith', b: 0.75 }, { l1: 'layered', b: 0.5 }], cards: [{ required: true }, { required: false }] }, decisions: [{ decision: 'HUMAN_APPROVED', l1: 'modular_monolith' }] }))
      .toEqual({ state: 'RECOMMENDED', top: 'modular_monolith', lead: 0.25, requiredCards: 1, decision: { decision: 'HUMAN_APPROVED', l1: 'modular_monolith' } });
    expect(styleMetrics({ output: { state: 'RECOMMENDED', bundles: [{ l1: 'layered', b: 0.5 }] }, decisions: null })?.lead).toBeNull();
    expect(integrationMetrics({
      output: { connectors: [{ kind: 'call' }], reflexion: { convergent: ['a', 'b'], divergent: [], absent: ['c'] }, obligations: [{ status: 'assigned' }, { status: 'deployment' }, { status: 'unknown' }, { status: 'unassigned' }], provisional: false },
      findings: [{ family: 'quality', severity: 'warning' }, { family: 'quality', severity: 'info' }, { family: 'reflexion', severity: 'warning' }],
      decisions: [{ decision: 'HUMAN_APPROVED', provisional: true }],
    })).toMatchObject({
      connectors: 1, findingsByFamily: { quality: 2, reflexion: 1 }, reflexion: { convergent: 2, divergent: 0, absent: 1 }, obligations: 4, obligationCoverage: 0.5,
      decision: { decision: 'HUMAN_APPROVED', provisional: true },
    });
    expect(deploymentMetrics({
      state: { facts: [{ kind: 'runtime', basis: 'explicit' }, { kind: 'none', basis: 'unknown' }] },
      model: { nodes: [{ kind: 'container', basis: 'explicit' }, { kind: 'container', basis: 'inferred' }], artifacts: [{}], deployments: [{ basis: 'inferred' }], paths: [] },
      findings: [{ severity: 'warning', ruleId: 'STEP14-X' }],
      decisions: { decisions: [{ decision: 'HUMAN_APPROVED', provisional: false }] },
    })).toMatchObject({
      facts: 2, factKinds: { runtime: 1, none: 1 }, nodes: 2, artifacts: 1, paths: 0, findingsByRule: { 'warning:STEP14-X': 1 }, explicitNodes: 0.5, explicitDeployments: 0,
    });
    expect(deploymentMetrics({ state: null, model: null, findings: null, decisions: null })).toBeNull();
  });

  it('adds up cost per stage, with replayed calls', () => {
    const cost = costMetrics({
      summary: { rows: [
        { step: '1-clarify', calls: 1, prompt: 100, completion: 50, ms: 2000 },
        { step: '5-interactions@rev0', calls: 3, prompt: 300, completion: 30, ms: 3000 },
        { step: '8-render', calls: 0, prompt: 0, completion: 0, ms: 0 },
      ] },
      cachedRaw: ['5-interactions/rev-0/relationships/raw.json'],
      quantum: { rounds: 1, proposal: null, analysis: null, selection: null, options: { partitions: { usage: [{ attempts: 1, cached: true, usage: { promptTokens: 10, completionTokens: 5 }, latencyMs: 1000 }] }, count: null } },
      deployment: { state: { usage: { attempts: 2, cached: false, usage: { promptTokens: 20, completionTokens: 10 }, latencyMs: 4000 } }, model: null, findings: null, decisions: null },
    });
    expect(cost['4.2']).toEqual({ calls: 1, cached: 0, tokens: 150, seconds: 2 });
    expect(cost['4.3']).toEqual({ calls: 3, cached: 1, tokens: 330, seconds: 3 });
    expect(cost['4.5']).toEqual({ calls: 1, cached: 1, tokens: 15, seconds: 1 });
    expect(cost['4.8']).toEqual({ calls: 2, cached: 0, tokens: 30, seconds: 4 });
    expect(cost.total).toEqual({ calls: 7, cached: 2, tokens: 525, seconds: 10 });
  });

  it('adds up every HTTP call of a run from its attempts.jsonl texts', () => {
    const line = (value: object) => `${JSON.stringify(value)}\n`;
    expect(callMetrics([
      line({ attempt: 1, ms: 1500, promptTokens: null, completionTokens: null, error: 'LLM-HTTP-ERROR' }) + line({ attempt: 2, ms: 2500, promptTokens: 100, completionTokens: 40, error: null }),
      // Cut short by a crash: the line is left out.
      `${line({ attempt: 1, ms: 1000, promptTokens: 10, completionTokens: 5, error: null })}{"attempt":1,"ms"`,
    ])).toEqual({ calls: 3, retries: 1, promptTokens: 110, completionTokens: 45, seconds: 5 });
    expect(callMetrics([])).toEqual({ calls: 0, retries: 0, promptTokens: 0, completionTokens: 0, seconds: 0 });
  });

  it('builds a table with one column per run, also for a run that stopped early', () => {
    const empty: PipelineArtefacts = {
      caseName: 'x', runId: 'r1', summary: null, input, clarify: null, workflows: { data: [{ policy: 'keep_shared' }, {}] }, mapping: null, finalMapping: null, model: null, passes: [], attempts: [],
      reviews: null, quantum: { rounds: 0, proposal: null, analysis: null, options: null, selection: null }, style: { output: null, decisions: null },
      integration: { output: null, findings: null, decisions: null }, deployment: { state: null, model: null, findings: null, decisions: null },
      carry: { outcomes: [{ stage: '4.5', ok: false, note: 'refused' }] }, cachedRaw: [],
    };
    const m = pipelineMetrics(empty);
    expect(m.dataPolicy).toEqual({ keep_shared: 1, unknown: 1 });
    const table = toTable([m, { ...m, caseName: 'y' }]);
    expect(table.split('\n')[0]).toBe('| | `x` | `y` |');
    expect(table).toContain('| Stages refused | 4.5 | 4.5 |');
    expect(counts([])).toEqual({});
  });

  it('shows the new measures in the table, and marks a figure that rests on draft gold', () => {
    const artefacts: PipelineArtefacts = {
      caseName: 'x', runId: 'r1', summary: null, input, clarify: { issues: [{ requirementIds: ['R1'], question: 'Who may read it?' }] }, workflows: null, mapping: null, finalMapping: null,
      model: {
        revision: 1, stopped: 'limit', openIssueIds: ['CN1'],
        components: [{ id: 'C1', name: 'Booking', kind: 'component', responsibilities: [{}, {}] }, { id: 'C2', name: 'Records', kind: 'component', responsibilities: [{}] }],
        relationships: [{ from: 'C1', to: 'C2' }, { from: 'C2', to: 'C1' }],
      },
      passes: [{ issues: [{ id: 'CN1' }, { id: 'S1' }] }, null], attempts: ['{"attempt":1,"ms":1000,"promptTokens":4000,"completionTokens":1000}\n'], reviews: null,
      quantum: { rounds: 1, proposal: {}, analysis: null, options: { labelSensitivity: { checked: 5, changes: [{ componentId: 'C1' }] } }, selection: null },
      style: { output: { state: 'RECOMMENDED', bundles: [{ l1: 'layered', b: 0.5055012224938875 }, { l1: 'pipeline', b: 0.5 }] }, decisions: null },
      integration: { output: null, findings: null, decisions: null }, deployment: { state: null, model: null, findings: null, decisions: null }, carry: null, cachedRaw: [],
    };
    const gold = { draft: true, mustRaise: [{ id: 'G1', requirementId: 'R1', questionPattern: 'who' }], alreadyInInput: [] };
    const table = toTable([pipelineMetrics(artefacts, gold)]);
    expect(table).toContain('| 1/1 · 0 (draft gold) |');
    expect(toTable([pipelineMetrics(artefacts, { ...gold, draft: false })])).toContain('| 1/1 · 0 |');
    expect(table).toContain('| 2 (Booking) |');
    expect(table).toMatch(/\| Dependency cycles[^|]*\| 2 \|/);
    expect(table).toContain('| 2 → 1 |');
    expect(table).toContain('| yes (1 of 5) |');
    expect(table).toContain('| RECOMMENDED · layered (Δ0.006) · 0 |');
    expect(table).toContain('| 4k · 1k |');
  });
});

describe('gold files of step 1', () => {
  const readJson = (path: string): any => JSON.parse(readFileSync(new URL(`../cases/${path}`, import.meta.url), 'utf8'));
  const goldFile = (caseName: string) => clarifyGold(readJson(`${caseName}/gold/1-clarify.json`))!;

  it('cite requirements of their input, quote it word for word, compile, and say when they are a draft', () => {
    for (const caseName of ['clinic', 'mama-crm', 'biking2']) {
      const file = readJson(`${caseName}/gold/1-clarify.json`);
      const input = readJson(`${caseName}/input.json`);
      const requirements: { id: string; text: string }[] = [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints];
      const words = [input.context, ...input.actors, ...requirements.map((r) => r.text)].join('\n');
      const items: { id: string; requirementId: string; description: string; questionPattern: string }[] = [...file.mustRaise, ...file.alreadyInInput];
      for (const item of items) {
        const name = `${caseName} ${item.id}`;
        expect(requirements.map((r) => r.id), name).toContain(item.requirementId);
        expect([...item.description.matchAll(/"([^"]+)"/g)].map((m) => m[1]!).filter((quote) => !words.includes(quote)), name).toEqual([]);
        expect(() => new RegExp(item.questionPattern, 'iu'), name).not.toThrow();
      }
      expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    }
    expect(['clinic', 'mama-crm', 'biking2'].map((c) => goldFile(c).draft)).toEqual([false, true, true]);
  });

  // Questions the stored runs asked (27/12/2026 and before): for each draft item, ones that ask it and near misses on the same requirement.
  const ASKED: Record<string, Record<string, { asks: string[]; not: string[] }>> = {
    biking2: {
      G1: { asks: ['Which minimum code coverage is binding for the automated tests?', 'Which minimum code coverage applies?'], not: [] },
      G2: {
        asks: ["Which data may be read without the biker's write permission?", 'Which data may be read by visitors other than the biker?', 'Who may view the mileage charts, tracks and images?', 'Who other than the biker may view the stored data?'],
        not: ['How do Training Center XML files reach the system?', 'Which operations must the API offer to clients?'],
      },
      G3: {
        asks: ["How does the system receive the biker's location for near-real-time tracking?", "What sends the biker's position to the system during tracking?", "Where does the biker's location data come from?", "How do the biker's location updates reach the system?"],
        not: ["Who may see the biker's recent location?", "How long may the system keep the biker's location data?", 'Which location data shall the system keep?', 'What does "optionally" mean for near-real-time tracking?'],
      },
      G4: {
        asks: ["Who may see the biker's recent location when tracking is used?", "Which data may be read without the biker's write permission?"],
        not: ["What provides the biker's location to the system?", "How much of the biker's location data shall the system keep?", 'Must near-real-time tracking be included in the solution that is designed now?'],
      },
      G5: {
        asks: ['How is an image associated with a biking activity?', 'How shall images be related to biking activities?', 'How is it determined which images belong to a biking activity?'],
        not: ['Which images are shown together with biking activities?', 'Who may view the mileage charts, stored tracks, activities and gallery pictures within the application?'],
      },
      N1: { asks: ['May more than one user change the data?'], not: ["Which data may be read without the biker's write permission?", 'Who may view the mileage charts, tracks and images?'] },
    },
    'mama-crm': {
      G1: {
        asks: ['When are the archived incoming files deleted relative to campaign closure?', 'Which rule prevails when client data due for deletion is still contained in evidence within its audit period?', 'Is a campaign considered closed only after its audit retention period has expired, or must archived evidence survive campaign closure?'],
        not: ['Do deletion activities run automatically after the configured period or require explicit confirmation?', 'Must reports of chargeable activities be retained after the campaign data is deleted?', "What must the system do with a client's data when a revocation is accepted?"],
      },
      G2: {
        asks: ['How is archived evidence made accessible to an authorized auditor?', 'How does an authorized Auditor or Regulatory Authority obtain the archived campaign evidence?', 'Should auditors access the retained evidence themselves in the system, or does InDAC staff hand the evidence over to them?'],
        not: ['How does campaign closure deletion relate to the audit period of archived incoming files?', 'Which rule applies to archived incoming files when a campaign is completed or terminated before its audit period has expired?'],
      },
      G3: {
        asks: ['What shall the reports of activities with financial consequences contain?', 'What must the reports of charge-causing activities contain?'],
        not: ['What must a report of charge-causing campaign activities provide to count as reliable and trustworthy?', 'What evidence must a chargeable-activity report contain so that mandators and partners accept it as reliable?', 'How do Mandators and Partners obtain their campaign status reports and financial activity reports?', 'Who may receive campaign status reports?'],
      },
      G4: {
        asks: ['Who or what marks campaign results as final after evaluation?', 'Who decides that campaign results are marked final?', 'Are campaign results marked final automatically by configured rules, or must an administrator approve them?'],
        not: ['How are preliminary results that fail evaluation to be resolved?'],
      },
      G5: {
        asks: ['What must the system do with scanned documents and images to count them as fully processed?', 'What must the system do with the content of scanned documents and image files?', 'What does full processing of a scanned document include?', "Which processing steps are included in 'fully process' for the 250,000-document and 100,000-record targets?"],
        not: ['To what scope do the processing targets for scanned documents and CSV records apply?', 'How many campaigns must be able to run concurrently at the stated throughput targets?'],
      },
      N1: { asks: ['Shall the system issue invoices for the charges of a campaign?'], not: ['What must the reports of charge-causing activities contain?', 'Will any campaign process payment card data through the system?'] },
    },
  };

  it('match the questions that ask an item, and not the near misses', () => {
    for (const [caseName, items] of Object.entries(ASKED)) {
      const gold = goldFile(caseName);
      const all = [...gold.mustRaise, ...gold.alreadyInInput];
      expect(all.map((i) => i.id)).toEqual(Object.keys(items));
      for (const item of all) {
        const pattern = new RegExp(item.questionPattern, 'iu');
        const { asks, not } = items[item.id]!;
        expect(asks.filter((q) => !pattern.test(q)), `${caseName} ${item.id} misses`).toEqual([]);
        expect(not.filter((q) => pattern.test(q)), `${caseName} ${item.id} catches`).toEqual([]);
      }
    }
  });
});
