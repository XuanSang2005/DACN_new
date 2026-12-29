import { describe, expect, it } from 'vitest';
import type { ReviewerEdit } from '../../api/types';
import { LIBRARY } from '../../records/model.fixtures';
import { replay } from './draft';
import { marks } from './marks';

const fines = { op: 'add_component', key: 'NEW1', name: 'Fines', purpose: 'Handles fines.', kind: 'component' } as const;

describe('marks: what the draft changed', () => {
  const marked = (...edits: ReviewerEdit[]) => Object.fromEntries(marks(LIBRARY, replay(LIBRARY, edits.map((edit, i) => ({ n: i + 1, edit }))).model));

  it('marks the record, and the components it is about', () => {
    expect(marked({ op: 'edit_responsibility', responsibilityId: 'C1.R1', text: 'Lend a book.', sourceRequirementIds: null, basis: null })).toEqual({ 'C1.R1': 'changed', C1: 'changed' });
    expect(marked({ op: 'move_operation', operationId: 'OP2', to: 'C3' })).toEqual({ OP2: 'changed', C1: 'changed', C3: 'changed' });
    expect(marked({ op: 'drop_relationship', relationshipId: 'REL3' })).toEqual({ C2: 'changed', C3: 'changed' });
    expect(marked({ op: 'edit_component', componentId: 'C4', name: 'Bank', purpose: null })).toEqual({ C4: 'changed' });
    expect(marked()).toEqual({});
  });

  it('tells what is new, and what came with a component that was merged', () => {
    expect(marked(fines, { op: 'add_relationship', from: 'NEW1', to: 'C4', capability: 'collect a fine', mode: 'sync', sourceRequirementIds: [], basis: 'inferred' })).toEqual({ NEW1: 'new', 'new-2': 'new', C4: 'changed' });
    expect(marked({ op: 'merge_component', componentId: 'C3', into: 'C1' })).toEqual({ OP3: 'changed', 'C3.R1': 'changed', C1: 'changed', C2: 'changed' });
  });
});
