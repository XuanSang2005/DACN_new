import { describe, expect, it } from 'vitest';
import type { ModelRecords, ReviewerEdit } from '../../api/types';
import { LIBRARY } from '../../records/model.fixtures';
import { applyEdit, settledBasis } from './apply';

const done = (edit: ReviewerEdit, model: ModelRecords = LIBRARY) => applyEdit(model, edit, 'new-1');
const component = (model: ModelRecords | undefined, id: string) => model?.components.find((c) => c.id === id);
const responsibility = (model: ModelRecords | undefined, id: string) => model?.components.flatMap((c) => c.responsibilities).find((r) => r.id === id);
const pairs = (model: ModelRecords | undefined) => model?.relationships.map((r) => `${r.id} ${r.from}>${r.to}`);

/** Frozen all the way down: a change that writes into the model it was given throws. */
const freeze = <T,>(value: T): T => {
  if (typeof value === 'object' && value !== null) Object.values(value).forEach(freeze);
  return Object.freeze(value);
};
freeze(LIBRARY);

describe('merge_component', () => {
  it('hands on operations, responsibilities and dependencies, and drops the one between the two and the one the other has', () => {
    const { model, subjectIds } = done({ op: 'merge_component', componentId: 'C3', into: 'C1' })!;
    expect(subjectIds).toEqual(['C3', 'C1']);
    expect(model.components.map((c) => c.id)).toEqual(['C1', 'C2', 'C4']);
    expect(component(model, 'C1')).toMatchObject({ name: 'Loan Management', operationIds: ['OP1', 'OP2', 'OP3'] });
    expect(component(model, 'C1')?.responsibilities.map((r) => r.id)).toEqual(['C1.R1', 'C1.R2', 'C1.R3', 'C3.R1']);
    // REL2 was between the two; REL3 (C3 needs C2) doubles REL1 (C1 needs C2).
    expect(pairs(model)).toEqual(['REL1 C1>C2', 'REL4 C1>C4']);
  });

  it('keeps a dependency the other component has not, under its own id', () => {
    expect(pairs(done({ op: 'merge_component', componentId: 'C1', into: 'C2' })!.model)).toEqual(['REL2 C2>C3', 'REL3 C3>C2', 'REL4 C2>C4']);
  });

  it('is refused into itself and for a component that is not there', () => {
    expect([done({ op: 'merge_component', componentId: 'C1', into: 'C1' }), done({ op: 'merge_component', componentId: 'C9', into: 'C1' }), done({ op: 'merge_component', componentId: 'C1', into: 'NEW1' })]).toEqual([null, null, null]);
  });
});

describe('remove_component', () => {
  it('is refused while the component holds an operation', () => {
    expect(done({ op: 'remove_component', componentId: 'C1' })).toBeNull();
  });

  it('takes its responsibilities and dependencies with it', () => {
    const { model } = done({ op: 'remove_component', componentId: 'C2' })!;
    expect([component(model, 'C2'), responsibility(model, 'C2.R1')]).toEqual([undefined, undefined]);
    expect(pairs(model)).toEqual(['REL2 C1>C3', 'REL4 C1>C4']);
  });
});

describe('labels', () => {
  it('explicit needs a requirement; without one the record counts as inferred', () => {
    expect([settledBasis('explicit', ['FR-1']), settledBasis('explicit', []), settledBasis('unknown', [])]).toEqual(['explicit', 'inferred', 'unknown']);
    expect(responsibility(done({ op: 'edit_responsibility', responsibilityId: 'C1.R1', text: null, sourceRequirementIds: [], basis: null })!.model, 'C1.R1')).toMatchObject({ sourceRequirementIds: [], basis: 'inferred' });
    expect(done({ op: 'add_relationship', from: 'C2', to: 'C3', capability: 'x', mode: 'sync', sourceRequirementIds: [], basis: 'explicit' })!.model.relationships.at(-1)).toMatchObject({ id: 'new-1', basis: 'inferred' });
  });

  it('a record is confirmed by its label alone; the rest of it stays', () => {
    const { model, subjectIds } = done({ op: 'edit_responsibility', responsibilityId: 'C1.R3', text: null, sourceRequirementIds: null, basis: 'inferred' })!;
    expect(subjectIds).toEqual(['C1.R3', 'C1']);
    expect(responsibility(model, 'C1.R3')).toEqual({ ...responsibility(LIBRARY, 'C1.R3'), basis: 'inferred' });
    const { model: after } = done({ op: 'edit_relationship', relationshipId: 'REL3', capability: null, mode: 'sync', sourceRequirementIds: ['FR-3'], basis: 'explicit' })!;
    expect(after.relationships[2]).toEqual({ ...LIBRARY.relationships[2], mode: 'sync', sourceRequirementIds: ['FR-3'], basis: 'explicit' });
  });
});

describe('the other changes', () => {
  it('a new component is empty, and later changes name it by its key', () => {
    const { model } = done({ op: 'add_component', key: 'NEW1', name: 'Fines', purpose: 'Handles fines.', kind: 'component' })!;
    expect(component(model, 'NEW1')).toEqual({ id: 'NEW1', name: 'Fines', kind: 'component', purpose: 'Handles fines.', responsibilities: [], boundaryRationale: null, operationIds: [] });
    expect(component(done({ op: 'move_operation', operationId: 'OP2', to: 'NEW1' }, model)?.model, 'NEW1')?.operationIds).toEqual(['OP2']);
    expect(done({ op: 'add_component', key: 'NEW1', name: 'Again', purpose: 'x', kind: 'component' }, model)).toBeNull();
  });

  it('a name or a purpose alone', () => {
    expect(component(done({ op: 'edit_component', componentId: 'C1', name: 'Loans', purpose: null })?.model, 'C1')).toMatchObject({ name: 'Loans', purpose: 'What Loan Management is for.' });
  });

  it('an operation that several components hold is only where it was moved to: whoever moves it says which one holds it', () => {
    const shared = { ...LIBRARY, components: LIBRARY.components.map((c) => (c.id === 'C3' ? { ...c, operationIds: ['OP1', 'OP3'] } : c)) };
    const held = (model: ModelRecords) => ['C1', 'C2', 'C3'].map((id) => component(model, id)?.operationIds);
    const away = done({ op: 'move_operation', operationId: 'OP1', to: 'C2' }, shared)!;
    expect([away.subjectIds, held(away.model)]).toEqual([['OP1', 'C2', 'C1', 'C3'], [['OP2'], ['OP1'], ['OP3']]]);
    // To one that has it already: the other loses it.
    const kept = done({ op: 'move_operation', operationId: 'OP1', to: 'C3' }, shared)!;
    expect([kept.subjectIds, held(kept.model)]).toEqual([['OP1', 'C3', 'C1'], [['OP2'], [], ['OP1', 'OP3']]]);
  });

  it('refuses what would change nothing, as the server does', () => {
    const refused: ReviewerEdit[] = [
      { op: 'edit_component', componentId: 'C1', name: 'Loan Management', purpose: null },
      { op: 'edit_responsibility', responsibilityId: 'C2.R1', text: 'Check who a member is.', sourceRequirementIds: ['FR-3'], basis: 'inferred' },
      { op: 'edit_responsibility', responsibilityId: 'C2.R1', text: null, sourceRequirementIds: null, basis: 'inferred' },
      { op: 'edit_relationship', relationshipId: 'REL1', capability: 'check who borrows', mode: 'sync', sourceRequirementIds: null, basis: null },
    ];
    expect(refused.map((edit) => done(edit))).toEqual(refused.map(() => null));
  });

  it('an external system does nothing of this system, and is no part of it', () => {
    const refused: ReviewerEdit[] = [
      { op: 'move_operation', operationId: 'OP1', to: 'C4' },
      { op: 'merge_component', componentId: 'C2', into: 'C4' },
      { op: 'merge_component', componentId: 'C4', into: 'C2' },
    ];
    expect(refused.map((edit) => done(edit))).toEqual([null, null, null]);
  });

  it('refuses what does not fit the model as it stands', () => {
    const refused: ReviewerEdit[] = [
      { op: 'edit_component', componentId: 'C9', name: 'x', purpose: null },
      { op: 'remove_component', componentId: 'C9' },
      { op: 'move_operation', operationId: 'OP1', to: 'C1' },
      { op: 'move_operation', operationId: 'OP1', to: 'C9' },
      { op: 'move_responsibility', responsibilityId: 'C1.R1', to: 'C1' },
      { op: 'move_responsibility', responsibilityId: 'C9.R1', to: 'C1' },
      { op: 'add_responsibility', componentId: 'C9', text: 'x', sourceRequirementIds: [], basis: 'inferred' },
      { op: 'edit_responsibility', responsibilityId: 'C9.R1', text: 'x', sourceRequirementIds: null, basis: null },
      { op: 'remove_responsibility', responsibilityId: 'C9.R1' },
      { op: 'add_relationship', from: 'C1', to: 'C1', capability: 'x', mode: 'sync', sourceRequirementIds: [], basis: 'inferred' },
      { op: 'add_relationship', from: 'C1', to: 'C2', capability: 'x', mode: 'sync', sourceRequirementIds: [], basis: 'inferred' },
      { op: 'edit_relationship', relationshipId: 'REL9', capability: 'x', mode: null, sourceRequirementIds: null, basis: null },
      { op: 'drop_relationship', relationshipId: 'REL9' },
    ];
    expect(refused.map((edit) => done(edit))).toEqual(refused.map(() => null));
  });
});
