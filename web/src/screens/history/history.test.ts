import { describe, expect, it } from 'vitest';
import type { RunHistory } from '../../api/types';
import { counts, matches, newestFirst, replies, shortModel, took } from './history';

const run = (over: Partial<RunHistory>): RunHistory => ({
  run: 'r', state: 'done', phase: 'all', startedAt: null, revision: null, stopped: null, decision: null,
  finishedAt: null, useCache: null, llmModel: null, cost: { calls: 0, tokens: 0, ms: 0 }, result: null, ...over,
});

describe('history', () => {
  it('counts a stopped run with the failed ones', () => {
    const runs = [run({ state: 'done' }), run({ state: 'failed' }), run({ state: 'interrupted' }), run({ state: 'awaiting_answers' })];
    expect(counts(runs)).toEqual({ all: 4, done: 1, awaiting_answers: 1, running: 0, failed: 2 });
    expect(runs.filter((r) => matches(r, 'failed')).map((r) => r.state)).toEqual(['failed', 'interrupted']);
    expect(runs.every((r) => matches(r, 'all'))).toBe(true);
  });

  it('lists the newest run first, by start time then by id', () => {
    const runs = [
      run({ run: 'a', startedAt: '2026-11-20T10:00:00.000Z' }),
      run({ run: 'b', startedAt: '2026-11-29T10:00:00.000Z' }),
      run({ run: '2026-11-01T00-00-00-000Z' }),
      run({ run: '2026-11-02T00-00-00-000Z' }),
    ];
    expect(newestFirst(runs).map((r) => r.run)).toEqual(['b', 'a', '2026-11-02T00-00-00-000Z', '2026-11-01T00-00-00-000Z']);
  });

  it('says whether the replies of the LLM were new', () => {
    const cost = (calls: number) => ({ calls, tokens: 100, ms: 1 });
    expect(replies(run({ useCache: false, cost: cost(9) }))).toBe('new calls');
    expect(replies(run({ useCache: true, cost: cost(0) }))).toBe('replies reused');
    expect(replies(run({ useCache: true, cost: cost(3) }))).toBe('some replies reused');
    expect(replies(run({ useCache: null }))).toBeNull();
  });

  it('writes how long a finished run took and shortens Claude model names', () => {
    expect(took(run({ startedAt: '2026-11-29T10:00:00.000Z', finishedAt: '2026-11-29T10:07:05.000Z' }))).toBe('7m 5s');
    expect(took(run({ startedAt: '2026-11-29T10:00:00.000Z' }))).toBeNull();
    expect(shortModel('claude-opus-5-5')).toBe('opus-5-5');
    expect(shortModel('kimi-k3')).toBe('kimi-k3');
    expect(shortModel(null)).toBeNull();
  });
});

describe('fmtMs', () => {
  it('rounds the seconds before splitting off the minutes', async () => {
    const { fmtMs } = await import('../../pipeline/format');
    expect(fmtMs(419_600)).toBe('7m 0s');
    expect(fmtMs(328_000)).toBe('5m 28s');
    expect(fmtMs(23_800)).toBe('23.8s');
    expect(fmtMs(0)).toBe('–');
  });
});
