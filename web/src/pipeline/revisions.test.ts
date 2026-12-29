import { describe, expect, it } from 'vitest';
import type { Revision } from '../api/types';
import { makerOf, modelPath, noPassOn, originOf, passesOn, revisionLine } from './revisions';
import { built, detail, revision, revised, row } from './track.fixtures';

describe('modelPath', () => {
  it('is what the run detail says; revision 0 has no output of its own', () => {
    expect([0, 1, 2].map((rev) => modelPath(revised, rev))).toEqual([null, '7-restructure/rev-0/output.json', '9-review/revision-2/output.json']);
  });

  it('is the pass on the revision before, for a run from an older server', () => {
    expect([0, 1].map((rev) => modelPath(built, rev))).toEqual([null, '7-restructure/rev-0/output.json']);
  });
});

describe('passesOn', () => {
  const names = (run: typeof built, rev: number) => passesOn(run, rev).map((p) => p && `${p.name}: ${p.path}`);

  it('lists the passes of step 7, and ends with null on a revision nothing has worked on', () => {
    expect(names(built, 0)).toEqual(['pass 1: 7-restructure/rev-0/output.json']);
    expect(names(built, 1)).toEqual(['pass 1: 7-restructure/rev-0/output.json', null]);
  });

  it('lists what a person changed under the revision it made', () => {
    expect(names(revised, 1)).toEqual(['pass 1: 7-restructure/rev-0/output.json', 'revision 2: 9-review/revision-2/output.json']);
    expect(names(revised, 2)).toEqual(['pass 1: 7-restructure/rev-0/output.json', 'revision 2: 9-review/revision-2/output.json', null]);
  });

  it('keeps the last pass of the loop, which changed nothing, before what a person changed on the same revision', () => {
    const settled = { ...revised, summary: { loop: null, rows: [...revised.summary!.rows, row('7-restructure@rev1')] } };
    expect(names(settled, 1).slice(1)).toEqual(['pass 2: 7-restructure/rev-1/output.json', 'revision 2: 9-review/revision-2/output.json']);
  });
});

describe('who made the drawn revision', () => {
  const by = (over: Partial<Revision>) => ({ ...revised, revisions: [revision(0), revision(1), revision(2, { madeBy: 'reviewer', ...over })] });

  it('the pipeline: why its loop stopped', () => {
    expect(revisionLine(built)).toBe('1 · stopped: no issues left');
    expect(originOf(built)).toBe('The loop stopped: no issues left.');
  });

  it('a person: by hand or from a comment, who, and why', () => {
    expect(revisionLine(by({ kind: 'edits' }))).toBe('2 · changed by hand');
    expect(revisionLine(by({ kind: 'comment' }))).toBe('2 · from a comment');
    expect(originOf(by({ kind: 'edits', actor: 'An', note: 'Access control stands alone' }))).toBe('An made this revision by hand from revision 1: Access control stands alone.');
    expect(originOf(by({ kind: 'comment', actor: null, note: 'Who may cancel?' }))).toBe('A reviewer had this revision made from a comment on revision 1: Who may cancel?');
    expect(originOf(by({ kind: 'edits', actor: 'An', note: null }))).toBe('An made this revision by hand from revision 1.');
  });

  it('in the list of revisions: the pipeline and its pass, or the person and how', () => {
    const [first, second, third] = revised.revisions!;
    expect([first!, second!, third!, { ...third!, kind: 'comment' as const, actor: null }].map(makerOf)).toEqual(['The pipeline · first model', 'The pipeline · pass 1', 'An · by hand', 'A reviewer · from a comment']);
  });

  it('says so in plain words also when the server lists no revisions', () => {
    expect(revisionLine({ ...built, model: { ...built.model!, revision: 2, stopped: 'reviewer' } })).toBe('2 · stopped: changed by the reviewer');
  });
});

describe('noPassOn: why step 7 has nothing on a revision', () => {
  it('the loop stopped there', () => {
    const run = detail({ ...built, summary: { ...built.summary!, loop: { stopped: 'limit', revision: 1, openIssueIds: [] } } });
    expect(noPassOn(run, 1)).toBe('The loop stopped at revision 1: all restructure passes used. Step 8 draws this revision.');
    expect(noPassOn(built, 1)).toBe('The loop stopped at revision 1: no issues left. Step 8 draws this revision.');
  });

  it('the loop stopped there and a person went on from it: not the word of the model that is drawn now', () => {
    expect(noPassOn(revised, 1)).toBe('The loop stopped at revision 1. Revision 2 was made from it by a person: see Revisions under the diagram.');
    const limit = { ...revised, summary: { ...revised.summary!, loop: { stopped: 'limit', revision: 1, openIssueIds: [] } } };
    expect(noPassOn(limit, 1)).toBe('The loop stopped at revision 1: all restructure passes used. Revision 2 was made from it by a person: see Revisions under the diagram.');
  });

  it('a person made that revision: the loop does not run on it', () => {
    expect(noPassOn(revised, 2)).toBe('Revision 2 was made by a person, and the pipeline does not change it on its own. Step 8 draws this revision.');
  });
});
