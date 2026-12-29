import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type LlmConfig, loadConfigFromProcess } from '../llm/config.js';
import { buildRun, render, scripted, type Answer } from '../pipeline/revise.fixtures.js';
import { carryOut } from '../pipeline/revise.js';
import { closePhase } from '../store/run-end.js';
import { type RunHandle, runOf } from '../store/run-store.js';
import { Scratch } from '../store/scratch.js';
import { createApp } from './app.js';
import { createJobRunner } from './jobs.js';
import { testServer } from './test-kit.js';

// The routes with which the reviewer changes the model (ADR 0023), on a run the real loop made. The job of a comment is done
// here, in the process of the test, where the server would start run-case.
vi.mock('../llm/config.js', async (original) => ({ ...(await original<typeof import('../llm/config.js')>()), loadConfigFromProcess: vi.fn() }));

const RUN = '/api/cases/clinic/runs/r1';
const NOW = new Date('2026-12-29T09:00:00.000Z');
const RENAME = { op: 'edit_component', componentId: 'C1', name: 'Lịch hẹn', purpose: null };
let server: ReturnType<typeof testServer>;
let cookie: string;
let run: RunHandle;
const call = (path: string, init?: Parameters<typeof server.call>[1], as = cookie) => server.call(path, init, as);
const body = async (res: Response | Promise<Response>): Promise<any> => (await res).json();
const edits = (o: Record<string, unknown> = {}) => call(`${RUN}/revisions`, { body: { base: 1, note: 'Tên ngắn hơn.', edits: [RENAME], ...o } });
const comment = (o: Record<string, unknown> = {}) => call(`${RUN}/revisions/comment`, { body: { base: 1, comment: 'Đổi tên Quản lý lịch hẹn.', ...o } });
const detail = () => body(call(RUN));

async function start(options: Parameters<typeof testServer>[1] = {}) {
  server = testServer(['clinic', 'mama-crm'], { reviewGapMs: 0, reviseDeps: { render }, now: () => NOW, ...options });
  cookie = await server.signUp('an@example.org', undefined, 'An');
  const { user } = await body(call('/api/auth/me'));
  await server.store.ensureRun('clinic', 'r1', user.id);
  run = runOf(server.store, 'clinic', 'r1');
  await buildRun(run);
}

beforeEach(async () => {
  vi.mocked(loadConfigFromProcess).mockReset().mockReturnValue({ reasoningEffort: null } as LlmConfig);
  for (const name of ['log', 'error'] as const) vi.spyOn(console, name).mockImplementation(() => {});
  await start();
});
afterEach(() => rmSync(server.root, { recursive: true, force: true }));

describe('POST revisions: by hand', () => {
  it('201 with the revision, its changes and findings; the run detail has it, made by whoever is signed in', async () => {
    const res = await edits();
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ revision: 2, changes: [{ id: 'CHG1', kind: 'edit_component', subjectIds: ['C1'], reason: 'Renamed the component "Quản lý lịch hẹn" to "Lịch hẹn".', issueIds: [] }], findings: [] });
    const after = await detail();
    expect(after).toMatchObject({ state: 'done', phase: 'build', revision: 2, stopped: 'reviewer', decision: null, revisionFailed: null });
    expect(after.revisions).toEqual([
      { revision: 0, madeBy: 'pipeline', kind: null, actor: null, note: null, at: null, changes: [], source: null, hasDiagram: false },
      { revision: 1, madeBy: 'pipeline', kind: null, actor: null, note: null, at: null, changes: expect.any(Array), source: '7-restructure/rev-0', hasDiagram: true },
      { revision: 2, madeBy: 'reviewer', kind: 'edits', actor: 'An', note: 'Tên ngắn hơn.', at: NOW.toISOString(), changes: [expect.objectContaining({ kind: 'edit_component' })], source: '9-review/revision-2', hasDiagram: true },
    ]);
    expect(server.jobs.started).toEqual([]);
  });

  it('needs its own acceptance: the one of the revision before says nothing about it', async () => {
    const decide = (revision: number) => call(`${RUN}/reviews`, { body: { revision, decision: 'accept', comment: '' } });
    expect((await decide(1)).status).toBe(201);
    await edits();
    expect((await decide(1)).status).toBe(422);
    expect((await detail()).decision).toBeNull();
    expect((await call(`${RUN}/quantum/rounds`, { body: { actor: 'a', rationale: 'b' } })).status).toBe(409);
    expect((await decide(2)).status).toBe(201);
    expect((await call(`${RUN}/quantum/rounds`, { body: { actor: 'a', rationale: 'b' } })).status).toBe(201);
    expect((await detail()).reviews.map((r: { id: string; revision: number }) => [r.id, r.revision])).toEqual([['V1', 1], ['V2', 2]]);
  });

  it('serves the drawing of each revision that was drawn', async () => {
    await edits();
    const drawing = async (rev: string) => { const res = await call(`${RUN}/revisions/${rev}/diagram.svg`); return [res.status, res.status === 200 ? await res.text() : null]; };
    expect(await Promise.all(['0', '1', '2', '3', 'x', '-1'].map(drawing))).toEqual([[404, null], [200, '<svg id="rev-1"/>'], [200, '<svg id="rev-2"/>'], [404, null], [404, null], [404, null]]);
    const res = await call(`${RUN}/revisions/1/diagram.svg`);
    expect([res.headers.get('content-type'), res.headers.get('content-security-policy'), res.headers.get('x-content-type-options')]).toEqual(['image/svg+xml; charset=utf-8', "default-src 'none'; style-src 'unsafe-inline'; img-src data:", 'nosniff']);
    expect(await (await call(`${RUN}/diagram.svg`)).text()).toBe('<svg id="rev-2"/>');
  });

  it('422 with one finding per edit that does not fit, at that edit, and the run as it was', async () => {
    const before = await detail();
    const res = await edits({ edits: [RENAME, { op: 'remove_component', componentId: 'C3' }, { op: 'drop_relationship', relationshipId: 'REL9' }] });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: '2 of 3 edits do not fit the model, so nothing was changed.', findings: [{ path: '/edits/1/componentId', severity: 'blocking' }, { path: '/edits/2/relationshipId' }] });
    expect(await detail()).toEqual(before);
  });

  it('400 for a body of the wrong shape, naming the field; an actor in the body is one', async () => {
    const wrong: [Record<string, unknown>, string][] = [
      [{ base: undefined }, 'base'], [{ base: '1' }, 'base'], [{ note: ' ' }, 'note'], [{ note: 'x'.repeat(4001) }, 'note'], [{ edits: [] }, 'edits'], [{ edits: Array(201).fill(RENAME) }, 'edits'], [{ edits: [{ op: 'rename' }] }, 'edits.0.op'],
      [{ edits: [{ ...RENAME, name: null }] }, 'edits.0'],
    ];
    for (const [o, field] of wrong) {
      const res = await edits(o);
      expect([res.status, (await res.json()).field], JSON.stringify(o).slice(0, 80)).toEqual([400, field]);
    }
    expect((await edits({ actor: 'Bình' })).status).toBe(400);
    expect((await detail()).revision).toBe(1);
  });

  it('409 on a revision that is not the current one, without a model, and while the run is running', async () => {
    const stale = await edits({ base: 0 });
    expect([stale.status, (await stale.json()).error]).toEqual([409, 'Revision 0 is not the current component model, revision 1 is. Look at that one first.']);
    const { user } = await body(call('/api/auth/me'));
    await server.store.ensureRun('clinic', 'r2', user.id);
    await runOf(server.store, 'clinic', 'r2').writeSummary({ phase: 'clarify', status: 'done', rows: [] });
    const none = await call('/api/cases/clinic/runs/r2/revisions', { body: { base: 0, note: 'x', edits: [RENAME] } });
    expect([none.status, (await none.json()).error]).toEqual([409, 'The run has no component model to change.']);
    server.jobs.start({ caseName: 'clinic', runId: 'r1', phase: 'revise', useCache: true });
    expect(await body(edits())).toEqual({ error: 'run is still running' });
    server.jobs.stop();
    // The job of another run is no reason to wait: an edit asks no model.
    server.jobs.start({ caseName: 'mama-crm', runId: 'x', phase: 'build', useCache: true });
    expect((await edits()).status).toBe(201);
  });

  it('of two sent at the same moment on one revision, one makes the next and the other is told', async () => {
    const [a, b] = await Promise.all([edits(), edits({ note: 'Cùng lúc.' })]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect((await detail()).revision).toBe(2);
  });

  it('503 when the diagram cannot be drawn, and nothing is stored', async () => {
    await start({ reviseDeps: { render: async () => ({ ok: false, displayed: { componentIds: [], relationshipIds: [], foldedRelationshipIds: [] }, findings: [{ ruleId: 'STEP8-RENDER-FAILED', severity: 'blocking', path: '', message: 'PlantUML jar not found.' }] }) } });
    const res = await edits();
    expect([res.status, (await res.json()).error]).toEqual([503, 'The diagram of revision 2 could not be drawn, so the revision was not made: PlantUML jar not found.']);
    expect((await detail()).revision).toBe(1);
  });
});

describe('POST revisions/comment: a job', () => {
  /** What run-case does with the job that was started, then the end of the job as jobs.ts records it. */
  const work = async (script: Record<string, Answer[]>) => {
    const spec = server.jobs.started.at(-1)!;
    expect(spec).toMatchObject({ caseName: 'clinic', runId: 'r1', phase: 'revise' });
    const scratch = new Scratch(run);
    await carryOut(run, scratch, { useCache: spec.useCache }, { steps: scripted(script).steps, render });
    scratch.dispose();
    await closePhase(run, { phase: 'revise', pid: 1, startedAt: NOW.toISOString(), useCache: spec.useCache }, { status: 'failed', error: 'run-case ended without a result' });
    server.jobs.stop();
  };
  const ANSWER = { updateRationales: [{ componentId: 'C1', boundaryRationale: 'Giữ lịch và slot.', reason: 'Yêu cầu.', issueIds: ['SA1'] }] };

  it('202 with the revision it will make and the job; the run is running until it is there', async () => {
    const res = await comment();
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ revision: 2, job: { caseName: 'clinic', runId: 'r1', phase: 'revise', useCache: true, startedAt: 'now' } });
    const during = await detail();
    expect(during).toMatchObject({ state: 'running', phase: 'revise', revision: 1, job: { phase: 'revise' }, revisionFailed: null });
    // What the job writes over is for the server, not for the screen.
    expect(during.summary).not.toHaveProperty('revising');
    expect((await body(call('/api/cases/clinic/runs'))).runs[0]).toMatchObject({ run: 'r1', state: 'running', startedAt: '2026-12-28T10:00:00.000Z' });

    await work({ patch: [ANSWER], remap: [{ mappings: [] }], concerns: [{ concerns: [] }] });
    const after = await detail();
    expect(after).toMatchObject({ state: 'done', phase: 'build', revision: 2, job: null, revisionFailed: null });
    expect(after.revisions.at(-1)).toMatchObject({ kind: 'comment', actor: 'An', note: 'Đổi tên Quản lý lịch hẹn.', changes: [{ kind: 'update_rationale', issueIds: ['SA1'] }] });
  });

  it('a question it answers has that answer from then on, next to those of the build, and is open no more', async () => {
    const add = { addResponsibilities: [{ componentId: 'C1', text: 'Cho bác sĩ tạo slot khám.', requirementIds: ['R1'], basis: 'explicit', reason: 'r', issueIds: ['SA1'] }] };
    expect((await detail()).answers).toEqual([]);
    await comment({ comment: 'I1: không phải nhân viên, bác sĩ tự tạo slot khám. RQ1: không báo cho ai.' });
    await work({ patch: [add], remap: [{ mappings: [] }], scenarios: [{ scenarios: [] }], concerns: [{ concerns: [] }] });
    const { answers, model } = await detail();
    // Those to the questions of step 1, which is what a new run started from this one can be asked again.
    expect(answers).toEqual([{ issueId: 'I1', question: 'Ai tạo slot khám?', requirementIds: ['R1'], answer: 'I1: không phải nhân viên, bác sĩ tự tạo slot khám. RQ1: không báo cho ai.' }]);
    expect(model.openQuestions).toEqual([]);

    // One that was answered before the build keeps that answer, with what the comment says after it.
    await run.writeJson('answers.json', { answers: [{ question: 'Ai tạo slot khám?', requirementIds: ['R1'], answer: 'Nhân viên.' }, { question: 'Khác?', requirementIds: [], answer: 'Có.' }], issueIds: ['I1', 'I9'] });
    expect((await detail()).answers).toEqual([
      { issueId: 'I1', question: 'Ai tạo slot khám?', requirementIds: ['R1'], answer: 'Nhân viên. I1: không phải nhân viên, bác sĩ tự tạo slot khám. RQ1: không báo cho ai.' }, { issueId: 'I9', question: 'Khác?', requirementIds: [], answer: 'Có.' },
    ]);
  });

  it('calls the model fresh for a run that was made that way', async () => {
    await run.writeSummary({ ...(await run.summary()), useCache: false });
    await comment();
    expect(server.jobs.started.at(-1)).toMatchObject({ phase: 'revise', useCache: false });
  });

  it('one that makes no revision leaves the run done, with its model, its decision and why', async () => {
    await call(`${RUN}/reviews`, { body: { revision: 1, decision: 'reject', comment: 'Đổi tên.' } });
    const before = await detail();
    await comment();
    await work({ patch: [{ declined: [{ issueId: 'SA1', reason: 'Đổi tên phải sửa bằng tay.', question: '' }] }] });
    const after = await detail();
    expect(after).toMatchObject({ state: 'done', revision: 1, decision: 'reject', revisionFailed: { revision: 2, error: 'The comment was not carried out: Đổi tên phải sửa bằng tay.', at: expect.any(String) } });
    expect({ ...after, revisionFailed: null, summary: before.summary }).toEqual(before);
    // The reviewer goes on: by hand, and the note is gone once there is a revision.
    expect((await edits()).status).toBe(201);
    expect((await detail()).revisionFailed).toBeNull();
  });

  it('one whose process is gone, on a server that has started since: the run is done, and says so before anybody closed it', async () => {
    await start({ commandOf: async () => null });
    await comment();
    await run.writeSummary({ ...(await run.summary()), pid: 4242 });
    server.jobs.stop();
    expect(await detail()).toMatchObject({ state: 'done', phase: 'build', revision: 1, revisionFailed: { revision: 2, error: expect.stringContaining('process is gone'), at: NOW.toISOString() } });
    expect((await body(call('/api/cases/clinic/history'))).runs[0]).toMatchObject({ state: 'done', finishedAt: '2026-12-28T10:13:00.000Z' });
    await run.writeSummary({ ...(await run.summary()), rows: [...((await run.summary())!.rows as object[]), { step: '9-review@rev2', ok: true }] });
    // The reviewer goes on from the run as it was: nothing of the dead job is left in its summary.
    expect((await edits()).status).toBe(201);
    const after = await detail();
    expect(after).toMatchObject({ state: 'done', phase: 'build', revision: 2, revisionFailed: null });
    expect(after.summary.rows.map((r: { step: string }) => r.step).filter((s: string) => s.endsWith('@rev2'))).toEqual(['9-review@rev2', '5-interactions@rev2', '6-characteristics@rev2']);
    expect(await run.summary()).not.toHaveProperty('revising');
  });

  it('one that goes on although the server was restarted is still running, and nothing else starts beside it', async () => {
    await start({ commandOf: async (pid) => (pid === 4242 ? ['node', 'src/cli/run-case.ts', 'clinic', '--phase', 'revise', '--run', 'r1'] : null) });
    await comment();
    await run.writeSummary({ ...(await run.summary()), pid: 4242 });
    server.jobs.stop();
    expect((await detail()).state).toBe('running');
    expect((await edits()).status).toBe(409);
    expect((await call('/api/cases/clinic/runs', { body: {} })).status).toBe(409);
  });

  it('409 when a job or a model call is on, 409 on another revision, 400 for the wrong shape: and nothing is left behind', async () => {
    server.jobs.start({ caseName: 'mama-crm', runId: 'x', phase: 'build', useCache: true });
    const busy = await comment();
    expect([busy.status, await busy.json()]).toEqual([409, { error: 'Another run is in progress. Try again when it has finished.', job: null }]);
    server.jobs.stop();
    expect((await comment({ base: 0 })).status).toBe(409);
    for (const o of [{ comment: ' ' }, { comment: 'x'.repeat(4001) }, { base: -1 }, { actor: 'x' }]) expect((await comment(o)).status, JSON.stringify(o).slice(0, 40)).toBe(400);
    expect(await run.has('9-review/comment.json')).toBe(false);
    expect((await detail()).state).toBe('done');
    // A run is built once, also one a comment has changed.
    expect((await call(`${RUN}/answers`, { body: { answers: [] } })).status).toBe(409);
  });

  it('409 at once for a run that was stored with less than a revision needs', async () => {
    await run.writeJson('2-workflows/output.json', {});
    const res = await comment();
    expect([res.status, (await res.json()).error]).toEqual([409, expect.stringContaining('This run cannot be changed')]);
    expect(server.jobs.started).toEqual([]);
  });

  it('over the daily limit (ADR 0022) it is refused before the run is touched; an edit by hand asks no model and is no part of the limit', async () => {
    await start({ limits: { perUser: 1, total: Infinity } });
    expect((await call('/api/cases/mama-crm/runs', { body: {} })).status).toBe(201);
    server.jobs.stop();
    const before = await run.summary();
    const refused = await comment();
    expect([refused.status, (await refused.json()).error]).toEqual([429, 'This would count as one more run, and you have reached your limit of 1 run in 24 hours. It is possible in 24 h.']);
    expect(await run.summary()).toEqual(before);
    expect(await run.has('9-review/comment.json')).toBe(false);
    expect((await edits()).status).toBe(201);
  });

  it('settings nobody can call the model with: the run is what it was, says what is missing, and the comment is no part of the limit', async () => {
    const missing = 'Missing required environment variable(s): LLM_API_KEY.';
    vi.mocked(loadConfigFromProcess).mockImplementation(() => { throw new Error(missing); });
    const before = await detail();
    // The real job runner. Its process stands in for run-case, whose work the test does here, where the store is: it says what that said, and ends.
    mkdirSync(join(server.root, 'src/cli'), { recursive: true });
    symlinkSync(join(process.cwd(), 'node_modules'), join(server.root, 'node_modules'));
    writeFileSync(join(server.root, 'src/cli/run-case.ts'), "import { existsSync, readFileSync } from 'node:fs';\nsetInterval(() => { if (existsSync('said')) { console.error(readFileSync('said', 'utf8')); process.exit(1); } }, 20);");
    const jobs = createJobRunner(server.root, server.store, () => undefined);
    const app = createApp(server.root, jobs, server.store, server.users, { limits: { perUser: 1, total: Infinity }, now: () => NOW, reviseDeps: { render } });
    const ask = async (path: string, sent?: unknown) => app.request(path, { method: sent === undefined ? 'GET' : 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, ...(sent === undefined ? {} : { body: JSON.stringify(sent) }) });
    const left = async () => (await body(ask('/api/quota'))).quota.left;
    expect(await left()).toBe(1);
    expect((await ask(`${RUN}/revisions/comment`, { base: 1, comment: 'Tách C3.' })).status).toBe(202);
    expect(await left()).toBe(0);

    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const scratch = new Scratch(run);
    expect(await carryOut(run, scratch, { useCache: true }, { render })).toBe(1);
    scratch.dispose();
    writeFileSync(join(server.root, 'said'), said.mock.calls.flat().join('\n'));
    await expect.poll(() => jobs.active(), { timeout: 15_000 }).toBeNull();
    expect(await left()).toBe(1);
    const { revisionFailed, log: _, ...after } = await body(ask(RUN));
    expect(revisionFailed).toMatchObject({ revision: 2, error: missing });
    const { revisionFailed: _none, log: _log, ...was } = before;
    expect({ ...after, summary: { ...after.summary, revisionFailed: undefined } }).toEqual({ ...was, summary: { ...was.summary, revisionFailed: undefined } });
  }, 30_000);

  it('is refused while a review of the model is being asked for', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await start({ runLlmReview: async () => { await gate; throw new Error('late'); } });
    const review = call(`${RUN}/llm-review`, { body: { revision: 1 } });
    await expect.poll(async () => (await body(call('/api/cases'))).busy).toBe(true);
    expect((await comment()).status).toBe(409);
    release();
    await review;
    expect((await comment()).status).toBe(202);
  });
});

describe("somebody else's run", () => {
  it('404 for every route, and 401 without a session', async () => {
    await edits();
    const other = await server.signUp('other@example.org');
    const requests: [string, unknown?][] = [['revisions', { base: 2, note: 'x', edits: [RENAME] }], ['revisions/comment', { base: 2, comment: 'x' }], ['revisions/1/diagram.svg']];
    for (const [path, sent] of requests) {
      const init = sent === undefined ? {} : { body: sent };
      expect((await call(`${RUN}/${path}`, init, other)).status, path).toBe(404);
      expect((await server.call(`${RUN}/${path}`, init)).status, path).toBe(401);
    }
    // A request that is not from this site is refused as everywhere (guard.ts).
    expect((await call(`${RUN}/revisions`, { body: { base: 2, note: 'x', edits: [RENAME] }, headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect((await detail()).revision).toBe(2);
    expect(server.jobs.started).toEqual([]);
  });
});

describe('the findings of a revision', () => {
  it('are in the run detail with those of the steps; the decisions of step 9 still are not', async () => {
    await call(`${RUN}/reviews`, { body: { revision: 1, decision: 'reject', comment: '' } });
    await edits({ edits: [{ op: 'remove_responsibility', responsibilityId: 'C1.R2' }] });
    const { findings } = await detail();
    const nine = findings.filter((f: { step: string }) => f.step.startsWith('9-review'));
    expect(nine).toEqual([{ step: '9-review/revision-2', findings: expect.arrayContaining([expect.objectContaining({ ruleId: 'STEP9-LOST-CARRIER' })]) }]);
  });
});
