import { createElement } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Review, RunDetail } from '../api/types';
import { built, REVISE, revised } from '../pipeline/track.fixtures';
import { onRun, textOf } from '../run/draw.fixtures';
import { modelDraftOf } from '../run/model-draft';
import { dropAllDrafts, saveDraft } from '../run/saved-draft';
import { ReviewCard } from './ReviewCard';

const card = (run: RunDetail) => onRun(run, createElement(ReviewCard, { editor: 'edit-model' }));
const review = (decision: Review['decision'], comment: string | null, revision = 1): Review => ({ id: 'V1', revision, decision, comment, reviewedAt: '2026-12-29T03:00:00.000Z', stopped: 'no_issues', openIssueIds: [] });
/** The buttons of the card, and which one stands out. */
const buttons = (html: string) => [...html.matchAll(/<button[^>]*class="([^"]*)"[^>]*>(.*?)<\/button>/g)].map(([, look, text]) => `${textOf(text!)}${look!.includes('bg-accent ') ? ' (main)' : ''}`);

beforeEach(() => dropAllDrafts());

describe('the review card', () => {
  it('offers to accept the revision, and beside it two ways to change it', () => {
    expect(buttons(card(built)).slice(0, 3)).toEqual(['Accept revision 1 (main)', 'Edit the model', 'Say what must change']);
    expect(textOf(card(built))).not.toContain('WHAT MUST CHANGE');
    expect(card({ ...built, package: { ...built.package!, rendered: false } })).toBe('');
  });

  it('after a rejection: its comment is there, and the next revision is made from it', () => {
    const html = card({ ...built, reviews: [review('reject', 'Split access control.')] });
    expect(html).toMatch(/<textarea[^>]*>Split access control\.<\/textarea>/);
    expect(buttons(html).slice(0, 3)).toEqual(['Make revision 2 from this comment (main)', 'Edit the model', 'Start a new run with these answers →']);
    expect(textOf(html)).toContain('a few LLM calls, about 1 to 3 minutes. Revision 1 stays as it is.');
    // Said once: in the box. The log under it is folded.
    expect(html.slice(0, html.indexOf('History')).match(/Split access control/g)).toHaveLength(1);
  });

  it('what was typed since takes the place of what the rejection said, for that revision only', () => {
    saveDraft('clinic/r1/drafts', '1', { answers: {}, comment: '', change: { base: 1, text: 'Two components, not one.' } });
    const rejected = [review('reject', 'Split access control.')];
    expect(card({ ...built, reviews: rejected })).toContain('Two components, not one.</textarea>');
    expect(card({ ...revised, reviews: [review('reject', 'Too coarse.', 2)] })).toContain('Too coarse.</textarea>');
  });

  it('what must change is still there after a revision by hand, and gone once a comment made one', () => {
    // Step 7 declines a new name: the reviewer gives it by hand, and the rest of the comment is still to be carried out.
    saveDraft('clinic/r1/drafts', '1', { answers: {}, comment: '', change: { base: 1, text: 'Split access control.' } });
    const failed = { revisionFailed: { revision: 3, error: 'It was stopped.', at: '2026-12-29T04:00:00.000Z' } };
    const made = (kind: 'edits' | 'comment'): RunDetail => ({ ...revised, ...failed, revisions: revised.revisions!.map((r) => (r.revision === 2 ? { ...r, kind } : r)) });
    expect(card(made('edits'))).toContain('Split access control.</textarea>');
    expect(card(made('comment'))).not.toContain('Split access control.</textarea>');
  });

  it('says what of the comment was not carried out, until the reviewer has changed the model again', () => {
    const declined = { id: 'CHG2', kind: 'decline', subjectIds: ['SA1'], reason: 'Another name has to be edited by hand.', issueIds: ['SA1'] };
    const made = (kind: 'edits' | 'comment', changes = [declined]): RunDetail => ({ ...revised, revisions: revised.revisions!.map((r) => (r.revision === 2 ? { ...r, kind, changes } : r)) });
    expect(textOf(card(made('comment')))).toContain('Part of the comment was not carried out Another name has to be edited by hand.');
    // A part that waits for an answer was not carried out either.
    expect(textOf(card(made('comment', [{ ...declined, kind: 'ask_ba', reason: 'Nobody has said how long.' }])))).toContain('Part of the comment was not carried out Nobody has said how long.');
    expect(textOf(card(made('comment', [])))).not.toContain('not carried out');
    expect(textOf(card(made('edits')))).not.toContain('not carried out');
  });

  it('an accepted revision can still be changed, but not by accident: folded, and with what it costs', () => {
    const html = card({ ...built, reviews: [review('accept', 'Fine.')] });
    expect(buttons(html).filter((b) => b.endsWith('(main)'))).toEqual([]);
    expect(textOf(html)).toContain('Change the model or the decision Another revision needs its own review, and stages 4.5 to 4.8 start again on it.');
  });

  it('while the revision is made there is nothing to decide', () => {
    saveDraft('clinic/r1/drafts', '1', { answers: {}, comment: '', change: { base: 2, text: 'Split access control.' } });
    const issue = { id: 'CN1', kind: 'too broad', text: 'It does two things.', componentIds: [] };
    const html = card({ ...revised, state: 'running', job: REVISE, openIssues: [issue] });
    expect(textOf(html)).toContain('9 · Review rev 2 Making revision 3 from your comment “Split access control.” It takes about 1 to 3 minutes. 1 issue is still open');
    expect(textOf(html)).not.toMatch(/Awaiting decision|accepting leaves/);
    expect(buttons(html)).toEqual([]);
    // What was decided on the revision that is still on screen stands.
    expect(textOf(card({ ...revised, state: 'running', job: REVISE, reviews: [review('accept', null, 2)] }))).toMatch(/^9 · Review rev 2 ✓ Accepted · rev 2 .* Making revision 3/);
  });

  it('a comment that made no revision is open again, with the reason', () => {
    saveDraft('clinic/r1/drafts', '1', { answers: {}, comment: '', change: { base: 2, text: 'Make it better.' } });
    const failed = { ...revised, revisionFailed: { revision: 3, error: 'The comment led to no change.', at: '2026-12-29T03:22:00.000Z' } };
    expect(textOf(card(failed))).toContain('Revision 3 was not made. The comment led to no change. The model is as it was. Send the comment again, or change it first.');
    expect(card(failed)).toContain('Make it better.</textarea>');
    // It is about the next revision; once that is there, by hand for one, it is history.
    expect(textOf(card({ ...failed, revisionFailed: { ...failed.revisionFailed, revision: 2 } }))).not.toContain('was not made');
  });

  it('on an accepted revision too the reason is in sight, not in a closed fold', () => {
    const fold = (run: RunDetail) => /<details[^>]*>(?=<summary[^>]*>Change the model)/.exec(card(run))![0];
    const accepted = { ...revised, reviews: [review('accept', null, 2)] };
    expect(fold(accepted)).not.toContain('open');
    expect(fold({ ...accepted, revisionFailed: { revision: 3, error: 'The run was stopped.', at: '2026-12-29T03:22:00.000Z' } })).toContain('open');
  });

  it('says why the comment cannot be sent while the platform works on another run', () => {
    const waiting = { ...built, reviews: [review('reject', 'Split access control.')], job: { ...REVISE, runId: 'r9', phase: 'build' as const } };
    expect(card(waiting)).toMatch(/<button[^>]*disabled=""[^>]*>Make revision 2 from this comment/);
    expect(textOf(card(waiting))).toContain('Another run is in progress: this can start when it has finished.');
  });

  it('says who made the revision, and that changes wait in the editor', () => {
    saveDraft(modelDraftOf('clinic', 'r1'), '1', { base: 2, edits: [{}, {}], note: '' });
    expect(textOf(card(revised))).toContain('An made this revision by hand from revision 1: Access control stands alone.');
    expect(textOf(card(revised))).toContain('2 changes wait in the editor, not saved yet.');
  });
});
