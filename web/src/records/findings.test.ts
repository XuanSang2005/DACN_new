import { describe, expect, it } from 'vitest';
import { findingRevision, revisionCounts, runFindings } from './findings';

const f = (ruleId: string) => ({ ruleId, severity: 'info' as const, path: '', message: 'm' });

describe('findingRevision', () => {
  it('reads the rev-<n> of a loop step or stage folder', () => {
    expect(findingRevision('5-interactions/rev-1', 2)).toBe(1);
    expect(findingRevision('7-restructure/rev-0', 2)).toBe(0);
    expect(findingRevision('12-style/rev-2', 2)).toBe(2);
    expect(findingRevision('9-review/revision-3/patch', 4)).toBe(3);
  });
  it('puts steps 0-4 in revision 0 and other folders in the current revision', () => {
    expect(findingRevision('1-clarify', 2)).toBe(0);
    expect(findingRevision('3-components', 2)).toBe(0);
    expect(findingRevision('8-render', 2)).toBe(2);
  });
  it('does not take a word that only contains rev- for a revision', () => {
    expect(findingRevision('9-preview-1', 3)).toBe(3);
  });
});

describe('runFindings and revisionCounts', () => {
  it('flattens the groups with their origin and counts per revision, newest first', () => {
    const all = runFindings([
      { step: '3-components', findings: [f('A'), f('B')] },
      { step: '5-interactions/rev-1', findings: [f('C')] },
      { step: '5-interactions/rev-2', findings: [f('D')] },
      { step: '8-render', findings: [f('E')] },
    ], 2);
    expect(all.map((x) => [x.ruleId, x.where, x.revision])).toEqual([
      ['A', '3-components', 0], ['B', '3-components', 0], ['C', '5-interactions/rev-1', 1], ['D', '5-interactions/rev-2', 2], ['E', '8-render', 2],
    ]);
    expect(revisionCounts(all)).toEqual([{ revision: 2, count: 2 }, { revision: 1, count: 1 }, { revision: 0, count: 2 }]);
  });

  it('leaves out what is about a revision that is not there: one being made from a comment, or one that never was', () => {
    expect(runFindings([{ step: '5-interactions/rev-2', findings: [f('D')] }, { step: '5-interactions/rev-3', findings: [f('F')] }], 2).map((x) => x.ruleId)).toEqual(['D']);
  });
});
