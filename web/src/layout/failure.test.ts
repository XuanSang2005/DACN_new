import { describe, expect, it } from 'vitest';
import type { RunDetail, RunSummary } from '../api/types';
import { built, detail, revised, row } from '../pipeline/track.fixtures';
import { failureOf, plainReason } from './failure';

const network = { step: '1-clarify', findings: [{ ruleId: 'LLM-NETWORK-ERROR', severity: 'blocking' as const, path: '', message: 'Network error calling the LLM provider: fetch failed.' }] };

/** A summary with how the run ended, as the server and run-case record it (src/store/run-end.ts). */
const ended = (status: string, error: string | null, rows: RunSummary['rows'] = []) => ({ loop: null, status, rows, ...(error === null ? {} : { error }) }) as RunSummary;
const stopped = (over: Partial<RunDetail>) => failureOf(detail({ state: 'failed', phase: 'build', ...over }))!;

describe('failureOf', () => {
  it('a run that is done or waiting has no failure', () => {
    expect(failureOf(detail({ state: 'done' }))).toBeNull();
    expect(failureOf(detail({ state: 'awaiting_answers' }))).toBeNull();
  });

  it('a failed clarify phase: the plain reason, the raw code, and only a new run', () => {
    const f = failureOf(detail({ state: 'failed', phase: 'clarify', findings: [network], summary: { loop: null, rows: [row('0-input'), row('1-clarify', 's', false)] } }))!;
    expect(f).toMatchObject({ title: 'Run stopped at step 1-clarify', code: 'LLM-NETWORK-ERROR', recovery: 'new-run' });
    expect(f.reason).toBe('The pipeline could not reach the LLM provider (a network error).');
    expect(f.message).toBe('LLM-NETWORK-ERROR: Network error calling the LLM provider: fetch failed.');
    expect(f.hint).toContain('start a new run');
  });

  it('a build that stopped midway can run steps 2-9 again on the same run', () => {
    const f = failureOf(detail({ state: 'interrupted', phase: 'build', log: '' }))!;
    expect(f).toMatchObject({ title: 'Run stopped midway', recovery: 'rebuild' });
    expect(f.hint).toContain('run steps 2–9 again');
    expect(f.hint).not.toContain('new run');
  });

  it('a run that has a model is never built again: only a new run with its answers', () => {
    for (const state of ['failed', 'interrupted'] as const) {
      const f = failureOf({ ...built, state })!;
      expect(f.recovery, state).toBe('start-again');
      expect(f.hint, state).toContain('stays as it is until you change it in the review');
      expect(f.hint, state).toContain('start a new run with its answers');
      expect(f.hint, state).not.toContain('on the same run');
    }
  });

  it('a revision that was not made is not a failure of the run: its model is as it was, and the review card says why', () => {
    const revisionFailed = { revision: 3, error: 'The LLM provider did not answer in time.', at: '2026-12-29T03:22:00.000Z' };
    expect(failureOf({ ...revised, state: 'failed', phase: 'revise' })).toBeNull();
    expect(failureOf({ ...revised, state: 'interrupted', revisionFailed })).toBeNull();
    // The build itself had ended on a finding, or without a drawing: that still holds.
    const blocked = { ...built, state: 'failed' as const, revisionFailed, model: { ...built.model!, stopped: 'blocked' } };
    expect(failureOf(blocked)).not.toBeNull();
    expect(failureOf({ ...built, state: 'failed', hasSvg: false, revisionFailed })).not.toBeNull();
  });

  it('says how the run ended as it was recorded, not what an older line of the log says', () => {
    const log = "\n$ run-case clinic --phase build --run r1  (2026-12-27T10:00:00.000Z)\nError: the first build\n[exit 1]\n";
    const crash = stopped({ summary: ended('failed', 'TypeError: x is not a function'), log });
    expect(crash).toMatchObject({ title: 'Run stopped before writing its results', message: 'TypeError: x is not a function', reason: 'The run stopped on an error.', recovery: 'rebuild' });
    const stop = failureOf(detail({ state: 'interrupted', phase: 'build', summary: ended('stopped', 'The run was stopped.'), log }))!;
    expect(stop).toMatchObject({ title: 'Run stopped midway', message: 'The run was stopped.', reason: 'The run was stopped.', recovery: 'rebuild' });
  });

  it('a start that was refused says why once, in the words it was refused with', () => {
    const missing = 'Missing required environment variable(s): LLM_API_KEY. Copy .env.example to .env and fill them in.';
    expect(stopped({ phase: 'clarify', summary: ended('failed', missing) })).toMatchObject({
      title: 'Run could not start', message: missing, reason: missing, hint: 'This run cannot be continued: start a new run of the case to try again.',
    });
    expect(stopped({ summary: ended('failed', 'run-case was killed (SIGKILL).') }).title).toBe('Run stopped before writing its results');
  });

  it('a key the provider rejects: where to look', () => {
    const rejected = { step: '2-workflows', findings: [{ ruleId: 'LLM-HTTP-ERROR', severity: 'blocking' as const, path: '', message: 'LLM provider returned HTTP 401: Invalid Authentication.' }] };
    const f = stopped({ findings: [rejected], summary: ended('failed', null, [row('2-workflows', 's', false)]) });
    expect(f.reason).toBe('The LLM provider rejected the credentials.');
    expect(f.hint).toBe('Check LLM_API_KEY and LLM_BASE_URL in .env. This run keeps its step 1 answers: open step 1 and run steps 2–9 again from the bar at the bottom, on the same run.');
  });

  it('blames the step that failed, not a finding an earlier build of the run left behind', () => {
    const old = { step: '5-interactions/rev-0/relationships', findings: [{ ruleId: 'LLM-TIMEOUT', severity: 'blocking' as const, path: '', message: 'the first build' }] };
    const now = { step: '2-workflows', findings: [{ ruleId: 'LLM-HTTP-ERROR', severity: 'blocking' as const, path: '', message: 'HTTP 500' }] };
    const rows = [row('0-input'), row('1-clarify'), row('2-workflows', 's', false)];
    expect(stopped({ findings: [old, now], summary: ended('failed', null, rows) })).toMatchObject({ title: 'Run stopped at step 2-workflows', code: 'LLM-HTTP-ERROR' });
    // Stopped by the user while the second build was on step 2: nothing failed.
    const f = failureOf(detail({ state: 'interrupted', phase: 'build', findings: [old], summary: ended('stopped', 'The run was stopped.', rows.slice(0, 2)) }))!;
    expect(f).toMatchObject({ title: 'Run stopped midway', message: 'The run was stopped.', code: null });
    const inLoop = stopped({ findings: [old], summary: ended('failed', null, [row('4-mapping'), row('5-interactions@rev0', 's', false)]) });
    expect(inLoop).toMatchObject({ title: 'Run stopped at step 5-interactions@rev0', code: 'LLM-TIMEOUT' });
  });

  it('a step that ran but gave nothing to go on with is named', () => {
    expect(stopped({ summary: ended('failed', null, [row('0-input'), row('2-workflows', '0 ops, 0 wf, 0 data, 0 rules')]) })).toMatchObject({
      title: 'Run stopped after step 2-workflows', message: 'The step gave nothing to go on with: 0 ops, 0 wf, 0 data, 0 rules.',
    });
  });

  it('reads the log of a run made before endings were recorded: after the last start, and never a line of a stack', () => {
    const start = (n: number) => `\n$ run-case clinic --phase build --run r1  (2026-12-27T1${n}:00:00.000Z)\n`;
    const crash = 'Error: Missing required environment variable(s): LLM_API_KEY.\n    at loadConfig (config.ts:1:1) {\n  [cause]: Error: a cause\n    TypeError: deeper\n}\n[exit 1]\n';
    const old = (state: 'failed' | 'interrupted', log: string) => failureOf(detail({ state, phase: 'build', summary: null, log }))!.message;
    expect(old('interrupted', start(0) + crash)).toBe('Error: Missing required environment variable(s): LLM_API_KEY.');
    expect(old('interrupted', start(0) + crash + start(1) + 'step 2 …\n[exit SIGTERM]\n')).toMatch(/^The process of this run is gone/);
    expect(old('failed', '')).toBe('The run did not record why it ended.');
    // The start line itself may be cut off: the detail carries the end of a long log only.
    expect(old('failed', 'x\nError [TransformError]: Transform failed\n')).toBe('Error [TransformError]: Transform failed');
  });

  it('names a bad provider key', () => {
    expect(plainReason('LLM-HTTP-ERROR', 'HTTP 401 Invalid Authentication')).toContain('credentials');
    expect(plainReason('LLM-TIMEOUT', 'x')).toBe('The LLM provider did not answer in time.');
    expect(plainReason(null, 'TypeError: x')).toBe('The run stopped on an error.');
  });

  it('tells a used-up call limit from an answer that was cut off', () => {
    expect(plainReason('LLM-BUDGET', 'x')).toBe('The run used up its limit of LLM calls (LLM_MAX_CALLS).');
    expect(plainReason('LLM-TRUNCATED', 'x')).toBe('The LLM answer was cut off at the token limit.');
  });
});
