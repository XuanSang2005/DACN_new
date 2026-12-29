import { describe, expect, it } from 'vitest';
import type { RestructuredModel } from '../../../../src/contracts/restructure';
import { EditsRequest } from '../../../../src/steps/9-review/contract';
import { applyEdits } from '../../../../src/steps/9-review/step';
import type { ModelRecords, ReviewerEdit } from '../../api/types';
import { LIBRARY, OPERATIONS } from '../../records/model.fixtures';
import { applyEdit } from './apply';
import { put, replay, toRequest, undo, type DraftEdit } from './draft';
import { addComponent, addDependency, addResponsibility, ownEdit, setComponent, setDependency, setResponsibility } from './edits';

const at = (edits: DraftEdit[], base: ModelRecords = LIBRARY) => replay(base, edits).model;
const only = (edits: DraftEdit[]) => edits.map((e) => e.edit);
const lend = { componentId: 'C1', text: 'Lend a book to a member who has no overdue loan.', sourceRequirementIds: ['FR-1'], basis: 'explicit' } as const;
const know = { from: 'C1', to: 'C2', capability: 'check who borrows', mode: 'sync', sourceRequirementIds: ['FR-3'], basis: 'inferred' } as const;
const fresh = { componentId: 'C2', text: 'Keep the address of a member.', sourceRequirementIds: ['FR-3'], basis: 'explicit' } as const;

describe('a record of the revision', () => {
  it('is one change however often it is edited, with only what differs from the revision, and none once it is as it was', () => {
    const once = setResponsibility(LIBRARY, [], 'C1.R1', { ...lend, sourceRequirementIds: [...lend.sourceRequirementIds], text: 'Lend a book.' });
    expect(only(once)).toEqual([{ op: 'edit_responsibility', responsibilityId: 'C1.R1', text: 'Lend a book.', sourceRequirementIds: null, basis: null }]);
    const twice = setResponsibility(LIBRARY, once, 'C1.R1', { ...lend, sourceRequirementIds: ['FR-1', 'FR-2'], basis: 'inferred' });
    expect(twice).toEqual([{ n: 1, edit: { op: 'edit_responsibility', responsibilityId: 'C1.R1', text: null, sourceRequirementIds: ['FR-1', 'FR-2'], basis: 'inferred' } }]);
    expect(setResponsibility(LIBRARY, twice, 'C1.R1', { ...lend, sourceRequirementIds: ['FR-1'] })).toEqual([]);
  });

  it('confirming an unknown one sends its label alone', () => {
    const { id: _, ...unknown } = LIBRARY.components[0]!.responsibilities[2]!;
    expect(only(setResponsibility(LIBRARY, [], 'C1.R3', { ...unknown, componentId: 'C1', basis: 'inferred' })))
      .toEqual([{ op: 'edit_responsibility', responsibilityId: 'C1.R3', text: null, sourceRequirementIds: null, basis: 'inferred' }]);
  });

  it('a form that names another component is a move, beside what else it changed', () => {
    const edits = setResponsibility(LIBRARY, [], 'C1.R1', { ...lend, sourceRequirementIds: [], componentId: 'C2' });
    expect(only(edits)).toEqual([
      { op: 'edit_responsibility', responsibilityId: 'C1.R1', text: null, sourceRequirementIds: [], basis: 'inferred' },
      { op: 'move_responsibility', responsibilityId: 'C1.R1', to: 'C2' },
    ]);
    expect(only(setResponsibility(LIBRARY, edits, 'C1.R1', { ...lend, sourceRequirementIds: ['FR-1'] }))).toEqual([]);
  });

  it('a component and a dependency work the same way', () => {
    const renamed = setComponent(LIBRARY, [], 'C1', { name: 'Loans', purpose: 'What Loan Management is for.' });
    expect(only(renamed)).toEqual([{ op: 'edit_component', componentId: 'C1', name: 'Loans', purpose: null }]);
    expect(setComponent(LIBRARY, renamed, 'C1', { name: 'Loan Management', purpose: 'What Loan Management is for.' })).toEqual([]);
    const later = setDependency(LIBRARY, [], 'REL1', { ...know, sourceRequirementIds: ['FR-3'], mode: 'async' });
    expect(only(later)).toEqual([{ op: 'edit_relationship', relationshipId: 'REL1', capability: null, mode: 'async', sourceRequirementIds: null, basis: null }]);
    expect(setDependency(LIBRARY, later, 'REL1', { ...know, sourceRequirementIds: ['FR-3'] })).toEqual([]);
  });
});

describe('a record the draft added', () => {
  it('is changed in the change that added it: the server gives it its id only when the draft is saved', () => {
    const added = addResponsibility([], { ...fresh, sourceRequirementIds: ['FR-3'] });
    const edits = setResponsibility(LIBRARY, added, 'new-1', { ...fresh, text: 'Keep the address.', sourceRequirementIds: [] });
    expect(edits).toEqual([{ n: 1, edit: { op: 'add_responsibility', componentId: 'C2', text: 'Keep the address.', sourceRequirementIds: [], basis: 'inferred' } }]);
    const dependency = addDependency([], { from: 'C2', to: 'C3', capability: 'tell a member', mode: 'unknown', sourceRequirementIds: [], basis: 'inferred' });
    expect(only(setDependency(LIBRARY, dependency, 'new-1', { from: 'C2', to: 'C3', capability: 'tell a member', mode: 'async', sourceRequirementIds: [], basis: 'inferred' })))
      .toEqual([{ op: 'add_relationship', from: 'C2', to: 'C3', capability: 'tell a member', mode: 'async', sourceRequirementIds: [], basis: 'inferred' }]);
  });

  it('moved to a component that was added after it, it is added after that one', () => {
    const { edits, id } = addComponent(addResponsibility([], { ...fresh, sourceRequirementIds: ['FR-3'] }), { name: 'Addresses', purpose: 'Keeps addresses.', kind: 'component' });
    const moved = setResponsibility(LIBRARY, edits, 'new-1', { ...fresh, sourceRequirementIds: ['FR-3'], componentId: id });
    expect(moved.map((e) => [e.n, e.edit.op])).toEqual([[2, 'add_component'], [1, 'add_responsibility']]);
    expect(at(moved).components.at(-1)).toMatchObject({ id: 'NEW1', responsibilities: [{ id: 'new-1' }] });
  });

  it('stays where it was put when its component has been merged and only its text changes', () => {
    const merged = put(LIBRARY, addResponsibility([], { ...fresh, sourceRequirementIds: ['FR-3'] }), { op: 'merge_component', componentId: 'C2', into: 'C1' });
    const edits = setResponsibility(LIBRARY, merged, 'new-1', { ...fresh, sourceRequirementIds: ['FR-3'], componentId: 'C1', text: 'Keep it.' });
    expect(edits.map((e) => e.edit.op)).toEqual(['add_responsibility', 'merge_component']);
    expect(at(edits).components[0]!.responsibilities.at(-1)).toMatchObject({ id: 'new-1', text: 'Keep it.' });
  });

  it('a new component is renamed in place, and its key is free again once it is undone', () => {
    const one = addComponent([], { name: 'Fines', purpose: 'p', kind: 'component' });
    const two = addComponent(one.edits, { name: 'Post', purpose: 'p', kind: 'external_system' });
    expect([one.id, two.id]).toEqual(['NEW1', 'NEW2']);
    expect(only(setComponent(LIBRARY, two.edits, 'NEW1', { name: 'Fees', purpose: 'q' }))[0]).toEqual({ op: 'add_component', key: 'NEW1', name: 'Fees', purpose: 'q', kind: 'component' });
    expect(ownEdit(two.edits, 'NEW2')?.n).toBe(2);
    expect(addComponent(undo(LIBRARY, two.edits, 1).edits, { name: 'Again', purpose: 'p', kind: 'component' }).id).toBe('NEW1');
  });
});

describe('whatever is done in whatever order', () => {
  /** Two components hold OP1, which step 3 allows (STEP3-SHARED-OPERATION). */
  const SHARED: ModelRecords = { ...LIBRARY, components: LIBRARY.components.map((c) => (c.id === 'C3' ? { ...c, operationIds: ['OP3', 'OP1'] } : c)) };
  /** A seeded random walk over everything the editor offers. */
  const random = (seed: number) => () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  let words = 0;
  const step = (base: ModelRecords, next: () => number, edits: DraftEdit[]): DraftEdit[] => {
    const pick = <T,>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
    const word = () => `w${words++}`;
    const model = at(edits, base);
    const ids = model.components.map((c) => c.id);
    if (!ids.length) return edits.slice(0, -1);
    const responsibilities = model.components.flatMap((c) => c.responsibilities.map((r) => ({ ...r, componentId: c.id })));
    const sources = () => ['FR-1', 'FR-2', 'FR-3'].filter(() => next() > 0.5);
    const basis = () => pick(['explicit', 'inferred', 'unknown'] as const);
    const tidy = (edit: ReviewerEdit) => (applyEdit(model, edit, 'x') ? put(base, edits, edit) : edits);
    switch (Math.floor(next() * 12)) {
      case 0: return addComponent(edits, { name: word(), purpose: 'p', kind: pick(['component', 'component', 'external_system'] as const) }).edits;
      case 1: {
        const id = pick(ids);
        const was = model.components.find((c) => c.id === id)!;
        return setComponent(base, edits, id, { name: pick([was.name, `${was.name} `, word()]), purpose: pick([was.purpose, 'q']) });
      }
      case 2: return tidy({ op: 'merge_component', componentId: pick(ids), into: pick(ids) });
      case 3: return tidy({ op: 'remove_component', componentId: pick(ids) });
      case 4: case 5: return tidy({ op: 'move_operation', operationId: pick([...OPERATIONS.keys()]), to: pick(ids) });
      case 6: return addResponsibility(edits, { componentId: pick(ids), text: word(), sourceRequirementIds: sources(), basis: basis() });
      case 7: case 8: {
        if (!responsibilities.length) return edits;
        const { id, ...was } = pick(responsibilities);
        if (next() < 0.25) return ownEdit(edits, id) ? undo(base, edits, ownEdit(edits, id)!.n).edits : put(base, edits, { op: 'remove_responsibility', responsibilityId: id });
        return setResponsibility(base, edits, id, { ...was, text: pick([was.text, `  ${was.text}`, word()]), sourceRequirementIds: sources(), basis: basis(), componentId: pick(ids) });
      }
      case 9: {
        const form = { from: pick(ids), to: pick(ids), capability: word(), mode: 'sync' as const, sourceRequirementIds: sources(), basis: basis() };
        const fits = form.from !== form.to && !model.relationships.some((r) => r.from === form.from && r.to === form.to);
        return fits ? addDependency(edits, form) : edits;
      }
      case 10: {
        if (!model.relationships.length) return edits;
        const { id, from, to, capability } = pick(model.relationships);
        if (next() < 0.3) return ownEdit(edits, id) ? undo(base, edits, ownEdit(edits, id)!.n).edits : put(base, edits, { op: 'drop_relationship', relationshipId: id });
        return setDependency(base, edits, id, { from, to, capability: pick([capability, `${capability}\n`, word()]), mode: pick(['sync', 'async', 'unknown'] as const), sourceRequirementIds: sources(), basis: basis() });
      }
      default: return edits.length ? undo(base, edits, pick(edits).n).edits : edits;
    }
  };
  /** A model without the ids of what was added, which the preview and the server name each in their own way; components by name. */
  const shape = ({ components, relationships }: ModelRecords, base: ModelRecords) => {
    const known = new Set([...base.components.flatMap((c) => [c.id, ...c.responsibilities.map((r) => r.id)]), ...base.relationships.map((r) => r.id)]);
    const id = (x: string) => (known.has(x) ? x : 'added');
    const name = (x: string) => components.find((c) => c.id === x)!.name;
    return {
      components: components.map((c) => ({ ...c, id: id(c.id), responsibilities: c.responsibilities.map((r) => ({ ...r, id: id(r.id) })) })),
      relationships: relationships.map((r) => ({ ...r, id: id(r.id), from: name(r.from), to: name(r.to) })),
    };
  };
  const context = { operations: OPERATIONS, requirementIds: new Set(['FR-1', 'FR-2', 'FR-3', 'FR-4', 'FR-5']), retired: [] };

  it.each([['in one component each', LIBRARY], ['in two components', SHARED]])('the server takes every draft and makes the model that was shown; operations %s', (_, base) => {
    let longest = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const next = random(seed);
      let edits: DraftEdit[] = [];
      for (let i = 0; i < 30; i++) edits = step(base, next, edits);
      const { model, dropped, steps } = replay(base, edits);
      expect(dropped, `seed ${seed}`).toEqual([]);
      expect(new Set(edits.map((e) => e.n)).size, `seed ${seed}`).toBe(edits.length);
      if (edits.length === 0) continue;
      const request = EditsRequest.parse(toRequest({ base: 1, edits: steps, note: 'n' }));
      const server = applyEdits(request.edits, { revision: 1, ...base } as RestructuredModel, [], context);
      // A draft that is back at the revision, or that leaves no component of the system, is refused as a whole.
      if (!server.ok) expect(server.findings.map((f) => f.path), `seed ${seed}: ${server.findings[0]!.message}`).toEqual(['/edits']);
      else expect(shape(server.model as ModelRecords, base), `seed ${seed}`).toEqual(shape(model, base));
      longest = Math.max(longest, edits.length);
    }
    expect(longest).toBeGreaterThan(10);
  });
});
