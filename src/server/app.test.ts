import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MemoryRunStore } from '../store/memory-run-store.js';
import { runOf } from '../store/run-store.js';
import { testServer, type FakeJobs, type Request } from './test-kit.js';

// The API on a temporary root with cases/clinic/input.json copied from the repo, runs written by
// hand into a store in memory, and a fake job runner instead of child processes. No LLM, no
// PlantUML, no database. Every request is made by one signed-in user, who owns the runs written here.

let server: ReturnType<typeof testServer>;
let root: string;
let jobs: FakeJobs;
let store: MemoryRunStore;
let cookie: string;
let userId: string;
/** Stores an artefact of a clinic run of the signed-in user as run-case would; 'summary.json' is the run's summary. */
const write = async (runId: string, path: string, value: unknown) => {
  await store.ensureRun('clinic', runId, userId);
  const run = runOf(store, 'clinic', runId);
  if (path === 'summary.json') await run.writeSummary(value as Record<string, unknown>);
  else if (typeof value === 'string') await run.writeText(path, value);
  else await run.writeJson(path, value);
};
const call = (path: string, init?: Request) => server.call(path, init, cookie);

const ISSUES = [
  { id: 'I1', kind: 'business_gap', requirementIds: ['R2'], summary: 's', affects: 'a', question: 'Ai được hủy lịch?', neededBy: 'component_modelling', raisedBy: '1-clarify', status: 'open', answer: null },
  { id: 'I2', kind: 'design_alternative', requirementIds: [], summary: 's', affects: 'a', question: null, neededBy: 'later', raisedBy: '1-clarify', status: 'open', answer: null },
];
const clarifiedRun = async (id: string) => {
  await write(id, '0-input/output.json', {});
  await write(id, '1-clarify/output.json', { issues: ISSUES });
  await write(id, '1-clarify/findings.json', [{ ruleId: 'STEP1-NO-SOURCE', severity: 'info', path: '/issues/1', message: 'm' }]);
  await write(id, 'summary.json', { phase: 'clarify', status: 'done', rows: [] });
};
const builtRun = async (id: string) => {
  await clarifiedRun(id);
  await write(id, 'summary.json', { phase: 'build', status: 'done', rows: [] });
  await write(id, 'model.json', { revision: 1, stopped: 'limit', openIssueIds: ['CN1'], components: [], relationships: [] });
  await write(id, 'diagram.svg', '<svg/>');
};

beforeEach(async () => {
  server = testServer();
  ({ root, jobs, store } = server);
  cookie = await server.signUp('ba@example.org');
  userId = (await (await call('/api/auth/me')).json()).user.id;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('server API', () => {
  it('lists cases and starts the clarify phase of a new run', async () => {
    const list = await (await call('/api/cases')).json();
    expect(list.cases).toEqual([expect.objectContaining({ name: 'clinic', runs: 0 })]);

    // Replays cached LLM responses unless asked for fresh calls.
    const res = await call('/api/cases/clinic/runs', { body: {} });
    expect(res.status).toBe(201);
    expect(jobs.started).toEqual([expect.objectContaining({ caseName: 'clinic', phase: 'clarify', useCache: true })]);

    // The run is visible before run-case has written anything into it.
    const { run } = await res.json();
    expect((await (await call(`/api/cases/clinic/runs/${run}`)).json()).state).toBe('running');
    expect((await (await call('/api/cases/clinic/runs')).json()).runs.map((r: { run: string }) => r.run)).toEqual([run]);

    const busy = await call('/api/cases/clinic/runs', { body: {} });
    expect(busy.status).toBe(409);
  });

  it('lists the history of a case: cost, model, cache and what each run produced', async () => {
    await clarifiedRun('r1');
    await builtRun('r2');
    await write('r2', 'summary.json', {
      phase: 'build', status: 'done', startedAt: '2026-11-29T10:00:00.000Z', finishedAt: '2026-11-29T10:07:00.000Z', useCache: false,
      rows: [{ calls: 2, prompt: 100, completion: 20, ms: 3000 }, { calls: 1, prompt: 50, completion: 5, ms: 1000 }, { step: '8-render' }],
    });
    await write('r2', '1-clarify/request.json', { body: { model: 'claude-opus-5-5' } });
    await write('r2', '1-clarify/raw.json', { status: 200, body: '{}' });
    await write('r2', 'model.json', {
      revision: 1, stopped: 'limit', openIssueIds: [],
      components: [{ id: 'C1' }, { id: 'C2' }], relationships: [{ id: 'REL1' }],
      openQuestions: [{ id: 'I1', assumedAnswer: 'x' }, { id: 'I2', assumedAnswer: null }],
    });
    const { runs } = await (await call('/api/cases/clinic/history')).json();
    expect(runs.map((r: { run: string }) => r.run)).toEqual(['r1', 'r2']); // r1 has no start time: it was created a moment ago
    const byId = Object.fromEntries(runs.map((r: { run: string }) => [r.run, r]));
    expect(byId.r2).toMatchObject({
      state: 'done', finishedAt: '2026-11-29T10:07:00.000Z', useCache: false, llmModel: 'claude-opus-5-5',
      cost: { calls: 3, tokens: 175, ms: 4000 }, result: { components: 2, relationships: 1, openQuestions: 2, assumed: 1 },
    });
    expect(byId.r1).toMatchObject({ state: 'awaiting_answers', result: null, llmModel: null, useCache: null, cost: { calls: 0, tokens: 0, ms: 0 } });
    expect((await call('/api/cases/nope/history')).status).toBe(404);
  });

  it('says that LLM replies were reused only when some were, and counts no cost for a run that called nobody', async () => {
    // A row counts the calls a step made to the wrapper, replayed or not; only the stored reply says where it came from.
    const rows = [{ calls: 0, prompt: 0, completion: 0, ms: 0 }, { calls: 1, prompt: 100, completion: 20, ms: 3000 }, { calls: 1, prompt: 100, completion: 20, ms: 3000 }];
    const shown = async (id: string, useCache: boolean, replies: (boolean | null)[]) => {
      await write(id, 'summary.json', { phase: 'build', status: 'done', useCache, rows });
      for (const [i, cached] of replies.entries()) await write(id, `${i + 1}-step/call/raw.json`, { status: 200, body: '{}', ...(cached ? { cached } : {}) });
      const { runs } = await (await call('/api/cases/clinic/history')).json();
      const run = runs.find((r: { run: string }) => r.run === id);
      return [run.useCache, run.cost];
    };
    const SPENT = { calls: 2, tokens: 240, ms: 6000 };
    // Allowed to reuse replies, but the case was new: every call reached the provider.
    expect(await shown('new-case', true, [null, null])).toEqual([false, SPENT]);
    expect(await shown('mixed', true, [true, null])).toEqual([true, SPENT]);
    expect(await shown('again', true, [true, true])).toEqual([true, { calls: 0, tokens: 0, ms: 0 }]);
    expect(await shown('fresh', false, [null, null])).toEqual([false, SPENT]);
    expect((await shown('nothing-yet', true, []))[0]).toBeNull();
    // The calls of the later stages are not the run's: here a 4.4 review of a run that was replayed.
    await write('again', '10-llm-review/rev-1/calls/x/iter-1/raw.json', { status: 200, body: '{}' });
    expect(await shown('again', true, [true, true])).toEqual([true, { calls: 0, tokens: 0, ms: 0 }]);
  });

  it('checks a candidate input and adds it as a new case once', async () => {
    const input = JSON.parse(readFileSync(join(root, 'cases/clinic/input.json'), 'utf8'));
    expect(await (await call('/api/check-input', { body: { input } })).json()).toEqual({ ok: true, findings: [] });
    expect((await (await call('/api/check-input', { body: { input: { title: 'x' } } })).json()).ok).toBe(false);
    for (const body of [{}, { inptu: input }, []]) {
      const missing = await call('/api/check-input', { body });
      expect(missing.status).toBe(400);
      expect(await missing.json()).toEqual({ error: 'Send the input JSON in the `input` field.', field: 'input' });
    }
    const notJson = await call('/api/check-input', { body: 'x', headers: { 'Content-Type': 'application/json' } });
    expect(notJson.status).toBe(400);

    const added = await call('/api/cases', { body: { name: 'clinic-2', input } });
    expect(added.status).toBe(201);
    expect(JSON.parse(readFileSync(join(root, 'cases/clinic-2/input.json'), 'utf8'))).toEqual(input);
    expect((await (await call('/api/cases')).json()).cases.map((x: { name: string }) => x.name).sort()).toEqual(['clinic', 'clinic-2']);

    expect((await call('/api/cases', { body: { name: 'clinic', input } })).status).toBe(409);
    expect((await call('/api/cases', { body: { name: '../x', input } })).status).toBe(400);
    const invalid = await call('/api/cases', { body: { name: 'broken', input: { title: 'x' } } });
    expect(invalid.status).toBe(422);
    expect((await invalid.json()).findings.length).toBeGreaterThan(0);
    expect(existsSync(join(root, 'cases/broken'))).toBe(false);
  });

  it('serves a JSON artefact of a run and nothing outside it', async () => {
    await builtRun('r2');
    await write('r2', '5-interactions/rev-1/output.json', { relationships: [] });
    const res = await call('/api/cases/clinic/runs/r2/files/5-interactions/rev-1/output.json');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ relationships: [] });
    expect((await call('/api/cases/clinic/runs/r2/files/nope/output.json')).status).toBe(404);
    expect((await call('/api/cases/clinic/runs/r2/files/..%2F..%2Finput.json')).status).toBe(400);
  });

  it('serves a text artefact as plain text, whatever is in it, to its owner only', async () => {
    await builtRun('r2');
    await write('r2', 'console.log', 'Error: x\n<script>alert(1)</script>\n');
    await write('r2', '1-clarify/attempts.jsonl', '{"attempt":1}\n');
    for (const [path, body] of [['console.log', 'Error: x\n<script>alert(1)</script>\n'], ['1-clarify/attempts.jsonl', '{"attempt":1}\n'], ['diagram.svg', '<svg/>']]) {
      const res = await call(`/api/cases/clinic/runs/r2/files/${path}`);
      expect([res.status, res.headers.get('content-type'), res.headers.get('x-content-type-options'), await res.text()], path).toEqual([200, 'text/plain; charset=utf-8', 'nosniff', body]);
    }
    const other = await server.signUp('other@example.org');
    expect((await server.call('/api/cases/clinic/runs/r2/files/console.log', {}, other)).status).toBe(404);
    expect((await server.call('/api/cases/clinic/runs/r2/files/console.log')).status).toBe(401);
  });

  it('answers an address of the API that does not exist with 404 as JSON', async () => {
    await builtRun('r2');
    for (const [path, init] of [['/api/nothing-here', {}], ['/api/nothing-here', { body: {} }], ['/api/cases/clinic/runs/r2/nope', {}], ['/api/auth/nope', {}], ['/api/auth/demo', {}]] as const) {
      const res = await call(path, init);
      expect([res.status, res.headers.get('content-type')], path).toEqual([404, 'application/json']);
      expect(await res.json(), path).toEqual({ error: 'not found' });
    }
  });

  it('refuses names that are not plain directory names, and unknown cases', async () => {
    expect((await call('/api/cases/..%2F..%2Fetc/runs')).status).toBe(400);
    expect((await call('/api/cases/clinic/runs/a.b')).status).toBe(400);
    expect((await call('/api/cases/nope/runs')).status).toBe(404);
  });

  it('shows a clarified run as awaiting answers, with its questions and findings', async () => {
    await clarifiedRun('r1');
    const run = await (await call('/api/cases/clinic/runs/r1')).json();
    expect(run.state).toBe('awaiting_answers');
    expect(run.issues.map((i: { id: string }) => i.id)).toEqual(['I1', 'I2']);
    expect(run.findings).toEqual([{ step: '1-clarify', findings: [expect.objectContaining({ ruleId: 'STEP1-NO-SOURCE' })] }]);
  });

  it('writes the answers file from asked questions only, then starts the build phase', async () => {
    await clarifiedRun('r1');
    const res = await call('/api/cases/clinic/runs/r1/answers', {
      body: { answers: [{ issueId: 'I1', answer: ' Chỉ bệnh nhân. ' }, { issueId: 'I2', answer: 'not asked' }, { issueId: 'I9', answer: 'x' }] },
    });
    expect(res.status).toBe(202);
    expect(await runOf(store, 'clinic', 'r1').json('answers.json')).toMatchObject({
      answers: [{ question: 'Ai được hủy lịch?', requirementIds: ['R2'], answer: 'Chỉ bệnh nhân.' }], issueIds: ['I1'],
    });
    expect(jobs.started).toEqual([expect.objectContaining({ phase: 'build', runId: 'r1' })]);
    expect(existsSync(join(root, 'runs'))).toBe(false);
  });

  it('keeps apart the answers of two issues that ask the same question', async () => {
    await clarifiedRun('r1');
    await write('r1', '1-clarify/output.json', { issues: [ISSUES[0], { ...ISSUES[0], id: 'I3', requirementIds: ['R3'] }] });
    await call('/api/cases/clinic/runs/r1/answers', { body: { answers: [{ issueId: 'I1', answer: 'Bệnh nhân.' }, { issueId: 'I3', answer: 'Nhân viên.' }] } });
    const { answers } = await (await call('/api/cases/clinic/runs/r1')).json();
    expect(answers).toEqual([
      { issueId: 'I1', question: 'Ai được hủy lịch?', requirementIds: ['R2'], answer: 'Bệnh nhân.' },
      { issueId: 'I3', question: 'Ai được hủy lịch?', requirementIds: ['R3'], answer: 'Nhân viên.' },
    ]);
    // A file written before issueIds existed is shown as it is.
    await write('r1', 'answers.json', { note: 'old', answers: [{ question: 'Ai được hủy lịch?', requirementIds: ['R2'], answer: 'x' }] });
    expect((await (await call('/api/cases/clinic/runs/r1')).json()).answers).toEqual([{ question: 'Ai được hủy lịch?', requirementIds: ['R2'], answer: 'x' }]);
  });

  it('calls the LLM fresh only when asked, and the build phase does as the clarify phase did', async () => {
    expect((await call('/api/cases/clinic/runs', { body: { useCache: false } })).status).toBe(201);
    expect(jobs.started.at(-1)).toMatchObject({ phase: 'clarify', useCache: false });
    jobs.stop();
    expect((await call('/api/cases/clinic/runs', { body: { useCache: 'yes' } })).status).toBe(201);
    expect(jobs.started.at(-1)).toMatchObject({ phase: 'clarify', useCache: true });
    jobs.stop();

    await clarifiedRun('r1');
    await call('/api/cases/clinic/runs/r1/answers', { body: { answers: [] } });
    expect(jobs.started.at(-1)).toMatchObject({ phase: 'build', runId: 'r1', useCache: true });
    jobs.stop();
    await clarifiedRun('r4');
    await write('r4', 'summary.json', { phase: 'clarify', status: 'done', useCache: false, rows: [] });
    await call('/api/cases/clinic/runs/r4/answers', { body: { answers: [] } });
    expect(jobs.started.at(-1)).toMatchObject({ phase: 'build', runId: 'r4', useCache: false });
  });

  it('never builds a run that has a model: its artefacts and the decision on them stay', async () => {
    const answers = { note: 'first', answers: [{ question: 'Ai được hủy lịch?', requirementIds: ['R2'], answer: 'Bệnh nhân.' }], issueIds: ['I1'] };
    for (const status of ['done', 'failed', 'stopped', 'running']) {
      await builtRun(status);
      await write(status, 'summary.json', { phase: 'build', status, pid: null, rows: [] });
      await write(status, 'answers.json', answers);
      const refused = await call(`/api/cases/clinic/runs/${status}/answers`, { body: { answers: [{ issueId: 'I1', answer: 'Nhân viên.' }] } });
      expect(refused.status, status).toBe(409);
      expect((await refused.json()).error, status).toMatch(/already has a model.*new run/);
      expect(await runOf(store, 'clinic', status).json('answers.json'), status).toEqual(answers);
    }
    expect(jobs.started).toEqual([]);
  });

  it('takes the answers again after a build that ended before it had a model', async () => {
    for (const status of ['failed', 'stopped']) {
      await clarifiedRun(status);
      await write(status, 'summary.json', { phase: 'build', status, rows: [], error: 'x' });
      expect((await call(`/api/cases/clinic/runs/${status}/answers`, { body: { answers: [] } })).status, status).toBe(202);
      jobs.stop();
    }
    await clarifiedRun('questions');
    await write('questions', 'summary.json', { phase: 'clarify', status: 'failed', rows: [] });
    expect((await call('/api/cases/clinic/runs/questions/answers', { body: { answers: [] } })).status).toBe(409);
  });

  it('shows a run that was stopped, or whose process is gone, as interrupted', async () => {
    await write('r3', 'summary.json', { phase: 'clarify', status: 'running', rows: [] });
    await write('r4', 'summary.json', { phase: 'clarify', status: 'stopped', rows: [], error: 'The run was stopped.' });
    for (const id of ['r3', 'r4']) expect((await (await call(`/api/cases/clinic/runs/${id}`)).json()).state, id).toBe('interrupted');
  });

  /** The server again, on a machine with these processes, and with one signed-in user. */
  const withProcesses = async (processes: Record<number, string>) => {
    rmSync(root, { recursive: true, force: true });
    server = testServer(['clinic'], { commandOf: async (pid) => processes[pid]?.split(' ') ?? null });
    ({ root, jobs, store } = server);
    cookie = await server.signUp('ba@example.org');
    userId = (await (await call('/api/auth/me')).json()).user.id;
  };

  it('treats a CLI run whose process lives as running and starts no job beside it', async () => {
    await withProcesses({ 4242: 'node --import tsx src/cli/run-case.ts clinic --run cli' });
    await write('cli', 'summary.json', { phase: 'all', status: 'running', pid: 4242, rows: [] });
    expect((await (await call('/api/cases/clinic/runs/cli')).json()).state).toBe('running');
    expect(await (await call('/api/cases')).json()).toMatchObject({ external: null, busy: true, job: null });
    expect((await call('/api/cases/clinic/runs', { body: {} })).status).toBe(409);
    expect(jobs.started).toEqual([]);
  });

  it('is not held up by a dead run whose process number was given to another program', async () => {
    await withProcesses({ 4242: '/usr/sbin/cupsd -l' });
    await write('cli', 'summary.json', { phase: 'all', status: 'running', pid: 4242, rows: [] });
    expect((await (await call('/api/cases/clinic/runs/cli')).json()).state).toBe('interrupted');
    expect(await (await call('/api/cases')).json()).toMatchObject({ busy: false });
    expect((await call('/api/cases/clinic/runs', { body: {} })).status).toBe(201);
  });

  it('starts one of two runs asked for at the same moment, and the other leaves nothing behind', async () => {
    rmSync(root, { recursive: true, force: true });
    server = testServer(['clinic', 'mama-crm']);
    ({ root, jobs, store } = server);
    const [a, b] = [await server.signUp('a@example.org'), await server.signUp('b@example.org')];
    const [first, second] = await Promise.all([server.call('/api/cases/clinic/runs', { body: {} }, a), server.call('/api/cases/mama-crm/runs', { body: {} }, b)]);
    expect([first.status, second.status]).toEqual([201, 409]);
    expect(await second.json()).toEqual({ error: 'Another run is in progress. Try again when it has finished.', job: null });
    expect(jobs.started).toHaveLength(1);
    expect(await store.listRuns('mama-crm')).toEqual([]);
    // The one that was refused can start once the other is over.
    jobs.stop();
    expect((await server.call('/api/cases/mama-crm/runs', { body: {} }, b)).status).toBe(201);
  });

  it('keeps the answers it was sent only when the build starts', async () => {
    await clarifiedRun('r1');
    await call('/api/cases/clinic/runs', { body: {} });
    expect((await call('/api/cases/clinic/runs/r1/answers', { body: { answers: [{ issueId: 'I1', answer: 'x' }] } })).status).toBe(409);
    expect(await runOf(store, 'clinic', 'r1').has('answers.json')).toBe(false);
  });

  it('shows the answers a run was given in a file (answers.json of the case, or --answers), not only those of the UI', async () => {
    await builtRun('r2');
    const given = [{ question: 'Ai được phép hủy?', requirementIds: ['R2'], answer: 'Chỉ bệnh nhân.' }];
    await write('r2', '2-workflows/input.json', { input: {}, answered: given, assumed: [{ question: 'q', requirementIds: [], answer: 'a' }] });
    const answersOf = async () => (await (await call('/api/cases/clinic/runs/r2')).json()).answers;
    expect(await answersOf()).toEqual(given);
    await write('r2', 'answers.json', { note: 'n', answers: [], issueIds: [] });
    expect(await answersOf()).toEqual([]);
  });

  it('records review decisions of the drawn revision through step 9, appending', async () => {
    await builtRun('r2');
    const wrong = await call('/api/cases/clinic/runs/r2/reviews', { body: { revision: 0, decision: 'accept', comment: '' } });
    expect(wrong.status).toBe(422);
    expect(await runOf(store, 'clinic', 'r2').has('9-review/reviews.json')).toBe(false);

    const reject = await call('/api/cases/clinic/runs/r2/reviews', { body: { revision: 1, decision: 'reject', comment: 'Tách thanh toán' } });
    expect(reject.status).toBe(201);
    await call('/api/cases/clinic/runs/r2/reviews', { body: { revision: 1, decision: 'accept', comment: '' } });

    const run = await (await call('/api/cases/clinic/runs/r2')).json();
    expect(run.reviews.map((r: { id: string; decision: string }) => `${r.id}:${r.decision}`)).toEqual(['V1:reject', 'V2:accept']);
    expect(run.decision).toBe('accept');
    expect(run.findings.some((f: { step: string }) => f.step.startsWith('9-review'))).toBe(false);
    const svg = await call('/api/cases/clinic/runs/r2/diagram.svg');
    expect(await svg.text()).toBe('<svg/>');
    expect(svg.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data:");
    expect(svg.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('runs an advisory model review for the exact revision without recording Human Review', async () => {
    const artifact = {
      schemaVersion: '1.0.0', status: 'PROPOSED', caseId: 'clinic', runId: 'r2', revision: 1,
      callId: 'call-1', createdAt: '2026-12-01T00:00:00.000Z', provenance: 'LLM_PROPOSAL', model: 'qwen3:4b',
      recommendation: 'revision_recommended', summary: 'Check a source link.', findings: [],
      sourceAudit: { unknownSourceIds: [], duplicateSourceIds: [], unknownRecordIds: [], entailment: 'NOT_MEASURED' },
      call: { attempts: 1, latencyMs: 1, cached: false, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, reasoningTokens: null, cachedTokens: null } },
      providerFindings: [], humanDecision: null,
    } as const;
    server = testServer(['clinic'], { runLlmReview: async () => artifact as any });
    ({ root, jobs, store } = server);
    cookie = await server.signUp('review@example.org');
    userId = (await (await call('/api/auth/me')).json() as any).user.id;
    await builtRun('r2');

    expect((await call('/api/cases/clinic/runs/r2/llm-review', { body: { revision: 0 } })).status).toBe(409);
    const response = await call('/api/cases/clinic/runs/r2/llm-review', { body: { revision: 1 } });
    expect(response.status).toBe(200);
    expect((await response.json() as any).artifact).toEqual(artifact);
    const run = runOf(store, 'clinic', 'r2');
    expect(await run.json('10-llm-review/rev-1/output.json')).toEqual(artifact);
    expect(await run.json('10-llm-review/rev-1/calls/call-1/output.json')).toEqual(artifact);
    expect(await run.json('9-review/reviews.json')).toBeNull();
    expect((await (await call('/api/cases/clinic/runs/r2')).json() as any).llmReview).toEqual(artifact);
  });
});
