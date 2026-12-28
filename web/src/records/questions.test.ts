import { describe, expect, it } from 'vitest';
import type { OpenQuestion } from '../api/types';
import { questionCounts, stillOpen } from './questions';

const question = (id: string, componentIds: string[]) => ({ id, componentIds }) as OpenQuestion;

describe('questionCounts', () => {
  it('counts the open questions that touch each component, whichever step asked them', () => {
    const counts = questionCounts([question('I1', ['C1', 'C2']), question('I2', []), question('RQ1', ['C1']), question('CH4', ['C2', 'C3'])]);
    expect([...counts]).toEqual([['C1', 2], ['C2', 2], ['C3', 1]]);
    expect(questionCounts(undefined).size).toBe(0);
  });
});

describe('stillOpen', () => {
  it('says in one phrase what accepting would leave open', () => {
    expect(stillOpen(5, 9)).toBe('5 issues and 9 questions are still open');
    expect(stillOpen(0, 1)).toBe('1 question is still open');
    expect(stillOpen(1, 0)).toBe('1 issue is still open');
    expect(stillOpen(1, 1)).toBe('1 issue and 1 question are still open');
    expect(stillOpen(0, 0)).toBeNull();
  });
});
