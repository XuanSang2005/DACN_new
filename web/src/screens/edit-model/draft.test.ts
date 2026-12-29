import { describe, expect, it } from 'vitest';
import type { ReviewerEdit } from '../../api/types';
import { LIBRARY } from '../../records/model.fixtures';
import { put, replay, toRequest, undo, type DraftEdit } from './draft';

const list = (...edits: ReviewerEdit[]): DraftEdit[] => edits.map((edit, i) => ({ n: i + 1, edit }));
const fines = { op: 'add_component', key: 'NEW1', name: 'Fines', purpose: 'Handles fines.', kind: 'component' } as const;
const moveOperation = (operationId: string, to: string) => ({ op: 'move_operation', operationId, to }) as const;
const moveResponsibility = (responsibilityId: string, to: string) => ({ op: 'move_responsibility', responsibilityId, to }) as const;
const reword = (responsibilityId: string, text: string) => ({ op: 'edit_responsibility', responsibilityId, text, sourceRequirementIds: null, basis: null }) as const;
const ops = (edits: readonly DraftEdit[]) => edits.map((e) => e.edit.op);

describe('replay', () => {
  it('gives the model before and after every change, and names what it added by its change', () => {
    const { model, steps, dropped } = replay(LIBRARY, list(fines, moveOperation('OP2', 'NEW1'), { op: 'add_responsibility', componentId: 'NEW1', text: 'Charge a fine.', sourceRequirementIds: [], basis: 'inferred' }));
    expect(dropped).toEqual([]);
    expect(steps.map((s) => s.subjectIds)).toEqual([['NEW1'], ['OP2', 'NEW1', 'C1'], ['new-3', 'NEW1']]);
    expect([steps[0]!.before, steps[1]!.before === steps[0]!.after, steps[2]!.after === model]).toEqual([LIBRARY, true, true]);
    expect(model.components.at(-1)).toMatchObject({ id: 'NEW1', operationIds: ['OP2'], responsibilities: [{ id: 'new-3', text: 'Charge a fine.' }] });
  });

  it('leaves out a change that does not fit, and goes on with the rest', () => {
    const { steps, dropped } = replay(LIBRARY, list({ op: 'drop_relationship', relationshipId: 'REL9' }, reword('C1.R1', 'Lend a book.')));
    expect([ops(steps), ops(dropped)]).toEqual([['edit_responsibility'], ['drop_relationship']]);
  });
});

describe('undo', () => {
  it('takes one change back out of the middle; the others stay, under their own names', () => {
    const edits = list(reword('C1.R1', 'Lend a book.'), moveOperation('OP2', 'C2'), moveResponsibility('C3.R1', 'C1'));
    expect(undo(LIBRARY, edits, 2)).toEqual({ edits: [edits[0], edits[2]], also: [] });
  });

  it('takes the later changes that stood on it along, and says which', () => {
    const edits = list(fines, moveOperation('OP2', 'NEW1'), reword('C1.R1', 'Lend a book.'), { op: 'merge_component', componentId: 'C2', into: 'NEW1' }, moveResponsibility('C2.R1', 'C3'));
    const { edits: left, also } = undo(LIBRARY, edits, 1);
    // C2 is there again, so its responsibility can still go to C3.
    expect([ops(left), ops(also)]).toEqual([['edit_responsibility', 'move_responsibility'], ['move_operation', 'merge_component']]);
    expect(replay(LIBRARY, left).dropped).toEqual([]);
  });

  it('a component that is not empty again cannot stay removed', () => {
    const edits = list(moveOperation('OP3', 'C1'), { op: 'remove_component', componentId: 'C3' });
    expect(undo(LIBRARY, edits, 1)).toEqual({ edits: [], also: [edits[1]] });
  });
});

describe('put: a change that overrides an earlier one on the same record', () => {
  const after = (edits: DraftEdit[], ...more: ReviewerEdit[]) => more.reduce((all, edit) => put(LIBRARY, all, edit), edits);

  it('two moves of one record are one change, and a move back is none', () => {
    const once = after([], moveOperation('OP2', 'C2'), moveOperation('OP2', 'C3'));
    expect(once).toEqual([{ n: 1, edit: moveOperation('OP2', 'C3') }]);
    expect(after(once, moveOperation('OP2', 'C1'))).toEqual([]);
    expect(after([], moveResponsibility('C1.R2', 'C2'), reword('C1.R1', 'x'), moveResponsibility('C1.R2', 'C1')).map((e) => e.n)).toEqual([2]);
  });

  it('taking a record out makes what was changed in it before pointless', () => {
    expect(ops(after([], reword('C1.R3', 'x'), moveResponsibility('C1.R3', 'C2'), { op: 'remove_responsibility', responsibilityId: 'C1.R3' }))).toEqual(['remove_responsibility']);
    expect(ops(after([], { op: 'edit_component', componentId: 'C3', name: 'Notices', purpose: null }, { op: 'merge_component', componentId: 'C3', into: 'C1' }))).toEqual(['merge_component']);
  });

  it('keeps both when one alone does not give the same model', () => {
    // C3 could only be removed because OP3 had left it, and Fines was not there yet at that point.
    const edits = after([], moveOperation('OP3', 'C2'), { op: 'remove_component', componentId: 'C3' }, fines, moveOperation('OP3', 'NEW1'));
    expect(ops(edits)).toEqual(['move_operation', 'remove_component', 'add_component', 'move_operation']);
    expect(replay(LIBRARY, edits).model.components.map((c) => [c.id, c.operationIds])).toEqual([['C1', ['OP1', 'OP2']], ['C2', []], ['C4', []], ['NEW1', ['OP3']]]);
  });

  it('gives every new change a name of its own', () => {
    const edits = after([], fines, moveOperation('OP2', 'NEW1'), reword('C1.R1', 'x'));
    expect(put(LIBRARY, undo(LIBRARY, edits, 1).edits, moveOperation('OP1', 'C3')).map((e) => e.n)).toEqual([3, 4]);
  });
});

describe('toRequest', () => {
  it('sends the changes in order on the revision they were made on, and why', () => {
    const edits = list(fines, moveOperation('OP2', 'NEW1'));
    expect(toRequest({ base: 3, edits, note: '  Fines stand alone. ' })).toEqual({ base: 3, note: 'Fines stand alone.', edits: [fines, moveOperation('OP2', 'NEW1')] });
  });
});
