import { describe, expect, it } from 'vitest';
import { changeRow } from './form';
import { ahead, blankDraft, draftOf, editedName, holds, madeInto } from './form-draft';
import { writeInput } from './write-input';

const pasted = { text: '{"title":"Library","functional_requirements":[{"id":"FR-001","text":"Borrow."}]}', origin: 'Pasted JSON' };
const given = (text: string, origin: string) => ({ kind: 'given' as const, raw: JSON.parse(text) as unknown, text, origin });

describe('the draft of the form', () => {
  it('starts empty, with nothing marked as missing yet', () => {
    expect(blankDraft()).toMatchObject({ open: true, origin: 'Form', left: [], marked: false, holds: null, form: { title: '' } });
  });

  it('of an input says where it came from, what had no place, and marks what is missing at once', () => {
    const draft = draftOf(given('{"title":"Library","owner":"Jane"}', 'library.json'))!;
    expect(draft).toMatchObject({ open: true, origin: 'library.json, edited in the form', left: ['owner: “Jane”'], marked: true, form: { title: 'Library' } });
    expect(draftOf(given('[]', 'library.json'))).toBeNull();
  });

  it('belongs to the input it was opened from, also once it was changed, so opening that input again loses nothing', () => {
    const source = given(pasted.text, pasted.origin);
    const draft = draftOf(source)!;
    const changed = { ...draft, open: false, changed: true, form: changeRow(draft.form, 'functional_requirements', 1, { text: 'A member borrows a book.' }) };
    expect(holds(changed, source)).toBe(true);
    // It has more than the input, which must not run without it, nor may it be thrown away once the input is a case.
    expect([ahead(draft, source), ahead(changed, source)]).toEqual([false, true]);
    expect(ahead(changed, given('{"title":"Shop"}', 'Pasted JSON'))).toBe(false);
    // The same place with another text is another input.
    expect(holds(changed, given('{"title":"Shop"}', 'Pasted JSON'))).toBe(false);
    expect(holds(null, source)).toBe(false);
    expect(holds(changed, { kind: 'case', name: 'clinic' })).toBe(false);
  });

  it('belongs to the input it made after the check, and is called the same however often it goes round', () => {
    const draft = draftOf(given(pasted.text, pasted.origin))!;
    const text = JSON.stringify(writeInput(draft.form));
    const made = madeInto(draft, text);
    expect(made).toMatchObject({ open: false, origin: 'Pasted JSON, edited in the form' });
    expect(holds(made, given(text, made.origin))).toBe(true);
    expect(madeInto({ ...draft, changed: true }, text)).toMatchObject({ changed: false });
    expect(editedName(editedName('Pasted JSON'))).toBe('Pasted JSON, edited in the form');
    expect(editedName('Form')).toBe('Form');
  });
});
