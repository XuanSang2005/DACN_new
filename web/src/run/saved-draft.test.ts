import { describe, expect, it } from 'vitest';
import { dropAllDrafts, dropDraft, savedDraft, saveDraft, type DraftStore } from './saved-draft';

/** sessionStorage as far as the drafts use it. */
function memory(): DraftStore & { size: () => number } {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    keys: () => [...map.keys()],
    size: () => map.size,
  };
}

describe('saved drafts', () => {
  it('gives back what was typed, also to a page that has just been reloaded', () => {
    const store = memory();
    saveDraft('clinic/r1/answers', '1', { answers: { I1: 'Only patients.' } }, store);
    expect(savedDraft('clinic/r1/answers', '1', store)).toEqual({ answers: { I1: 'Only patients.' } });
    expect(savedDraft('clinic/r2/answers', '1', store)).toBeNull();
  });

  it('is handed back only for what it was made for', () => {
    const store = memory();
    saveDraft('clinic/r1/round', '2/1', { rationale: 'why' }, store);
    expect(savedDraft('clinic/r1/round', '2/2', store)).toBeNull();
    expect(savedDraft('clinic/r1/round', '2/1', store)).toEqual({ rationale: 'why' });
  });

  it('is gone once it was sent, and all of them once the user signs out', () => {
    const store = memory();
    store.setItem('other', 'kept');
    saveDraft('a', 'k', 1, store);
    saveDraft('b', 'k', 2, store);
    dropDraft('a', store);
    expect(savedDraft('a', 'k', store)).toBeNull();
    dropAllDrafts(store);
    expect(savedDraft('b', 'k', store)).toBeNull();
    expect(store.getItem('other')).toBe('kept');
  });

  it('never breaks the page: a full or refused storage and a damaged entry read as no draft', () => {
    const refused: DraftStore = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); }, removeItem: () => undefined, keys: () => [] };
    expect(() => saveDraft('a', 'k', 1, refused)).not.toThrow();
    expect(savedDraft('a', 'k', refused)).toBeNull();
    const store = memory();
    saveDraft('a', 'k', 1, store);
    store.setItem(store.keys()[0]!, '{"key":');
    expect(savedDraft('a', 'k', store)).toBeNull();
  });
});
