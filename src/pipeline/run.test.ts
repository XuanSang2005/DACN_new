import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CharacteristicsOutput } from '../contracts/characteristics.js';
import type { ClarificationRecord } from '../contracts/clarification.js';
import { ComponentsOutput } from '../contracts/components.js';
import { InteractionsOutput } from '../contracts/interactions.js';
import { MappingOutput } from '../contracts/mapping.js';
import { WorkflowAnalysis } from '../contracts/workflows.js';
import { loadConfigFromProcess, type LlmConfig } from '../llm/config.js';
import { clarify } from '../steps/1-clarify/step.js';
import { analyseWorkflows } from '../steps/2-workflows/step.js';
import { identifyComponents } from '../steps/3-components/step.js';
import { mapRequirements } from '../steps/4-mapping/step.js';
import { renderModel } from '../steps/8-render/step.js';
import { MemoryRunStore } from '../store/memory-run-store.js';
import { runOf, type RunHandle } from '../store/run-store.js';
import { Scratch } from '../store/scratch.js';
import { drawnSummary } from './draw.js';
import { refine } from './refine.js';
import { runCase, type RunCaseOptions } from './run.js';

// What run.ts itself does: what a run needs to start, and which output goes where. The steps that call the LLM, the loop and the
// renderer are stand-ins, and so are the settings: no test reads `.env`.
vi.mock('../llm/config.js', async (original) => ({ ...(await original<typeof import('../llm/config.js')>()), loadConfigFromProcess: vi.fn() }));
vi.mock('../steps/1-clarify/step.js');
vi.mock('../steps/2-workflows/step.js');
vi.mock('../steps/3-components/step.js');
vi.mock('../steps/4-mapping/step.js');
vi.mock('./refine.js');
vi.mock('../steps/8-render/step.js');

const ROOT = new URL('../../', import.meta.url);
const gold = (step: string): any => JSON.parse(readFileSync(new URL(`cases/clinic/gold/${step}.json`, ROOT), 'utf8'));
const { components } = ComponentsOutput.parse(gold('3-components').output);
const { relationships } = InteractionsOutput.parse(gold('5-interactions').output);
const mapping = MappingOutput.parse(gold('4-mapping').output);
const characteristics = CharacteristicsOutput.parse(gold('6-characteristics').output).characteristics;

const drawn = (relationshipIds: string[], foldedRelationshipIds: string[]) => ({ componentIds: ['C1', 'C2', 'C3'], relationshipIds, foldedRelationshipIds });
const step = { ok: true, findings: [], calls: 1, latencyMs: 1, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, reasoningTokens: null, cachedTokens: null } };
const issue: ClarificationRecord = { id: 'I1', kind: 'business_gap', requirementIds: ['R1'], summary: 's', affects: 'a', question: 'Who may book?', options: ['x', 'y', 'z'], recommended: 0, neededBy: 'component_modelling', raisedBy: '1-clarify', status: 'open', answer: null };
const loop = { stopped: 'settled' as const, model: { revision: 2, components, relationships }, mapping, openIssueIds: [], questions: [], characteristics, runs: [] };
const STEPS = [clarify, analyseWorkflows, identifyComponents, mapRequirements, refine, renderModel];

/** Runs a phase of clinic on an in-memory store; `before` prepares the run. `said`: what went to stderr, call by call. */
async function start(options: Partial<RunCaseOptions> = {}, before: (run: RunHandle) => Promise<void> = async () => {}) {
  const run = runOf(new MemoryRunStore(), options.caseName ?? 'clinic', 'r1');
  await before(run);
  const scratch = new Scratch(run);
  vi.mocked(console.error).mockClear();
  try {
    const code = await runCase({ caseName: 'clinic', phase: 'all', useCache: false, root: ROOT, ...options }, run, scratch);
    return { run, code, said: vi.mocked(console.error).mock.calls.map((args) => args.join(' ')) };
  } finally {
    scratch.dispose();
  }
}

beforeEach(() => {
  for (const name of ['log', 'table', 'error'] as const) vi.spyOn(console, name).mockImplementation(() => {});
  for (const mock of STEPS) vi.mocked(mock as () => unknown).mockReset();
  vi.mocked(loadConfigFromProcess).mockReset().mockReturnValue({ reasoningEffort: null } as LlmConfig);
  vi.mocked(clarify).mockResolvedValue({ ...step, attempts: 1, issues: [issue] } as never);
  vi.mocked(analyseWorkflows).mockResolvedValue({ ...step, output: WorkflowAnalysis.parse(gold('2-workflows').analysis) } as never);
  vi.mocked(identifyComponents).mockResolvedValue({ ...step, output: { components } } as never);
  vi.mocked(mapRequirements).mockResolvedValue({ ...step, output: mapping } as never);
  vi.mocked(refine).mockResolvedValue(loop);
  vi.mocked(renderModel).mockResolvedValue({ ok: true, displayed: drawn(['REL1'], ['REL2', 'REL3']), findings: [] });
});
afterEach(() => vi.restoreAllMocks());

describe('drawnSummary', () => {
  it('says how many of the dependencies have a line, and how many are folded into the component they lead to', () => {
    expect(drawnSummary(drawn(['REL1', 'REL2', 'REL3'], ['REL4', 'REL5', 'REL6', 'REL7']), 7)).toBe('3 comps, 3 of 7 rel drawn, 4 folded');
    expect(drawnSummary(drawn(['REL1', 'REL2'], []), 2)).toBe('3 comps, 2 rel drawn');
    // One that step 8 dropped with a finding is neither drawn nor folded.
    expect(drawnSummary(drawn(['REL1'], []), 2)).toBe('3 comps, 1 of 2 rel drawn');
    expect(drawnSummary(drawn([], []), 0)).toBe('3 comps, 0 rel drawn');
  });
});

describe('runCase', () => {
  it('puts the questions of steps 1, 7 and 6 on the model, and draws it with their number and its revision', async () => {
    const raised = { issueId: 'CN1', issueText: 'gap', question: 'What then?', componentIds: ['C2'], requirementIds: ['R4'] };
    // CH1 asks something else about R1 than I1 does; CH2 asks what step 7 asked.
    const asking = characteristics.map((c) => (c.id === 'CH1' ? { ...c, question: 'How fast?' } : c.id === 'CH2' ? { ...c, question: raised.question } : c));
    vi.mocked(refine).mockResolvedValue({ ...loop, questions: [raised], characteristics: asking });
    const { run, code } = await start();
    expect(code).toBe(0);
    const model = (await run.json('model.json'))!;
    expect(model.openQuestions.map((q: any) => [q.id, q.assumedAnswer, q.componentIds, q.requirementIds])).toEqual([
      ['I1', 'x', ['C1'], ['R1']],
      ['RQ1', null, ['C2'], ['R4']],
      ['CH1', null, ['C1'], ['R1', 'R2']],
    ]);
    expect(model.questions).toEqual([raised]);
    expect(vi.mocked(renderModel).mock.calls[0]![1]).toMatchObject({ revision: 2, openQuestions: 3 });
    const rows = (await run.summary())!.rows as { step: string; summary: string }[];
    expect(rows.at(-1)).toMatchObject({ step: '8-render', summary: '3 comps, 1 of 3 rel drawn, 2 folded' });
  });

  it.each([['high', 'high'], ['none', 'none'], [null, 'low']] as const)('LLM_REASONING_EFFORT %s: steps 1 to 7 get %s, and the summary says so', async (configured, used) => {
    vi.mocked(loadConfigFromProcess).mockReturnValue({ reasoningEffort: configured } as LlmConfig);
    const { run, code } = await start();
    expect(code).toBe(0);
    const given = [vi.mocked(clarify).mock.calls[0]![1], vi.mocked(analyseWorkflows).mock.calls[0]![1], vi.mocked(identifyComponents).mock.calls[0]![2], vi.mocked(mapRequirements).mock.calls[0]![3], vi.mocked(refine).mock.calls[0]![4]];
    expect(given.map((o) => (o as { reasoningEffort?: string }).reasoningEffort)).toEqual(Array(5).fill(used));
    expect(await run.summary()).toMatchObject({ status: 'done', reasoningEffort: used });
  });
});

describe('runCase refuses to start', () => {
  /** A repository root with these files under cases/shop/. */
  function rootWith(files: Record<string, string>): URL {
    const dir = mkdtempSync(join(tmpdir(), 'run-root-'));
    mkdirSync(join(dir, 'cases', 'shop'), { recursive: true });
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, 'cases', 'shop', name), body);
    return pathToFileURL(`${dir}/`);
  }
  const input = readFileSync(new URL('cases/clinic/input.json', ROOT), 'utf8');
  const answersFile = (body: string) => {
    const file = join(mkdtempSync(join(tmpdir(), 'run-answers-')), 'mine.json');
    writeFileSync(file, body);
    return file;
  };
  /** One line, a non-zero code, and nothing of the run: no row left `running`, no artefact, no step. */
  async function refused(result: Awaited<ReturnType<typeof start>>, ...parts: string[]) {
    expect(result.code).toBeGreaterThan(0);
    expect(result.said).toHaveLength(1);
    expect(result.said[0]).not.toContain('\n');
    for (const part of parts) expect(result.said[0]).toContain(part);
    expect(await result.run.exists()).toBe(false);
    for (const mock of STEPS) expect(mock).not.toHaveBeenCalled();
  }

  it('an unknown case', async () => {
    await refused(await start({ caseName: 'nowhere' }), 'nowhere', 'cases/nowhere/input.json');
  });

  it('an input.json that cannot be read or is not JSON', async () => {
    // The parser quotes the text around the fault, line breaks included.
    await refused(await start({ caseName: 'shop', root: rootWith({ 'input.json': '{\n  "title": oops\n}' }) }), 'cases/shop/input.json', 'not valid JSON');
    const root = rootWith({});
    mkdirSync(new URL('cases/shop/input.json', root));
    await refused(await start({ caseName: 'shop', root }), 'cases/shop/input.json');
  });

  it('answers that are missing, broken or not answers', async () => {
    await refused(await start({ answersFile: '/nowhere/answers.json' }), '/nowhere/answers.json');
    await refused(await start({ answersFile: answersFile('{') }), 'mine.json', 'not valid JSON');
    await refused(await start({ answersFile: answersFile('{ "answers": [{ "question": "Who?", "answer": "I." }] }') }), 'mine.json', 'answers/0/requirementIds');
    await refused(await start({ answersFile: answersFile('[]') }), 'mine.json', 'answers');
    await refused(await start({ caseName: 'shop', root: rootWith({ 'input.json': input, 'answers.json': 'x' }) }), 'cases/shop/answers.json', 'not valid JSON');
  });

  it('settings the LLM cannot be called with', async () => {
    vi.mocked(loadConfigFromProcess).mockImplementation(() => { throw new Error('Missing required environment variable(s): LLM_API_KEY.'); });
    await refused(await start(), 'LLM_API_KEY');
  });

  it('the build phase without the output of step 1, naming the phase that writes it', async () => {
    await refused(await start({ phase: 'build' }), 'clinic/r1', '--phase clarify');
  });

  it('a build phase with it goes on with its questions, and does not ask step 1 again', async () => {
    const { run, code } = await start({ phase: 'build' }, async (r) => {
      await r.ensure();
      await r.writeJson('1-clarify/output.json', { issues: [issue] });
      await r.writeSummary({ phase: 'clarify', status: 'done', rows: [{ step: '1-clarify', ok: true, summary: '1 issues, 1 questions' }] });
    });
    expect(code).toBe(0);
    expect(clarify).not.toHaveBeenCalled();
    expect((await run.json('model.json'))!.openQuestions.map((q: any) => q.id)).toEqual(['I1']);
    expect(((await run.summary())!.rows as { step: string }[]).map((r) => r.step)).toContain('1-clarify');
  });

  it('a build phase after a step 1 that failed: it left an empty list, not "no questions". The run stays as it was', async () => {
    const before = { phase: 'clarify', status: 'failed', rows: [{ step: '1-clarify', ok: false, summary: '0 issues, 0 questions' }] };
    const { run, code, said } = await start({ phase: 'build' }, async (r) => {
      await r.writeSummary(before);
      await r.writeJson('1-clarify/output.json', { issues: [], attempts: 1 });
    });
    expect(code).toBeGreaterThan(0);
    expect(said).toEqual([expect.stringContaining('--phase clarify')]);
    expect(await run.summary()).toEqual(before);
    for (const mock of STEPS) expect(mock).not.toHaveBeenCalled();
  });
});
