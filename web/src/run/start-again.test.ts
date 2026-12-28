import { describe, expect, it } from 'vitest';
import type { Review } from '../api/types';
import { built } from '../pipeline/track.fixtures';
import { carriedDrafts } from './start-again';

const answers = [{ question: 'Who may cancel?', requirementIds: ['R2'], answer: 'The patient.', issueId: 'I3' }];
const review = (decision: Review['decision'], comment: string | null, revision = 1): Review => ({ id: 'V1', revision, decision, comment, reviewedAt: '', stopped: 'no_issues', openIssueIds: [] });
const from = { ...built, run: '2026-12-26T06-51-03-380Z', answers };

describe('carriedDrafts', () => {
  it('takes the answers of the rejected run and what had to change, not its issue ids', () => {
    expect(carriedDrafts({ ...from, reviews: [review('reject', 'Split access control.')] })).toEqual({
      answers: {}, comment: '',
      carried: { run: '2026-12-26T06-51-03-380Z', after: 'rejected', change: 'Split access control.', answers: [{ question: 'Who may cancel?', answer: 'The patient.' }] },
    });
  });

  it('says that the run before stopped on an error, or was only the one to start from', () => {
    expect(carriedDrafts({ ...from, state: 'failed' }).carried).toMatchObject({ after: 'failed', change: '' });
    expect(carriedDrafts({ ...from, state: 'interrupted' }).carried).toMatchObject({ after: 'failed' });
    expect(carriedDrafts(from).carried).toMatchObject({ after: 'done' });
    // Only the last decision on the drawn revision counts.
    expect(carriedDrafts({ ...from, reviews: [review('reject', 'x'), review('accept', null)] }).carried).toMatchObject({ after: 'done', change: '' });
    expect(carriedDrafts({ ...from, reviews: [review('reject', 'x', 0)] }).carried).toMatchObject({ after: 'done', change: '' });
  });

  it('works for a run nobody answered', () => {
    expect(carriedDrafts({ ...from, answers: null }).carried).toMatchObject({ answers: [] });
  });
});
