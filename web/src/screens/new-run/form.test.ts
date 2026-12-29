import { describe, expect, it } from 'vitest';
import { addRow, changeRow, emptyForm, type InputForm, removeRow } from './form';
import type { List } from './shape';

const add = (form: InputForm, ...lists: List[]) => lists.reduce(addRow, form);
const ids = (form: InputForm, list: List) => form[list].map((r) => r.id);

describe('the form', () => {
  it('starts with one functional requirement to fill in and nothing chosen for the user', () => {
    const form = emptyForm();
    expect(ids(form, 'functional_requirements')).toEqual(['FR-001']);
    expect(form.functional_requirements[0]).toMatchObject({ text: '', title: '', priority: '', criteria: [] });
    expect([form.non_functional_requirements, form.constraints]).toEqual([[], []]);
    expect(form.metrics).toEqual(['', '', '', '']);
  });

  it('numbers new rows per list', () => {
    const form = add(emptyForm(), 'functional_requirements', 'non_functional_requirements', 'constraints', 'constraints');
    expect(ids(form, 'functional_requirements')).toEqual(['FR-001', 'FR-002']);
    expect(ids(form, 'non_functional_requirements')).toEqual(['NFR-001']);
    expect(ids(form, 'constraints')).toEqual(['CON-001', 'CON-002']);
  });

  it('keeps the ids of the other rows when one is taken out, and never gives a number in use', () => {
    const three = add(emptyForm(), 'functional_requirements', 'functional_requirements');
    const without = removeRow(three, 'functional_requirements', three.functional_requirements[1]!.key);
    expect(ids(without, 'functional_requirements')).toEqual(['FR-001', 'FR-003']);
    expect(ids(add(without, 'functional_requirements'), 'functional_requirements')).toEqual(['FR-001', 'FR-003', 'FR-004']);
  });

  it('counts on from an id the user typed, in whatever list it stands', () => {
    const form = add(emptyForm(), 'constraints');
    const typed = changeRow(form, 'constraints', form.constraints[0]!.key, { id: ' FR-041 ' });
    expect(ids(add(typed, 'functional_requirements'), 'functional_requirements')).toEqual(['FR-001', 'FR-042']);
    // An id in a style of its own is no number to count from.
    const own = changeRow(emptyForm(), 'functional_requirements', 1, { id: 'R1' });
    expect(ids(add(own, 'functional_requirements'), 'functional_requirements')).toEqual(['R1', 'FR-001']);
  });

  it('gives every row a key of its own, so removing one does not hand its place on the screen to another', () => {
    const form = add(emptyForm(), 'functional_requirements', 'constraints');
    const after = add(removeRow(form, 'constraints', form.constraints[0]!.key), 'constraints');
    const keys = [...after.functional_requirements, ...after.constraints].map((r) => r.key);
    expect(new Set([...keys, form.constraints[0]!.key]).size).toBe(4);
  });

  it('changes one row and leaves the others as they are', () => {
    const form = add(emptyForm(), 'functional_requirements');
    const [first, second] = form.functional_requirements;
    const after = changeRow(form, 'functional_requirements', second!.key, { text: 'A member renews a loan.', priority: 'should' });
    expect(after.functional_requirements[0]).toBe(first);
    expect(after.functional_requirements[1]).toMatchObject({ id: 'FR-002', text: 'A member renews a loan.', priority: 'should' });
  });
});
