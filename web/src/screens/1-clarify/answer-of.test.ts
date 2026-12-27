import { describe, expect, it } from 'vitest';
import { answerOf } from './answer-of';

const issue = { id: 'I1', question: 'Who may cancel?' };
const open = { editable: true, drafts: {}, sent: [], carried: [] };

describe('answerOf', () => {
  it('takes the draft, else what was sent, else the answer carried over from the earlier run', () => {
    const carried = [{ question: 'Who may cancel?', answer: 'The patient.' }];
    const sent = [{ issueId: 'I1', question: 'Who may cancel?', answer: 'Staff.' }];
    expect(answerOf(issue, open)).toBe('');
    expect(answerOf(issue, { ...open, carried })).toBe('The patient.');
    expect(answerOf(issue, { ...open, carried, sent })).toBe('Staff.');
    expect(answerOf(issue, { ...open, carried, sent, drafts: { I1: 'Both.' } })).toBe('Both.');
  });

  it('keeps an answer the user took back empty', () => {
    expect(answerOf(issue, { ...open, drafts: { I1: '' }, carried: [{ question: 'Who may cancel?', answer: 'The patient.' }] })).toBe('');
  });

  it('matches a sent answer by its issue, or by the question when it has no issue', () => {
    expect(answerOf(issue, { ...open, sent: [{ issueId: 'I2', question: 'Who may cancel?', answer: 'Other issue.' }] })).toBe('');
    expect(answerOf(issue, { ...open, sent: [{ question: 'Who may cancel?', answer: 'Older run.' }] })).toBe('Older run.');
  });

  it('takes the same question in other spacing or case for the same, as the pipeline does', () => {
    expect(answerOf(issue, { ...open, sent: [{ question: ' who may  CANCEL? ', answer: 'From a file.' }] })).toBe('From a file.');
    expect(answerOf(issue, { ...open, carried: [{ question: 'Who may cancel? ', answer: 'Carried.' }] })).toBe('Carried.');
    expect(answerOf(issue, { ...open, sent: [{ question: 'Who may cancel a booking?', answer: 'Other question.' }] })).toBe('');
  });

  it('shows only what the run was built with once it takes no more answers', () => {
    const late = { ...open, editable: false, drafts: { I1: 'Typed too late.' }, carried: [{ question: 'Who may cancel?', answer: 'Not sent.' }] };
    expect(answerOf(issue, late)).toBe('');
    expect(answerOf(issue, { ...late, sent: [{ issueId: 'I1', question: 'Who may cancel?', answer: 'Staff.' }] })).toBe('Staff.');
  });
});
