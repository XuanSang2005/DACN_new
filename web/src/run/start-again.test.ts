import { describe, expect, it } from 'vitest';
import { carriedDrafts } from './start-again';

describe('carriedDrafts', () => {
  it('takes the answers of the rejected run and what had to change, not its issue ids', () => {
    const answers = [{ question: 'Who may cancel?', requirementIds: ['R2'], answer: 'The patient.', issueId: 'I3' }];
    expect(carriedDrafts({ run: '2026-12-26T06-51-03-380Z', answers }, 'Split access control.')).toEqual({
      answers: {}, comment: '',
      carried: { run: '2026-12-26T06-51-03-380Z', change: 'Split access control.', answers: [{ question: 'Who may cancel?', answer: 'The patient.' }] },
    });
  });

  it('works for a run nobody answered', () => {
    expect(carriedDrafts({ run: 'r1', answers: null }, '').carried).toEqual({ run: 'r1', change: '', answers: [] });
  });
});
