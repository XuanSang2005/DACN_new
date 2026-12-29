import { describe, expect, it } from 'vitest';
import type { DecisionRecord, StyleStatus } from '../../api/types';
import { recomputeCost } from './recompute';

const decision = (over: Partial<DecisionRecord>): DecisionRecord =>
  ({ id: 'D1', decision: 'HUMAN_APPROVED', l1: 'layered', comment: null, recommendationHash: 'h', decidedAt: 't', current: true, ...over });
const cost = (decisions: DecisionRecord[], answers: number) => recomputeCost({ decisions, answers: Array.from({ length: answers }, () => ({}) as StyleStatus['answers'][number]) });

describe('what computing the style again costs', () => {
  it('is nothing while nobody decided on the result or answered a card', () => {
    expect(cost([], 0)).toBeNull();
    expect(cost([decision({ current: false })], 0)).toBeNull();
  });

  it('names the decision that would stop counting and the answers that go', () => {
    expect(cost([decision({})], 0)).toBe('Computing again replaces this result. The approval of Layered stops counting if the result changes; 4.7 and 4.8 then have to be computed again.');
    expect(cost([decision({ decision: 'HUMAN_NO_STYLE', l1: null })], 2))
      .toBe('Computing again replaces this result. The decision made on it stops counting if the result changes. The 2 saved answers on the cards will be cleared.');
    expect(cost([], 1)).toBe('Computing again replaces this result. The 1 saved answer on the cards will be cleared.');
  });
});
