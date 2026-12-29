import { describe, expect, it } from 'vitest';
import { nextStep, pendingOf, revising, revisionsOf, rowOf, statusOf, STOP_LABEL } from './status';
import { built, detail, REVISE, revised, row } from './track.fixtures';

const running = (rows: string[], loop: { stopped: string; revision: number; openIssueIds: string[] } | null = null) =>
  detail({ state: 'running', summary: { loop, rows: rows.map((r) => row(r)) } });
const TO_LOOP = ['0-input', '1-clarify', '2-workflows', '3-components', '4-mapping'];

describe('a step with no output yet', () => {
  it('is running, still ahead, or not part of a run that ended', () => {
    const on3 = running(['0-input', '1-clarify', '2-workflows']);
    expect([pendingOf(on3, '3-components'), pendingOf(on3, '4-mapping')]).toEqual(['running', 'ahead']);
    expect(pendingOf({ ...on3, state: 'failed' }, '3-components')).toBeNull();
  });

  it('in the loop: step 7 has not stopped while steps 5 and 6 look at the new revision', () => {
    const on6 = running([...TO_LOOP, '5-interactions@rev0', '6-characteristics@rev0', '7-restructure@rev0', '5-interactions@rev1']);
    expect([pendingOf(on6, '6-characteristics'), pendingOf(on6, '7-restructure')]).toEqual(['running', 'ahead']);
  });

  it('once the loop has stopped the run draws the diagram, and step 7 did not run on the last revision', () => {
    const drawing = running([...TO_LOOP, '5-interactions@rev0', '6-characteristics@rev0'], { stopped: 'no_issues', revision: 0, openIssueIds: [] });
    expect(nextStep(drawing)).toBe('8-render');
    expect(pendingOf(drawing, '7-restructure')).toBeNull();
    expect(pendingOf(drawing, '8-render')).toBe('running');
  });
});

describe('while a comment is made into a revision', () => {
  /** On revision 2, made by hand before; the job makes revision 3 and has done `steps` of it. */
  const making = (...steps: string[]) => ({ ...revised, state: 'running' as const, job: REVISE, summary: { loop: null, rows: [...revised.summary!.rows, ...steps.map((s) => row(`${s}@rev3`))] } });

  it('is a run that is running with its model there, not a build', () => {
    expect([revising(making()), revising({ ...making(), job: null })]).toEqual([true, true]);
    expect([revising(revised), revising(running(TO_LOOP))]).toEqual([false, false]);
    // The last moment of a build: the model is stored, the job is still the build.
    expect(revising({ ...built, state: 'running', job: { ...REVISE, phase: 'build' } })).toBe(false);
  });

  it('is on the review, then on steps 5 and 6 of the new revision, then on the drawing', () => {
    expect([making(), making('9-review'), making('9-review', '5-interactions'), making('9-review', '5-interactions', '6-characteristics')].map(nextStep))
      .toEqual(['9-review', '5-interactions', '6-characteristics', '8-render']);
  });

  it('shows the step it is on as running and leaves the others as they are; step 7 is no part of it', () => {
    const on5 = making('9-review');
    expect((['4-mapping', '5-interactions', '6-characteristics', '7-restructure', '8-render'] as const).map((k) => statusOf(on5, k))).toEqual(['done', 'running', 'done', 'done', 'done']);
    // Nothing is to be decided before the revision is there, whichever step is on.
    expect([making(), on5, making('9-review', '5-interactions', '6-characteristics')].map((d) => statusOf(d, '9-review'))).toEqual(['running', 'running', 'running']);
    expect((['5-interactions', '6-characteristics', '7-restructure', '8-render'] as const).map((k) => pendingOf(on5, k))).toEqual(['running', 'ahead', null, 'ahead']);
  });

  it('counts for no step before it is there: its records are stored with its model, at the end', () => {
    const on6 = making('9-review', '5-interactions');
    expect(revisionsOf(on6, '5-interactions')).toEqual([0, 1, 2]);
    expect(rowOf(on6, '5-interactions', 3)).toBeUndefined();
    expect(statusOf(on6, '5-interactions')).toBe('done');
  });
});

describe('a revision that was started and never made', () => {
  it('leaves the run as it was: its rows count for no step', () => {
    const failed = { ...revised, summary: { loop: null, rows: [...revised.summary!.rows, row('9-review@rev3'), row('5-interactions@rev3', '', false)] } };
    expect(statusOf(failed, '5-interactions')).toBe('done');
    expect(revisionsOf(failed, '5-interactions')).toEqual([0, 1, 2]);
    expect(rowOf(failed, '5-interactions', 3)).toBeUndefined();
    expect(rowOf(failed, '5-interactions', 2)).toBeDefined();
  });

  it('a build that has no model yet keeps every row', () => {
    const stopped = detail({ state: 'failed', summary: { loop: null, rows: [row('5-interactions@rev0'), row('5-interactions@rev1', '', false)] } });
    expect(statusOf(stopped, '5-interactions')).toBe('failed');
  });
});

describe('why the loop stopped', () => {
  it('has words for a revision that a person made', () => {
    expect(STOP_LABEL.reviewer).toBe('changed by the reviewer');
  });

  it('names no number of passes: stored runs had a limit of two, newer ones have three', () => {
    expect(STOP_LABEL.limit).toBe('all restructure passes used');
  });
});
