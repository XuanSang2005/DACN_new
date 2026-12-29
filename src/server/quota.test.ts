import { describe, expect, it, vi } from 'vitest';
import { MemoryUserStore } from '../store/memory-user-store.js';
import { limitsFromEnv, NO_LIMITS, RunQuota, waitText, type Limits, type Use } from './quota.js';

// How many runs a day (docs/adr/0022-invitation-code-and-daily-limits.md): the rule over a clock and a store. What the API
// makes of it is in limits.test.ts.

const HOUR = 60 * 60 * 1000;

describe('limitsFromEnv', () => {
  it('has no limit for a variable that is missing or empty', () => {
    expect(limitsFromEnv({})).toEqual(NO_LIMITS);
    expect(limitsFromEnv({ MAX_RUNS_PER_DAY: ' ', MAX_RUNS_PER_DAY_TOTAL: '' })).toEqual({ perUser: Infinity, total: Infinity });
    expect(limitsFromEnv({ MAX_RUNS_PER_DAY: ' 5 ', MAX_RUNS_PER_DAY_TOTAL: '20' })).toEqual({ perUser: 5, total: 20 });
  });

  it('refuses what is not a whole number of at least one, by name', () => {
    for (const value of ['five', '5 runs', '1.5', '0', '-1']) {
      expect(() => limitsFromEnv({ MAX_RUNS_PER_DAY: value }), value).toThrow('Environment variable MAX_RUNS_PER_DAY must be an integer >= 1.');
      expect(() => limitsFromEnv({ MAX_RUNS_PER_DAY_TOTAL: value }), value).toThrow('Environment variable MAX_RUNS_PER_DAY_TOTAL must be an integer >= 1.');
    }
  });
});

it('waitText rounds up to the minute', () => {
  expect([1, 60_000, 60_001, 59 * 60_000 + 1, 3 * HOUR + 20 * 60_000, 24 * HOUR].map(waitText)).toEqual(['1 min', '1 min', '2 min', '1 h', '3 h 20 min', '24 h']);
});

describe('RunQuota', () => {
  /** A quota on a clock that stands at 08:00 until it is moved, in hours. */
  function open(limits: Partial<Limits>) {
    const users = new MemoryUserStore();
    let time = Date.parse('2026-12-29T08:00:00Z');
    const quota = new RunQuota(users, { ...NO_LIMITS, ...limits }, () => new Date(time));
    const take = async (userId: string, runId: string, kind: Use['kind'], calls?: number) => (await quota.take(userId, { caseName: 'clinic', runId, kind, calls })).refused;
    const left = async (userId: string) => (await quota.left(userId))?.left;
    return { users, quota, take, left, later: (hours: number) => void (time += hours * HOUR), all: () => users.usesAfter(new Date(0)) };
  }
  const YOURS = (runs: string, wait: string) => `You have reached your limit of ${runs} in 24 hours. The next one is possible in ${wait}.`;
  const MORE = (runs: string, wait: string) => `This would count as one more run, and you have reached your limit of ${runs} in 24 hours. It is possible in ${wait}.`;
  /** The later stages of a run: a review of three rounds, the partitions, the count and the interfaces of 4.5, the facts of 4.8. */
  const LATER = [3, 1, 1, 1, 1];

  it('lets a user with a limit of 5 take 5 runs from the input to the deployment diagram, and no sixth', async () => {
    const { take, left } = open({ perUser: 5 });
    const runs = ['r1', 'r2', 'r3', 'r4', 'r5'];
    for (const run of runs) expect(await take('ann', run, 'clarify')).toBeNull();
    expect(await take('ann', 'r6', 'clarify')).toBe(YOURS('5 runs', '24 h'));
    for (const run of runs) {
      expect(await take('ann', run, 'build')).toBeNull();
      for (const calls of LATER) expect(await take('ann', run, 'call', calls)).toBeNull();
    }
    expect(await left('ann')).toBe(0);
    expect(await take('ann', 'r6', 'clarify')).toBe(YOURS('5 runs', '24 h'));
    expect(await take('bob', 'r7', 'clarify')).toBeNull();
  });

  it('covers a revision from a comment as well, with another review, a second round in 4.5 and the facts of 4.8 twice', async () => {
    const { take, left } = open({ perUser: 2 });
    for (const kind of ['clarify', 'build'] as const) await take('ann', 'r1', kind);
    await take('ann', 'r1', 'call', 3);
    await take('ann', 'r1', 'revise');
    for (const calls of [...LATER, 1, 1, 1]) await take('ann', 'r1', 'call', calls);
    expect(await left('ann')).toBe(1);
  });

  it('is not got round by the later stages, by revisions or by building again', async () => {
    /** How often `kind` fits on one run, for a user who may have two. */
    const fits = async (kind: Use['kind'], calls?: number) => {
      const { take, left } = open({ perUser: 2 });
      for (const first of ['clarify', 'build'] as const) expect(await take('ann', 'r1', first)).toBeNull();
      const lefts: number[] = [];
      let refused: string | null = null;
      while (refused === null && lefts.length < 100) {
        refused = await take('ann', 'r1', kind, calls);
        if (refused === null) lefts.push((await left('ann'))!);
      }
      expect(refused, kind).toBe(MORE('2 runs', '24 h'));
      return { covered: lefts.filter((n) => n === 1).length, asAnother: lefts.filter((n) => n === 0).length };
    };
    expect(await fits('call')).toEqual({ covered: 20, asAnother: 20 });
    expect(await fits('call', 3)).toEqual({ covered: 6, asAnother: 6 });
    expect(await fits('revise')).toEqual({ covered: 4, asAnother: 4 });
    expect(await fits('build')).toEqual({ covered: 0, asAnother: 1 });
  });

  it('counts every start, also of a run with the name of another one: the name is the moment it was started', async () => {
    const { take, left } = open({ perUser: 2 });
    for (let i = 0; i < 2; i += 1) expect(await take('ann', 'r1', 'clarify')).toBeNull();
    expect(await left('ann')).toBe(0);
  });

  it('counts a run for 24 hours from its start, whatever is done with it meanwhile', async () => {
    const { take, left, later } = open({ perUser: 1 });
    expect(await take('ann', 'r1', 'clarify')).toBeNull(); // 08:00
    later(7);
    expect(await take('ann', 'r1', 'build')).toBeNull();
    later(16.5);
    expect(await take('ann', 'r1', 'call')).toBeNull(); // 07:30
    expect(await take('ann', 'r2', 'clarify')).toBe(YOURS('1 run', '30 min'));
    later(0.5);
    expect(await left('ann')).toBe(1);
    expect(await take('ann', 'r2', 'clarify')).toBeNull();
  });

  it('counts a run that is worked on again another day on that day too', async () => {
    const { take, left, later } = open({ perUser: 2 });
    expect(await take('ann', 'r1', 'clarify')).toBeNull();
    later(30);
    expect(await left('ann')).toBe(2);
    expect(await take('ann', 'r1', 'build')).toBeNull();
    expect(await left('ann')).toBe(1);
    expect(await take('ann', 'r1', 'call')).toBeNull();
    expect(await left('ann')).toBe(1);
    expect(await take('ann', 'r2', 'clarify')).toBeNull();
    expect(await take('ann', 'old', 'call')).toBe(MORE('2 runs', '24 h')); // a run from before there were limits
  });

  it('says when the next run is possible, as the time moves on', async () => {
    const { take, later, quota } = open({ perUser: 2 });
    expect(await take('ann', 'r1', 'clarify')).toBeNull(); // 08:00
    later(3);
    expect(await take('ann', 'r2', 'clarify')).toBeNull(); // 11:00
    later(1);
    expect(await take('ann', 'r3', 'clarify')).toBe(YOURS('2 runs', '20 h'));
    expect(await quota.left('ann')).toEqual({ of: 'user', limit: 2, left: 0, nextAt: '2026-12-30T08:00:00.000Z' });
    later(19.75);
    expect(await take('ann', 'r3', 'clarify')).toBe(YOURS('2 runs', '15 min'));
    later(0.25);
    expect(await quota.left('ann')).toEqual({ of: 'user', limit: 2, left: 1, nextAt: null });
    expect(await take('ann', 'r3', 'clarify')).toBeNull();
    expect(await take('ann', 'r4', 'clarify')).toBe(YOURS('2 runs', '3 h'));
  });

  it('counts the runs of all users for the server, and names the user\'s own limit first', async () => {
    const { take, later, quota } = open({ perUser: 2, total: 3 });
    expect(await quota.left('bob')).toEqual({ of: 'user', limit: 2, left: 2, nextAt: null });
    expect(await take('ann', 'r1', 'clarify')).toBeNull();
    later(1);
    expect(await take('ann', 'r2', 'clarify')).toBeNull();
    expect(await quota.left('bob')).toEqual({ of: 'server', limit: 3, left: 1, nextAt: null });
    expect(await take('bob', 'r3', 'clarify')).toBeNull();
    expect(await take('bob', 'r4', 'clarify')).toBe('This server has reached its limit of 3 runs in 24 hours. The next one is possible in 23 h.');
    expect(await take('bob', 'r3', 'build')).toBeNull(); // what his run covers is his, whatever the others do
    expect(await take('bob', 'r3', 'build')).toBe('This would count as one more run, and this server has reached its limit of 3 runs in 24 hours. It is possible in 23 h.');
    expect(await take('ann', 'r5', 'clarify')).toBe(YOURS('2 runs', '23 h'));
    expect(await quota.left('bob')).toEqual({ of: 'server', limit: 3, left: 0, nextAt: '2026-12-30T08:00:00.000Z' });
  });

  it('says the time at which both limits allow it, whichever is the later', async () => {
    const { users, take, later, quota } = open({ perUser: 1, total: 2 });
    await take('ann', 'r1', 'clarify');
    later(1);
    await take('bob', 'r2', 'clarify');
    expect(await take('bob', 'r3', 'clarify')).toBe(YOURS('1 run', '24 h')); // the server has room in 23 h
    expect((await quota.left('bob'))?.nextAt).toBe('2026-12-30T09:00:00.000Z');
    const lowered = new RunQuota(users, { perUser: 1, total: 1 }, () => new Date('2026-12-29T09:00:00Z'));
    expect(await lowered.take('ann', { caseName: 'clinic', runId: 'r3', kind: 'clarify' })).toEqual({ refused: YOURS('1 run', '24 h') }); // hers is over in 23 h
  });

  it('forgets what was given back, and goes on with what is covered after a limit was lowered', async () => {
    const { users, quota, take, left, all } = open({ perUser: 2 });
    const andBack = async (runId: string, kind: Use['kind']) => {
      const taken = await quota.take('ann', { caseName: 'clinic', runId, kind });
      if (taken.refused !== null) throw new Error(taken.refused);
      await taken.giveBack();
    };
    await andBack('r1', 'clarify');
    expect(await all()).toEqual([]);
    await take('ann', 'r0', 'clarify');
    await andBack('r0', 'build'); // never began: the one the run covers is still to come
    expect(await take('ann', 'r0', 'build')).toBeNull();
    expect(await left('ann')).toBe(1);
    await take('ann', 'r1', 'clarify');
    expect(await left('ann')).toBe(0);
    const lowered = new RunQuota(users, { perUser: 1, total: Infinity }, () => new Date('2026-12-29T09:00:00Z'));
    expect((await lowered.take('ann', { caseName: 'clinic', runId: 'r1', kind: 'build' })).refused).toBeNull();
    expect((await lowered.left('ann'))?.left).toBe(0);
  });

  it('goes on when what never reached the model cannot be given back, and says so', async () => {
    const { users, quota } = open({ perUser: 1 });
    const taken = await quota.take('ann', { caseName: 'clinic', runId: 'r1', kind: 'clarify' });
    if (taken.refused !== null) throw new Error(taken.refused);
    users.removeUse = async () => { throw new Error('PostgreSQL is away'); };
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await taken.giveBack();
    expect(log).toHaveBeenCalledWith('clarify of clinic/r1 never reached the model and still counts: PostgreSQL is away');
    log.mockRestore();
  });

  it('lets one of two at the same moment through when there is room for one', async () => {
    const { quota, take, all } = open({ total: 1 });
    expect(await quota.left('ann')).toEqual({ of: 'server', limit: 1, left: 1, nextAt: null });
    const answers = await Promise.all([take('ann', 'r1', 'clarify'), take('bob', 'r2', 'clarify')]);
    expect(answers.filter((a) => a === null)).toHaveLength(1);
    expect(await all()).toHaveLength(1);
  });

  it('keeps counting after a restart: another quota on the same data', async () => {
    const { users, take } = open({ perUser: 1 });
    await take('ann', 'r1', 'clarify');
    const again = new RunQuota(users, { perUser: 1, total: Infinity }, () => new Date('2026-12-29T10:00:00Z'));
    expect((await again.take('ann', { caseName: 'clinic', runId: 'r1', kind: 'build' })).refused).toBeNull();
    expect((await again.take('ann', { caseName: 'clinic', runId: 'r2', kind: 'clarify' })).refused).toBe(YOURS('1 run', '22 h'));
  });

  it('records nothing without a limit', async () => {
    const { quota, take, all } = open({});
    for (let i = 0; i < 30; i += 1) expect(await take('ann', 'r1', 'build')).toBeNull();
    expect(await quota.left('ann')).toBeNull();
    expect(await all()).toEqual([]);
  });
});
