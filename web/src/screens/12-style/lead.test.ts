import { describe, expect, it } from 'vitest';
import type { Bundle, L1Row, StyleRecommendation } from '../../api/types';
import { decisionOffer, leadVerdict } from './lead';

const bundle = (l1: string, b: number): Bundle => ({ id: l1, rank: 0, l1, uL1: b, q: b, b, quanta: [], flags: [] } as unknown as Bundle);
const row = (style: L1Row['style'], flags: string[] = []): L1Row => ({ style, rank: 0, n: 0, uL1: 0, flags });
const rec = (bundles: Bundle[], l1: L1Row[]): StyleRecommendation =>
  ({ state: 'RECOMMENDED', system: { id: 's', name: 's' }, assumptions: [], l1, top3: [], bundles, cards: [] }) as unknown as StyleRecommendation;

describe('leadVerdict', () => {
  it('clinic: 0.512 against 0.500 with low evidence is a weak lead, not a recommendation', () => {
    const v = leadVerdict(rec([bundle('microservices', 0.5119), bundle('layered', 0.5)], [row('microservices', ['LOW_EVIDENCE']), row('layered', ['LOW_EVIDENCE'])]));
    expect(v).toMatchObject({ kind: 'weak', lowEvidence: true, headline: 'Weak lead (Δ0.012, low evidence)' });
  });

  it('mama-crm: a gap under 0.01 is no clear winner', () => {
    const v = leadVerdict(rec([bundle('event_driven', 0.5495), bundle('microservices', 0.5436)], [row('event_driven', ['LOW_EVIDENCE'])]));
    expect(v.kind).toBe('none');
    expect(v.headline).toBe('No clear winner (Δ0.006, low evidence)');
  });

  it('decides at 0.01 as the stage does (STEP12-NO-CLEAR-WINNER): equal scores have no winner, a gap of 0.01 is only weak', () => {
    const kind = (first: number, second: number) => leadVerdict(rec([bundle('space_based', first), bundle('event_driven', second)], [row('space_based')])).kind;
    expect(kind(0.75, 0.75)).toBe('none');
    expect(kind(0.740125, 0.73025)).toBe('none');
    expect(kind(0.739875, 0.72975)).toBe('weak');
    // 0.01 in theory, 0.009999999999999898 after the float sums.
    expect(kind(0.5675, 0.5575000000000001)).toBe('weak');
  });

  it('a wide lead on rated evidence is recommended', () => {
    const v = leadVerdict(rec([bundle('layered', 0.7), bundle('pipeline', 0.6)], [row('layered')]));
    expect(v).toMatchObject({ kind: 'clear', headline: 'Recommended', lowEvidence: false });
  });

  it('a single bundle rests on its evidence alone', () => {
    expect(leadVerdict(rec([bundle('layered', 0.7)], [row('layered', ['LOW_EVIDENCE'])])).headline).toBe('Weak lead (low evidence)');
    expect(leadVerdict(rec([bundle('layered', 0.7)], [row('layered')])).kind).toBe('clear');
  });

  it('a result without enough evidence has no lead to speak of, however wide it is', () => {
    const wide = { ...rec([bundle('layered', 0.7), bundle('pipeline', 0.6)], [row('layered')]), state: 'NOT_ENOUGH_EVIDENCE' as const };
    expect(leadVerdict(wide)).toMatchObject({ kind: 'thin', headline: 'Not enough evidence' });
  });
});

describe('decisionOffer', () => {
  const ranked = rec([bundle('layered', 0.7), bundle('pipeline', 0.6)], [row('layered')]);

  it('approves the first bundle of a recommendation by default, and offers to go on without a style when no bundle wins', () => {
    expect(decisionOffer(ranked)).toEqual({ main: 'approve', approve: true, withoutStyle: false, picked: 'layered' });
    const tied = rec([bundle('layered', 0.503), bundle('pipeline', 0.5)], [row('layered')]);
    expect(decisionOffer(tied)).toEqual({ main: 'approve', approve: true, withoutStyle: true, picked: 'layered' });
  });

  it('goes on without a style first when the evidence is not enough: a bundle can be approved, and none is picked', () => {
    expect(decisionOffer({ ...ranked, state: 'NOT_ENOUGH_EVIDENCE' })).toEqual({ main: 'withoutStyle', approve: true, withoutStyle: true, picked: '' });
  });

  it('has nothing to approve on a result without a ranking', () => {
    expect(decisionOffer({ ...rec([], []), state: 'INCOMPATIBLE' })).toEqual({ main: 'withoutStyle', approve: false, withoutStyle: true, picked: '' });
  });
});
