import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';

// What the user typed or picked and has not sent yet, kept in the browser tab (sessionStorage), so a reload, a
// look at another screen or another run does not lose it. A draft has a name (`<case>/<run>/<form>`) and a key
// that says what it was made for (a round, a result); it is handed back only under the same key. A browser that
// refuses the storage keeps the drafts until the page is reloaded.

export interface DraftStore {
  getItem: (name: string) => string | null;
  setItem: (name: string, value: string) => void;
  removeItem: (name: string) => void;
  keys: () => string[];
}

const PREFIX = 'cms-draft:';
const page = new Map<string, string>();
/** Used when the browser refuses sessionStorage. */
const PAGE: DraftStore = {
  getItem: (name) => page.get(name) ?? null,
  setItem: (name, value) => void page.set(name, value),
  removeItem: (name) => void page.delete(name),
  keys: () => [...page.keys()],
};

function tabStore(): DraftStore {
  try {
    const tab = window.sessionStorage;
    return {
      getItem: (name) => tab.getItem(name),
      setItem: (name, value) => tab.setItem(name, value),
      removeItem: (name) => tab.removeItem(name),
      keys: () => Object.keys(tab),
    };
  } catch {
    return PAGE;
  }
}

export function saveDraft(name: string, key: string, draft: unknown, store: DraftStore = tabStore()): void {
  try {
    store.setItem(PREFIX + name, JSON.stringify({ key, draft }));
  } catch {
    // Full or refused: the draft stays in the form, only a reload loses it.
  }
}

/** The draft saved as `name` when it was made for `key`, else null. */
export function savedDraft<T>(name: string, key: string, store: DraftStore = tabStore()): T | null {
  try {
    const saved = JSON.parse(store.getItem(PREFIX + name) ?? 'null') as { key?: unknown; draft?: unknown } | null;
    return saved?.key === key ? (saved.draft as T) ?? null : null;
  } catch {
    return null;
  }
}

export const dropDraft = (name: string, store: DraftStore = tabStore()): void => store.removeItem(PREFIX + name);

/** Every draft of this tab, when the user signs out. */
export function dropAllDrafts(store: DraftStore = tabStore()): void {
  for (const name of store.keys()) if (name.startsWith(PREFIX)) store.removeItem(name);
}

export type SavedDraft<T> = [draft: T, set: Dispatch<SetStateAction<T>>, forget: () => void];

/**
 * State that starts from the saved draft, else from `start()`, and is saved on every change. Only a draft the user
 * changed is kept. `key` is read when the form mounts, so a form takes it as its React key too. `forget` drops the
 * draft once it was sent.
 */
export function useSavedDraft<T>(name: string, key: string, start: () => T): SavedDraft<T> {
  const [draft, setState] = useState<T>(() => savedDraft<T>(name, key) ?? start());
  const setDraft = useCallback<Dispatch<SetStateAction<T>>>((next) => setState((prev) => {
    const value = typeof next === 'function' ? (next as (prev: T) => T)(prev) : next;
    saveDraft(name, key, value);
    return value;
  }), [name, key]);
  const forget = useCallback(() => dropDraft(name), [name]);
  return [draft, setDraft, forget];
}
