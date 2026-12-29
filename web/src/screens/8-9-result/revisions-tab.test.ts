import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { revised, revision } from '../../pipeline/track.fixtures';
import { onRun, textOf } from '../../run/draw.fixtures';
import { RevisionsTab } from './RevisionsTab';

const change = (kind: string, id: string) => ({ id, kind, subjectIds: ['C1'], reason: 'r', issueIds: [] });
const run = {
  ...revised,
  revisions: [revision(0), revision(1, { hasDiagram: true, changes: [change('add_responsibility', 'CHG1'), change('decline', 'CHG2')] }), revised.revisions![2]!],
  reviews: [{ id: 'V1', revision: 1, decision: 'reject' as const, comment: 'No.', reviewedAt: '2026-12-29T03:00:00.000Z', stopped: 'no_issues', openIssueIds: [] }],
};
const tab = (shown: number | null) => onRun(run, createElement(RevisionsTab, { shown, onShow: () => undefined }));

describe('the revisions of a run', () => {
  it('lists the newest first: who made it and why, or how much a pass changed, and what was decided on it', () => {
    const lines = [...tab(null).matchAll(/<li[^>]*>(.*?)<\/li>/g)].map((m) => textOf(m[1]!));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^2 An · by hand 29 Dec .* · Access control stands alone$/);
    // An issue that was declined changed nothing.
    expect(lines.slice(1)).toEqual(['1 The pipeline · pass 1 1 change rejected', '0 The pipeline · first model components of step 3, dependencies of step 5']);
  });

  it('of one made from a comment, also says what was not carried out: the reviewer has to do it by hand', () => {
    const declined = { ...change('decline', 'CHG2'), reason: 'Another name has to be edited by hand.' };
    const from = (kind: 'comment' | null) => ({ ...run, revisions: run.revisions.map((r) => (r.revision === 2 ? { ...r, kind, madeBy: kind ? 'reviewer' as const : 'pipeline' as const, changes: [change('add_responsibility', 'CHG1'), declined] } : r)) });
    const shown = (kind: 'comment' | null) => textOf(onRun(from(kind), createElement(RevisionsTab, { shown: null, onShow: () => undefined })));
    expect(shown('comment')).toContain('NOT CARRIED OUT Another name has to be edited by hand.');
    // Of a pass of the loop: an issue it declined is on the screen of step 7, and stays settled.
    expect(shown(null)).not.toContain('NOT CARRIED OUT');
  });

  it('opens on the current one, which has no other drawing to show; an earlier one has its own', () => {
    expect(textOf(tab(null))).toContain('REVISION 2 · CURRENT An · by hand Access control stands alone');
    expect(textOf(tab(null))).not.toContain('Show its drawing');
    expect(textOf(tab(1))).toContain('REVISION 1 The pipeline · pass 1 Back to the current drawing');
  });
});
