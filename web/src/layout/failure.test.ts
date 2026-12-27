import { describe, expect, it } from 'vitest';
import { detail, row } from '../pipeline/track.fixtures';
import { failureOf, plainReason } from './failure';

const network = { step: '1-clarify', findings: [{ ruleId: 'LLM-NETWORK-ERROR', severity: 'blocking' as const, path: '', message: 'Network error calling the LLM provider: fetch failed.' }] };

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
