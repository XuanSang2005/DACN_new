import { describe, expect, it } from 'vitest';
import { fmtTime } from '../../pipeline/format';
import { runsLeft } from './RunsLeft';

describe('runsLeft', () => {
  it('says how many runs are left today, of the user\'s own limit or of the server\'s', () => {
    expect(runsLeft({ of: 'user', limit: 5, left: 3, nextAt: null })).toBe('3 of 5 runs left today');
    expect(runsLeft({ of: 'user', limit: 1, left: 1, nextAt: null })).toBe('1 of 1 run left today');
    expect(runsLeft({ of: 'server', limit: 20, left: 2, nextAt: null })).toBe('2 of 20 runs left today on this server');
  });

  it('says from when the next one is possible once none is left', () => {
    const nextAt = '2026-12-30T08:00:00.000Z';
    expect(runsLeft({ of: 'user', limit: 5, left: 0, nextAt })).toBe(`0 of 5 runs left today; the next one is possible from ${fmtTime(nextAt)}`);
  });
});
