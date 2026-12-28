import { describe, expect, it } from 'vitest';
import type { CountOption, GuardResult } from '../../api/types';
import { draftFrom, toGroups } from '../../ui';
import { AXES, axisRows, groupLines } from './axes';
import { guardPasses, guardVerdict, initialSelection, labelLines, preferredOption, sameGroups } from './selection';

const vector = { syncCross: 1, dataSplit: 0, asyncShared: 2, characteristicSpread: 3, characteristicMix: 4 };
const guard = (over: Partial<GuardResult> = {}): GuardResult => ({
  groups: [['C1'], ['C2', 'C3']], k: 2, checkedAt: 'x', digest: 'd', status: 'PASSED', blocking: [], warnings: [], baseOption: 'B', ...over,
});

describe('selection editor', () => {
  it('compares groups regardless of order', () => {
    expect(sameGroups([['C3', 'C2'], ['C1']], [['C1'], ['C2', 'C3']])).toBe(true);
    expect(sameGroups([['C1', 'C2'], ['C3']], [['C1'], ['C2', 'C3']])).toBe(false);
  });

  it('lets Confirm through only after a passing guard on the same groups', () => {
    expect(guardPasses(guard(), [['C3', 'C2'], ['C1']])).toBe(true);
    expect(guardPasses(guard({ status: 'PASSED_WITH_WARNINGS' }), [['C1'], ['C2', 'C3']])).toBe(true);
    expect(guardPasses(guard({ status: 'BLOCKED' }), [['C1'], ['C2', 'C3']])).toBe(false);
    expect(guardPasses(guard(), [['C1', 'C2', 'C3']])).toBe(false);
    expect(guardPasses(null, [['C1']])).toBe(false);
  });

  it('starts from the last guard, else option A, else the leader', () => {
    const a = { option: 'A', groups: [['C1', 'C2', 'C3']] } as CountOption;
    const leader = { id: 'P001', k: 1, groups: [['C1', 'C2', 'C3']], groupNames: [], score: 0, origin: 'SOLVER' as const };
    expect(initialSelection(guard(), [a], leader)).toEqual({ base: 'B', groups: [['C1'], ['C2', 'C3']] });
    expect(initialSelection(null, [a], leader)).toEqual({ base: 'A', groups: [['C1', 'C2', 'C3']] });
    expect(initialSelection(null, [], leader)).toEqual({ base: null, groups: [['C1', 'C2', 'C3']] });
  });

  it('starts from the first option that is acceptable and passes the count guard, not from an unacceptable A', () => {
    const verdict = (acceptable: boolean) => ({ acceptable, tax: 0, taxedScore: 0, violations: [] });
    const option = (o: Partial<CountOption>) => ({ guardOk: true, ...o }) as CountOption;
    const a = option({ option: 'A', groups: [['C1', 'C2', 'C3']], acceptability: verdict(false) });
    const b = option({ option: 'B', groups: [['C1'], ['C2', 'C3']], acceptability: verdict(true), guardOk: false });
    const c = option({ option: 'C', groups: [['C1', 'C2'], ['C3']], acceptability: verdict(true) });
    expect(preferredOption([a, b, c])).toBe(c);
    expect(initialSelection(null, [a, b, c], null)).toEqual({ base: 'C', groups: [['C1', 'C2'], ['C3']] });
    // None is both acceptable and guard-passing, or the count was recorded before options carried a verdict: option A, as before.
    expect(preferredOption([a, b])).toBe(a);
    expect(preferredOption([option({ option: 'A' }), option({ option: 'B' })])?.option).toBe('A');
    expect(preferredOption([])).toBeUndefined();
  });

  it('turns the editor back into groups for the guard', () => {
    const ids = ['C1', 'C2', 'C3'];
    const draft = draftFrom(ids, [['C2', 'C3'], ['C1']]);
    expect(toGroups(draft, ids)).toEqual([['C2', 'C3'], ['C1']]);
  });
});

describe('guardVerdict', () => {
  const guard = (over: Partial<GuardResult>) => ({ status: 'PASSED', blocking: [], warnings: [], ...over }) as GuardResult;
  const acceptability = (acceptable: boolean) => ({ acceptable, tax: acceptable ? 0 : 2000, taxedScore: 0, violations: [] });

  it('never calls a partition that breaks a quantum rule passed', () => {
    expect(guardVerdict(guard({ status: 'PASSED_WITH_WARNINGS', acceptability: acceptability(false) }))).toMatchObject({ text: 'Allowed, but it breaks a quantum rule', tone: 'bad' });
    expect(guardVerdict(guard({ status: 'PASSED_WITH_WARNINGS', acceptability: acceptability(true) }))).toMatchObject({ text: 'Check passed with warnings', tone: 'warn' });
    expect(guardVerdict(guard({ acceptability: acceptability(true) }))).toMatchObject({ text: 'Check passed', tone: 'ok' });
    expect(guardVerdict(guard({ status: 'BLOCKED' }))).toMatchObject({ text: 'Check failed', tone: 'bad' });
    // A check stored before it carried the verdict.
    expect(guardVerdict(guard({ status: 'PASSED_WITH_WARNINGS' }))).toMatchObject({ text: 'Check passed with warnings' });
  });
});

describe('labelLines', () => {
  const names = new Map([['C3', 'Activity Gallery'], ['C4', 'Location Tracking']]);

  it('joins labels that change the count in the same way: a need on the whole system is on every component', () => {
    const on = (characteristic: string, k: number, ...ids: string[]) => ids.map((componentId) => ({ componentId, characteristic, labelIds: ['CH1'], k }));
    const changes = [...on('Performance efficiency', 1, 'C4'), ...on('Flexibility', 3, 'C3', 'C4'), ...on('Maintainability', 3, 'C3', 'C4'), ...on('Security', 3, 'C3')];
    expect(labelLines({ checked: 9, changes }, 2, names)).toEqual([
      'Without Performance efficiency on Location Tracking, the leading partition has 1 quantum instead of 2.',
      'Without any one of Flexibility and Maintainability on any one of Activity Gallery and Location Tracking, the leading partition has 3 quanta instead of 2.',
      'Without Security on Activity Gallery, the leading partition has 3 quanta instead of 2.',
    ]);
  });

  it('says in one sentence per label what the count of the leader would be without it, with names instead of ids', () => {
    const changes = [
      { componentId: 'C4', characteristic: 'Performance efficiency', labelIds: ['CH12'], k: 1 },
      { componentId: 'C3', characteristic: 'Security', labelIds: ['CH10', 'CH11'], k: 3 },
    ];
    expect(labelLines({ checked: 5, changes }, 2, names)).toEqual([
      'Without Performance efficiency on Location Tracking, the leading partition has 1 quantum instead of 2.',
      'Without Security on Activity Gallery, the leading partition has 3 quanta instead of 2.',
    ]);
  });

  it('says so in one line when no single label changes the count, and nothing when it was not worked out', () => {
    expect(labelLines({ checked: 13, changes: [] }, 1, names)).toEqual(['No single label changes how many quanta the leading partition has (13 checked).']);
    expect(labelLines(null, 2, names)).toEqual([]);
  });
});

describe('axes', () => {
  it('labels the five axes in solver order with their weights', () => {
    expect(axisRows(vector).map((r) => [r.label, r.value])).toEqual([
      ['SYNC across boundary', 1], ['Data split', 0], ['ASYNC kept shared', 2], ['Characteristic spread', 3], ['Characteristic mix', 4],
    ]);
    expect(AXES.map((a) => a.weight)).toEqual([3, 6, 1, 2, 2]);
  });

  it('writes each quantum with component names', () => {
    expect(groupLines([['C1'], ['C2', 'C9']], new Map([['C1', 'Booking'], ['C2', 'Access']]))).toEqual(['Q1: Booking', 'Q2: Access, C9']);
  });
});
