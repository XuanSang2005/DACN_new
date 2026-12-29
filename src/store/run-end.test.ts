import { describe, expect, it } from 'vitest';
import { MemoryRunStore } from './memory-run-store.js';
import { asItHolds, closePhase, closeRun, describeError, revisedSummary, revisingSummary } from './run-end.js';
import { runOf } from './run-store.js';

const AT = new Date('2026-12-27T10:05:00.000Z');
const run = () => runOf(new MemoryRunStore(), 'clinic', 'r1');
const CLARIFIED = { case: 'clinic', phase: 'clarify', status: 'done', pid: 10, startedAt: '2026-12-27T09:00:00.000Z', finishedAt: '2026-12-27T09:01:00.000Z', useCache: false, loop: null, rows: [{ step: '0-input', ok: true }, { step: '1-clarify', ok: true }] };
const BUILD = { phase: 'build', pid: 20, startedAt: '2026-12-27T10:00:00.000Z', useCache: false };

describe('closeRun', () => {
  it('ends a run that says running, and keeps what it had recorded', async () => {
    const r = run();
    const going = { case: 'clinic', phase: 'build', status: 'running', pid: 20, startedAt: '2026-12-27T10:00:01.000Z', rows: [{ step: '0-input', ok: true }] };
    await r.writeSummary(going);
    expect(await closeRun(r, { status: 'stopped', error: 'The run was stopped.', at: AT })).toBe(true);
    expect(await r.summary()).toEqual({ ...going, status: 'stopped', finishedAt: '2026-12-27T10:05:00.000Z', error: 'The run was stopped.' });
  });

  it('gives no end time when nobody saw it end', async () => {
    const r = run();
    await r.writeSummary({ status: 'running', startedAt: '2026-12-27T10:00:01.000Z' });
    await closeRun(r, { status: 'stopped', error: 'Its process is gone.', at: null });
    expect(await r.summary()).toEqual({ status: 'stopped', startedAt: '2026-12-27T10:00:01.000Z', error: 'Its process is gone.' });
  });

  it('leaves a run alone that has its end, and one that never started', async () => {
    const r = run();
    expect(await closeRun(r, { status: 'failed', error: 'x' })).toBe(false);
    expect(await r.exists()).toBe(false);
    await r.writeSummary(CLARIFIED);
    expect(await closeRun(r, { status: 'failed', error: 'x' })).toBe(false);
    expect(await r.summary()).toEqual(CLARIFIED);
  });
});

describe('closePhase', () => {
  it('leaves the end the process wrote itself', async () => {
    const r = run();
    const failed = { phase: 'build', status: 'failed', pid: 20, startedAt: '2026-12-27T10:00:01.000Z', rows: [] };
    await r.writeSummary(failed);
    expect(await closePhase(r, BUILD, { status: 'failed', error: 'x', at: AT })).toBe(false);
    expect(await r.summary()).toEqual(failed);
  });

  it('ends a phase whose process went away while it said running', async () => {
    const r = run();
    await r.writeSummary({ phase: 'build', status: 'running', pid: 20, startedAt: '2026-12-27T10:00:01.000Z', rows: [{ step: '0-input', ok: true }] });
    expect(await closePhase(r, BUILD, { status: 'failed', error: 'run-case was killed (SIGKILL).', at: AT })).toBe(true);
    expect(await r.summary()).toMatchObject({ status: 'failed', error: 'run-case was killed (SIGKILL).', rows: [{ step: '0-input', ok: true }] });
  });

  it('records a build that died before it wrote anything, with the rows of the clarify phase', async () => {
    const r = run();
    await r.writeSummary(CLARIFIED);
    expect(await closePhase(r, BUILD, { status: 'failed', error: 'SyntaxError: x', at: AT })).toBe(true);
    expect(await r.summary()).toEqual({ ...CLARIFIED, phase: 'build', status: 'failed', pid: 20, startedAt: BUILD.startedAt, finishedAt: '2026-12-27T10:05:00.000Z', error: 'SyntaxError: x' });
  });

  it('records a run whose first process never got going', async () => {
    const r = run();
    await closePhase(r, { phase: 'clarify', pid: null, startedAt: '2026-12-27T10:00:00.000Z', useCache: true }, { status: 'failed', error: 'spawn node ENOENT', at: AT });
    expect(await r.summary()).toEqual({
      case: 'clinic', phase: 'clarify', status: 'failed', pid: null, startedAt: '2026-12-27T10:00:00.000Z', finishedAt: '2026-12-27T10:05:00.000Z', useCache: true, loop: null, rows: [], error: 'spawn node ENOENT',
    });
  });

  it('drops the error of the build before it', async () => {
    const r = run();
    await r.writeSummary({ ...CLARIFIED, phase: 'build', status: 'failed', startedAt: '2026-12-27T09:30:00.000Z', error: 'the first error' });
    await closePhase(r, BUILD, { status: 'stopped', error: 'The run was stopped.', at: AT });
    expect(await r.summary()).toMatchObject({ status: 'stopped', error: 'The run was stopped.', startedAt: BUILD.startedAt });
  });
});

// A comment of the reviewer never costs the run (ADR 0023): the job that carries it out writes over a finished run.
describe('a run a comment is being carried out on', () => {
  const ASKED = '2026-12-29T10:00:00.000Z';
  const BUILT = { case: 'clinic', phase: 'build', status: 'done', pid: 20, startedAt: '2026-12-27T10:00:00.000Z', finishedAt: '2026-12-27T10:13:00.000Z', useCache: true, loop: { stopped: 'limit', revision: 2, openIssueIds: ['S3'] }, rows: [{ step: '7-restructure@rev1', ok: true }, { step: '8-render', ok: true }] };
  const REVISE = { phase: 'revise', pid: 30, startedAt: '2026-12-29T10:00:00.500Z', useCache: true };
  /** The run as the server marks it before the job starts, on revision 2; `more` is what the job has written since. */
  const revising = async (more: Record<string, unknown> = {}, model = 2) => {
    const r = run();
    await r.writeSummary({ ...revisingSummary(BUILT, 3, ASKED), ...more });
    await r.writeJson('model.json', { revision: model });
    return r;
  };

  it('says that it runs, for the server and for a server that starts later, and keeps when the run itself was started', async () => {
    const summary = revisingSummary({ ...BUILT, revisionFailed: { revision: 3, error: 'earlier', at: ASKED } }, 3, ASKED);
    expect(summary).toMatchObject({ phase: 'revise', status: 'running', pid: null, startedAt: BUILT.startedAt, rows: BUILT.rows, loop: BUILT.loop });
    // What an earlier comment came to is no longer news once the next one is sent.
    expect(summary.revisionFailed).toBeUndefined();
    expect((summary.revising as { before: object }).before).toEqual(BUILT);
  });

  it.each([
    ['stopped', { status: 'stopped' as const, error: 'The run was stopped.' }, 'It was stopped.'],
    ['crashed', { status: 'failed' as const, error: 'TypeError: x' }, 'TypeError: x'],
  ])('%s: the run is what it was before, and says what became of the comment', async (_how, end, error) => {
    const r = await revising({ pid: 30, rows: [...BUILT.rows, { step: '9-review@rev3', ok: true }] });
    expect(await closeRun(r, { ...end, at: AT })).toBe(true);
    expect(await r.summary()).toEqual({ ...BUILT, revisionFailed: { revision: 3, error, at: AT.toISOString() } });
    // Whoever sees it end next has nothing left to do.
    expect(await closePhase(r, REVISE, { status: 'failed', error: 'late', at: AT })).toBe(false);
  });

  it('a job that never got going, seen by the server: the same', async () => {
    const r = await revising();
    expect(await closePhase(r, { ...REVISE, pid: null }, { status: 'failed', error: 'It could not be started: ENOENT', at: AT })).toBe(true);
    expect(await r.summary()).toEqual({ ...BUILT, revisionFailed: { revision: 3, error: 'It could not be started: ENOENT', at: AT.toISOString() } });
  });

  it('gone without anybody seeing it end: the time is that of the comment, the only one known', async () => {
    const r = await revising({ pid: 30 });
    await closeRun(r, { status: 'stopped', error: 'Its process is gone.', at: null });
    expect((await r.summary())!.revisionFailed).toEqual({ revision: 3, error: 'Its process is gone.', at: ASKED });
  });

  it('cut off after its revision was stored: the revision stands, with the rows the job had written', async () => {
    const rows = [{ step: '7-restructure@rev1', ok: true }, { step: '9-review@rev3', ok: true }, { step: '8-render', ok: true }];
    const r = await revising({ pid: 30, rows }, 3);
    expect(await closeRun(r, { status: 'stopped', error: 'Its process is gone.', at: null })).toBe(true);
    expect(await r.summary()).toEqual({ ...BUILT, rows });
  });

  it('a job that ended by itself is left alone', async () => {
    const r = run();
    await r.writeSummary(revisedSummary(BUILT, BUILT.rows as never));
    expect(await closePhase(r, REVISE, { status: 'failed', error: 'late', at: AT })).toBe(false);
  });

  it('a revision that was made ends a failed run well, and what failed before it is no longer said', () => {
    const rows = [{ step: '8-render', ok: true }];
    const summary = revisedSummary({ ...BUILT, status: 'failed', error: 'step 5 blocked', revisionFailed: { revision: 3, error: 'x', at: ASKED } }, rows as never);
    expect(JSON.parse(JSON.stringify(summary))).toEqual({ ...BUILT, rows });
  });

  it('asItHolds: what a reader is told while nobody has closed it yet', async () => {
    const summary = revisingSummary(BUILT, 3, ASKED);
    expect(asItHolds(summary, 2)).toEqual({ ...BUILT, revisionFailed: { revision: 3, error: expect.stringContaining('process is gone'), at: ASKED } });
    expect(JSON.parse(JSON.stringify(asItHolds(summary, 3)))).toEqual(BUILT);
    expect(asItHolds(BUILT, 2)).toBe(BUILT);
  });
});

describe('describeError', () => {
  it('is one line with the kind of error, short enough for the screen', () => {
    expect(describeError(new TypeError('x is not\n  a function'))).toBe('TypeError: x is not a function');
    expect(describeError(new AggregateError([new Error('connect ECONNREFUSED ::1:5432'), new Error('connect ECONNREFUSED 127.0.0.1:5432')]))).toBe('AggregateError: connect ECONNREFUSED ::1:5432; connect ECONNREFUSED 127.0.0.1:5432');
    expect(describeError('text')).toBe('text');
    expect(describeError(new Error('y'.repeat(900)))).toHaveLength(301);
  });
});
