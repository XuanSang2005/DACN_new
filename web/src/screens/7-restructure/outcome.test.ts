import { describe, expect, it } from 'vitest';
import type { Change, RestructureOutput } from '../../api/types';
import { restructureOutcome } from './outcome';

const change = (kind: string, ...issueIds: string[]): Change => ({ id: `CHG-${kind}`, kind, subjectIds: [], reason: 'r', issueIds });
const out = (changes: Change[], issues: string[]) => ({ changes, issues: issues.map((id) => ({ id, source: 'concern', text: 't' })) }) as unknown as RestructureOutput;

describe('restructureOutcome', () => {
  it('biking2, revision 0: one change answers three issues, the other two became questions', () => {
    const o = restructureOutcome(out([change('add_responsibility', 'CN2', 'S17', 'M34'), change('ask_ba', 'CN1'), change('ask_ba', 'CN3')], ['CN1', 'CN2', 'CN3', 'S17', 'M34']));
    expect(o).toMatchObject({ changes: 1, changed: 3, asked: 2, declined: 0, open: 0 });
    expect(o.of('CN2')).toBe('changed');
    expect(o.of('CN1')).toBe('asked');
  });

  it('counts a declined issue as declined, and one nothing answers as open', () => {
    const o = restructureOutcome(out([change('decline', 'CH1'), change('move_operation', 'CN1')], ['CH1', 'CN1', 'S1']));
    expect(o).toMatchObject({ changes: 1, changed: 1, asked: 0, declined: 1, open: 1 });
    expect(o.of('S1')).toBe('open');
  });

  it('an issue that was changed and asked about counts once, as changed', () => {
    const o = restructureOutcome(out([change('ask_ba', 'CN1'), change('add_relationship', 'CN1')], ['CN1']));
    expect(o).toMatchObject({ changed: 1, asked: 0 });
  });
});
