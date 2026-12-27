import { describe, expect, it } from 'vitest';
import type { CountOption, GuardResult, Leader, RoundView } from '../../api/types';
import { toGroups } from '../../ui';
import { savedDraft, saveDraft, type DraftStore } from '../../run/saved-draft';
import { pickBase, selectionDraftKey, startSelection, type SelectionDraft } from './selection-draft';

const ids = ['C1', 'C2', 'C3'];
const option = (label: 'A' | 'B' | 'C', groups: string[][]) => ({ option: label, k: groups.length, groups }) as CountOption;
const leader: Leader = { id: 'P001', k: 1, groups: [['C1', 'C2', 'C3']], groupNames: [], score: 0, origin: 'SOLVER' };
const round = (over: { options?: CountOption[]; leader?: Leader | null; guard?: GuardResult | null; round?: number } = {}) => ({
  round: over.round ?? 2,
  count: over.options ? { options: over.options, at: 'x' } : null,
  options: { leader: over.leader === undefined ? leader : over.leader },
  guard: over.guard ?? null,
}) as unknown as RoundView;
const guard = { groups: [['C1'], ['C2', 'C3']], status: 'PASSED', baseOption: 'B' } as GuardResult;

/** sessionStorage as far as the drafts use it. */
const memory = (): DraftStore => {
  const map = new Map<string, string>();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k), keys: () => [...map.keys()] };
};
const edited = (from: RoundView): SelectionDraft => ({ ...pickBase(startSelection(from, ids, 'An'), from, ids, 'leader'), rationale: 'One deployable is enough' });

describe('selection draft', () => {
  it('starts where the editor starts, with the round’s actor and no rationale', () => {
    const draft = startSelection(round({ options: [option('A', [['C1', 'C2'], ['C3']])] }), ids, 'An');
    expect(draft).toMatchObject({ base: 'A', actor: 'An', rationale: '' });
    expect(toGroups(draft.quanta, ids)).toEqual([['C1', 'C2'], ['C3']]);
  });

  it('picks another base without losing the actor and the rationale', () => {
    const from = round({ options: [option('A', [['C1', 'C2'], ['C3']]), option('B', [['C1'], ['C2'], ['C3']])] });
    const typed = { ...startSelection(from, ids, 'An'), rationale: 'Because' };
    const b = pickBase(typed, from, ids, 'B');
    expect(b).toMatchObject({ base: 'B', actor: 'An', rationale: 'Because' });
    expect(toGroups(b.quanta, ids)).toEqual([['C1'], ['C2'], ['C3']]);
    const l = pickBase(b, from, ids, 'leader');
    expect(l.base).toBeNull();
    expect(toGroups(l.quanta, ids)).toEqual([['C1', 'C2', 'C3']]);
    // An option that is not there changes nothing but the base the guard is told.
    expect(pickBase(typed, from, ids, 'C').quanta).toEqual(typed.quanta);
  });

  it('keeps the edited partition and rationale while the reviewer is on another step of the round', () => {
    const store = memory();
    const from = round({ options: [option('A', [['C1', 'C2'], ['C3']])] });
    const draft = edited(from);
    saveDraft('clinic/run-1', selectionDraftKey(1, from), draft, store);
    // Back on Select: the same round and options, the guard checked in between.
    const back = round({ options: [option('A', [['C3'], ['C2', 'C1']])], guard });
    expect(savedDraft('clinic/run-1', selectionDraftKey(1, back), store)).toEqual(draft);
    expect(savedDraft('clinic/run-2', selectionDraftKey(1, back), store)).toBeNull();
  });

  it('does not hand a draft built on old options, another leader, round or revision to the new ones', () => {
    const store = memory();
    const from = round({ options: [option('A', [['C1', 'C2'], ['C3']])] });
    saveDraft('clinic/run-1', selectionDraftKey(1, from), edited(from), store);
    const key = (next: RoundView, revision = 1) => selectionDraftKey(revision, next);
    expect(savedDraft('clinic/run-1', key(round({ options: [option('A', [['C1'], ['C2', 'C3']])] })), store)).toBeNull();
    expect(savedDraft('clinic/run-1', key(round({ options: [option('A', [['C1', 'C2'], ['C3']]), option('B', [['C1'], ['C2'], ['C3']])] })), store)).toBeNull();
    expect(savedDraft('clinic/run-1', key(round()), store)).toBeNull();
    expect(savedDraft('clinic/run-1', key(round({ options: [option('A', [['C1', 'C2'], ['C3']])], leader: { ...leader, groups: [['C1'], ['C2', 'C3']] } })), store)).toBeNull();
    expect(savedDraft('clinic/run-1', key(round({ options: [option('A', [['C1', 'C2'], ['C3']])], round: 3 })), store)).toBeNull();
    expect(savedDraft('clinic/run-1', key(from, 2), store)).toBeNull();
    expect(savedDraft('clinic/run-1', key(from), store)).not.toBeNull();
  });
});
