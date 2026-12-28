import { describe, expect, it } from 'vitest';
import { MemoryRunStore } from './memory-run-store.js';
import { closePhase, closeRun, describeError } from './run-end.js';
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

describe('describeError', () => {
  it('is one line with the kind of error, short enough for the screen', () => {
    expect(describeError(new TypeError('x is not\n  a function'))).toBe('TypeError: x is not a function');
    expect(describeError(new AggregateError([new Error('connect ECONNREFUSED ::1:5432'), new Error('connect ECONNREFUSED 127.0.0.1:5432')]))).toBe('AggregateError: connect ECONNREFUSED ::1:5432; connect ECONNREFUSED 127.0.0.1:5432');
    expect(describeError('text')).toBe('text');
    expect(describeError(new Error('y'.repeat(900)))).toHaveLength(301);
  });
});
