import { describe, expect, it } from 'vitest';
import type { Finding, ReviewerEdit } from '../../api/types';
import { LIBRARY, OPERATIONS } from '../../records/model.fixtures';
import { replay, type DraftEdit } from './draft';
import { lineOf, refusals } from './lines';

const steps = (...edits: ReviewerEdit[]) => replay(LIBRARY, edits.map((edit, i) => ({ n: i + 1, edit }))).steps;
const lines = (...edits: ReviewerEdit[]) => steps(...edits).map((s) => lineOf(s, OPERATIONS));

describe('lineOf: a change of the draft in the list', () => {
  it('says the change in the words of that moment', () => {
    expect(lines(
      { op: 'edit_component', componentId: 'C1', name: 'Loans', purpose: null },
      { op: 'move_responsibility', responsibilityId: 'C1.R2', to: 'C3' },
      { op: 'add_component', key: 'NEW1', name: 'Fines', purpose: 'p', kind: 'component' },
      { op: 'move_operation', operationId: 'OP2', to: 'NEW1' },
    )).toEqual([
      { text: 'Rename Loan Management to Loans', more: null },
      { text: 'Move “Record the return of a book” from Loans to Notice Service', more: null },
      { text: 'Add the component Fines', more: null },
      { text: 'Move the operation “Return a book” from Loans to Fines', more: null },
    ]);
  });

  it('says what goes along with a component that is merged or removed', () => {
    expect(lines({ op: 'merge_component', componentId: 'C3', into: 'C1' })).toEqual([
      { text: 'Merge Notice Service into Loan Management', more: '1 operation and 1 responsibility go along. 2 dependencies are dropped: Loan Management has them already, or they were between the two.' },
    ]);
    expect(lines({ op: 'merge_component', componentId: 'C1', into: 'C2' })[0]!.more).toBe('2 operations, 3 responsibilities and 2 dependencies go along. 1 dependency is dropped: Member Access has it already, or it was between the two.');
    expect(lines({ op: 'remove_component', componentId: 'C2' })[0]!.more).toBe('1 responsibility and 2 dependencies go along.');
    expect(lines({ op: 'add_component', key: 'NEW1', name: 'Fines', purpose: 'p', kind: 'component' }, { op: 'remove_component', componentId: 'NEW1' })[1]!.more).toBeNull();
  });
});

describe('refusals: what the server says does not fit, at the change it is about', () => {
  const finding = (path: string, message: string): Finding => ({ ruleId: 'X', severity: 'blocking', path, message });
  const sent: DraftEdit[] = steps({ op: 'move_operation', operationId: 'OP2', to: 'C3' }, { op: 'drop_relationship', relationshipId: 'REL3' }).map((s, i) => ({ n: i + 4, edit: s.edit }));

  it('reads the place in the list from the path', () => {
    const { at, rest } = refusals([finding('/edits/1/relationshipId', 'It is gone.'), finding('/edits/1', 'And again.'), finding('/edits/0/to', 'No.')], sent);
    expect(at).toEqual([{ n: 5, edit: sent[1]!.edit, message: 'It is gone.' }, { n: 5, edit: sent[1]!.edit, message: 'And again.' }, { n: 4, edit: sent[0]!.edit, message: 'No.' }]);
    expect(rest).toEqual([]);
  });

  it('keeps apart what names no change', () => {
    expect(refusals([finding('/note', 'Too long.'), finding('/edits/7', 'x'), finding('/edits', 'y')], sent)).toEqual({ at: [], rest: ['Too long.', 'x', 'y'] });
  });
});
