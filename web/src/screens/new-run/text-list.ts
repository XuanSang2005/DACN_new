// What the keys and buttons of a list of texts do (TextList.tsx): the entries after it, and the one that gets the focus, so
// a keyboard user is never thrown out of the list.

export interface Step {
  items: string[];
  /** The entry to go to; null when none is left. */
  focus: number | null;
}

const blank = (text: string | undefined) => (text ?? '').trim() === '';

/** A blank entry at the end, or the one that is already there. */
export function add(items: readonly string[]): Step {
  const next = items.length > 0 && blank(items.at(-1)) ? [...items] : [...items, ''];
  return { items: next, focus: next.length - 1 };
}

/** The entry `at` taken out; the one before it is next, or the one that moves up. */
export function take(items: readonly string[], at: number): Step {
  const next = items.filter((_, i) => i !== at);
  return { items: next, focus: next.length === 0 ? null : Math.max(0, at - 1) };
}

/**
 * Enter goes on to a blank entry after this one, Backspace takes a blank entry out. Null: the key is the field's own
 * (Shift+Enter is a new line; an input method uses Enter to finish a letter, as with Vietnamese).
 */
export function onKey(items: readonly string[], at: number, { key, shiftKey, isComposing }: { key: string; shiftKey: boolean; isComposing: boolean }): Step | null {
  if (isComposing) return null;
  if (key === 'Backspace' && items[at] === '' && items.length > 1) return take(items, at);
  if (key !== 'Enter' || shiftKey) return null;
  if (blank(items[at])) return { items: [...items], focus: at };
  const after = at + 1;
  return { items: after < items.length && blank(items[after]) ? [...items] : [...items.slice(0, after), '', ...items.slice(after)], focus: after };
}

/** Several lines pasted into a blank entry become one entry each; null: the paste is the field's own. */
export function onPaste(items: readonly string[], at: number, text: string): Step | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  if (lines.length < 2 || !blank(items[at])) return null;
  return { items: [...items.slice(0, at), ...lines, ...items.slice(at + 1)], focus: at + lines.length - 1 };
}
