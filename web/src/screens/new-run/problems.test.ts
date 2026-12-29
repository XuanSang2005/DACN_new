import { describe, expect, it } from 'vitest';
import { validateInput } from '../../../../src/steps/0-input/step';
import { addRow, changeRow, emptyForm, type InputForm } from './form';
import { problemsOf, thingsToDo } from './problems';
import { writeInput } from './write-input';

const complete: InputForm = {
  ...changeRow(emptyForm(), 'functional_requirements', 1, { text: 'A member borrows a book copy.' }),
  title: 'Library', context: 'A library lends books.', actors: ['Member'], metrics: ['scaling_gain', 'cpu_utilisation', 'response_time_p95', 'sustainable_throughput'],
};
const said = (form: InputForm) => problemsOf(form).map((p) => `${p.where}: ${p.todo}`);

describe('what a form still needs', () => {
  it('names every field that cannot stay blank, in the order of the form', () => {
    expect(said(emptyForm())).toEqual([
      'Title: Give the system a name.',
      'Context: Say what the system is for and what is in scope.',
      'Actors: Name at least one person, role or system that uses it.',
      'FR-001: Say what the system must do.',
      'Order of the metrics: Give each of the four a place.',
    ]);
    expect(problemsOf(emptyForm()).some((p) => p.wrong)).toBe(false);
    expect(said({ ...complete, functional_requirements: [] })).toEqual(['Functional requirements: Add at least one.']);
    expect(said(addRow(complete, 'functional_requirements'))).toEqual(['FR-002: Say what the system must do, or remove it.']);
    expect(problemsOf(complete)).toEqual([]);
  });

  it('says a duplicate id at every field that holds it, as something wrong', () => {
    const form = changeRow(addRow(complete, 'constraints'), 'constraints', 2, { id: 'FR-001 ', text: 'Runs on the servers of the library.' });
    const problems = problemsOf(form);
    expect(problems.map((p) => [p.field, p.wrong])).toEqual([['row1-id', true], ['row2-id', true]]);
    // One thing to do, whichever of them is changed.
    expect(thingsToDo(problems).map((p) => `${p.where}: ${p.todo}`)).toEqual(['FR-001: Another record has this id too. Give each its own.']);
    // What else such a record needs is said by its place: its id would name the other one too.
    expect(said(changeRow(form, 'constraints', 2, { text: '' }))).toContain('Constraint 1: Say what every design must respect, or remove it.');
  });

  it('says a repeated actor at the later field, whatever blank lines stand between', () => {
    const problems = problemsOf({ ...complete, actors: ['Member', '', 'Librarian', 'Member '] });
    expect(problems).toEqual([{ field: 'actors-3', where: 'Actors', todo: '“Member” is listed more than once. Keep one.', wrong: true }]);
  });

  it('names a row without an id by its place', () => {
    const form = changeRow(addRow(complete, 'non_functional_requirements'), 'non_functional_requirements', 2, { id: ' ' });
    expect(said(form)).toEqual([
      'Non-functional requirement 1: Give it an id that no other record has, for example NFR-001.',
      'Non-functional requirement 1: Say which quality is expected, or remove it.',
    ]);
  });

  it('lets nothing through that step 0 refuses', () => {
    const rows = addRow(addRow(complete, 'non_functional_requirements'), 'constraints');
    const forms: InputForm[] = [
      emptyForm(), complete, rows, { ...complete, title: ' ' }, { ...complete, context: '\n' }, { ...complete, actors: ['', ' '] }, { ...complete, actors: ['A', 'A'] },
      { ...complete, functional_requirements: [] }, { ...complete, metrics: ['scaling_gain', '', '', ''] },
      changeRow(rows, 'constraints', 3, { id: 'NFR-001', text: 'x' }), changeRow(rows, 'non_functional_requirements', 2, { id: '', text: 'x' }),
      changeRow(changeRow(rows, 'constraints', 3, { text: 'c' }), 'non_functional_requirements', 2, { text: 'n', title: ' ', group: ' ', criteria: [' '], details: { data: ' ' } }),
    ];
    for (const form of forms) expect(problemsOf(form).length === 0, JSON.stringify(form)).toBe(validateInput(writeInput(form)).ok);
    expect(forms.filter((f) => problemsOf(f).length === 0)).toHaveLength(2);
  });
});
