import { describe, expect, it } from 'vitest';
import { add, onKey, onPaste, take } from './text-list';

const key = (name: string, more: Partial<{ shiftKey: boolean; isComposing: boolean }> = {}) => ({ key: name, shiftKey: false, isComposing: false, ...more });

describe('a list of texts, by keyboard', () => {
  it('goes on to a new entry with Enter, or to the blank one that is already there', () => {
    expect(onKey(['Member', 'Librarian'], 0, key('Enter'))).toEqual({ items: ['Member', '', 'Librarian'], focus: 1 });
    expect(onKey(['Member', ''], 0, key('Enter'))).toEqual({ items: ['Member', ''], focus: 1 });
    // From a blank entry there is nothing to go on from.
    expect(onKey(['Member', ''], 1, key('Enter'))).toEqual({ items: ['Member', ''], focus: 1 });
  });

  it('leaves the key to the field for a new line, and while an input method still composes a letter', () => {
    expect(onKey(['Member'], 0, key('Enter', { shiftKey: true }))).toBeNull();
    expect(onKey(['Thủ thư'], 0, key('Enter', { isComposing: true }))).toBeNull();
    expect(onKey(['Member'], 0, key('a'))).toBeNull();
  });

  it('takes a blank entry out with Backspace and goes back to the one before; a text is only edited', () => {
    expect(onKey(['Member', '', 'Librarian'], 1, key('Backspace'))).toEqual({ items: ['Member', 'Librarian'], focus: 0 });
    expect(onKey(['', 'Librarian'], 0, key('Backspace'))).toEqual({ items: ['Librarian'], focus: 0 });
    expect(onKey(['Member'], 0, key('Backspace'))).toBeNull();
    expect(onKey(['  '], 0, key('Backspace'))).toBeNull();
  });
});

describe('a list of texts, by button', () => {
  it('adds one blank entry, never two', () => {
    expect(add([])).toEqual({ items: [''], focus: 0 });
    expect(add(['Member'])).toEqual({ items: ['Member', ''], focus: 1 });
    expect(add(['Member', ''])).toEqual({ items: ['Member', ''], focus: 1 });
  });

  it('takes an entry out and says which one is next to it; null when none is left', () => {
    expect(take(['a', 'b', 'c'], 2)).toEqual({ items: ['a', 'b'], focus: 1 });
    expect(take(['a', 'b', 'c'], 0)).toEqual({ items: ['b', 'c'], focus: 0 });
    expect(take(['a'], 0)).toEqual({ items: [], focus: null });
  });
});

describe('pasting into a list of texts', () => {
  it('makes one entry of every line, when it goes into a blank entry', () => {
    expect(onPaste(['Member', ''], 1, 'Librarian\r\n\n  Board of the library \n')).toEqual({ items: ['Member', 'Librarian', 'Board of the library'], focus: 2 });
    expect(onPaste([], 0, 'a\nb')).toEqual({ items: ['a', 'b'], focus: 1 });
  });

  it('is left to the field for one line, and inside a text', () => {
    expect(onPaste([''], 0, 'Librarian')).toBeNull();
    expect(onPaste([''], 0, 'Librarian\n')).toBeNull();
    expect(onPaste(['Member'], 0, 'a\nb')).toBeNull();
  });
});
