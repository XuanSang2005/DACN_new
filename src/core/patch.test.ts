import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ComponentsOutput } from '../contracts/components.js';
import { InteractionsOutput } from '../contracts/interactions.js';
import type { Basis } from '../contracts/model.js';
import { PatchOp, PatchOutcome } from '../contracts/patch.js';
import type { ChangeRecord } from '../contracts/restructure.js';
import { applyPatch, mergedInto, type PatchModel } from './patch.js';

const readJson = (path: string): any => JSON.parse(readFileSync(new URL(`../../cases/${path}`, import.meta.url), 'utf8'));
const components = ComponentsOutput.parse(readJson('clinic/gold/3-components.json').output).components;
const relationships = InteractionsOutput.parse(readJson('clinic/gold/5-interactions.json').output).relationships;
const model: PatchModel = { components, relationships };

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}
deepFreeze(model);

const comp = (m: PatchModel, id: string) => m.components.find((c) => c.id === id)!;
const rel = (o: Partial<Extract<PatchOp, { op: 'add_relationship' }>> = {}): PatchOp => ({ op: 'add_relationship', from: 'C1', to: 'C3', capability: 'x', sourceRequirementIds: [], basis: 'inferred', mode: 'unknown', rationale: null, ...o });

describe('core/patch.ts', () => {
  it('an empty patch returns an equal model and does not mutate', () => {
    const { model: out, outcomes } = applyPatch(model, []);
    expect(out).toEqual(model);
    expect(out).not.toBe(model);
    expect(outcomes).toEqual([]);
  });

  it('add_component then move_operation and move_responsibility into it (a split)', () => {
    const { model: out, outcomes } = applyPatch(model, [
      { op: 'add_component', id: 'C4', name: 'Tra cứu lịch', kind: 'component', purpose: 'p', boundaryRationale: 'r' },
      { op: 'move_operation', operationId: 'OP4', to: 'C4' },
      { op: 'move_responsibility', responsibilityId: 'C3.R2', to: 'C4' },
    ]);
    expect(outcomes).toEqual([
      { status: 'applied', subjectIds: ['C4'], droppedRelationshipIds: [] },
      { status: 'applied', subjectIds: ['OP4', 'C4', 'C3'], droppedRelationshipIds: [] },
      { status: 'applied', subjectIds: ['C3.R2', 'C4', 'C3'], droppedRelationshipIds: [] },
    ]);
    expect(comp(out, 'C3').operationIds).toEqual(['OP3']);
    expect(comp(out, 'C4')).toMatchObject({ operationIds: ['OP4'], responsibilities: [{ id: 'C3.R2' }] });
    expect(comp(out, 'C3').responsibilities.map((r) => r.id)).toEqual(['C3.R1']);
  });

  it('merge: move everything, then remove_component drops its relationships', () => {
    const { model: out, outcomes } = applyPatch(model, [
      { op: 'move_operation', operationId: 'OP3', to: 'C1' },
      { op: 'move_operation', operationId: 'OP4', to: 'C1' },
      { op: 'move_responsibility', responsibilityId: 'C3.R1', to: 'C1' },
      { op: 'move_responsibility', responsibilityId: 'C3.R2', to: 'C1' },
      { op: 'remove_component', componentId: 'C3' },
    ]);
    expect(outcomes[4]).toEqual({ status: 'applied', subjectIds: ['C3'], droppedRelationshipIds: ['REL1', 'REL3'] });
    expect(out.components.map((c) => c.id)).toEqual(['C1', 'C2']);
    expect(out.relationships.map((r) => r.id)).toEqual(['REL2']);
  });

  it('remove_component of a non-empty component is rejected and changes nothing', () => {
    const { model: out, outcomes } = applyPatch(model, [{ op: 'remove_component', componentId: 'C3' }]);
    expect(outcomes).toEqual([{ status: 'rejected', reason: 'not_empty' }]);
    expect(out).toEqual(model);
  });

  it('add_responsibility gets the next free number of its component, never one a moved responsibility holds', () => {
    const { model: out, outcomes } = applyPatch(model, [
      { op: 'move_responsibility', responsibilityId: 'C1.R4', to: 'C3' },
      { op: 'add_responsibility', componentId: 'C1', text: 'Mới.', sourceRequirementIds: ['R2'], basis: 'explicit' },
    ]);
    expect(outcomes[1]).toEqual({ status: 'applied', subjectIds: ['C1.R5', 'C1'], droppedRelationshipIds: [] });
    expect(comp(out, 'C1').responsibilities.map((r) => r.id)).toEqual(['C1.R1', 'C1.R2', 'C1.R3', 'C1.R5']);
  });

  it('add_relationship: next REL number, mode carried; self, duplicate pair and unknown ends rejected', () => {
    const { model: out, outcomes } = applyPatch(model, [rel({ mode: 'async' }), rel(), rel({ to: 'C1' }), rel({ to: 'C9' }), rel({ from: 'C3', to: 'C2' })]);
    expect(outcomes.map((o) => (o.status === 'applied' ? o.subjectIds[0] : o.reason))).toEqual(['REL4', 'duplicate_pair', 'self_dependency', 'unknown_component', 'duplicate_pair']);
    expect(out.relationships.at(-1)).toEqual({ id: 'REL4', from: 'C1', to: 'C3', capability: 'x', sourceRequirementIds: [], basis: 'inferred', mode: 'async', rationale: null, operationIds: [], workflowIds: [] });
  });

  it('a removed relationship number is not reused', () => {
    const { outcomes } = applyPatch(model, [
      { op: 'move_operation', operationId: 'OP3', to: 'C1' },
      { op: 'move_operation', operationId: 'OP4', to: 'C1' },
      { op: 'move_responsibility', responsibilityId: 'C3.R1', to: 'C1' },
      { op: 'move_responsibility', responsibilityId: 'C3.R2', to: 'C1' },
      { op: 'remove_component', componentId: 'C3' },
      rel({ from: 'C2', to: 'C1' }),
    ]);
    expect(outcomes[5]).toMatchObject({ subjectIds: ['REL4', 'C2', 'C1'] });
  });

  it('rejections: unknown component, unknown responsibility, already there, duplicate id', () => {
    const { outcomes } = applyPatch(model, [
      { op: 'move_operation', operationId: 'OP1', to: 'C9' },
      { op: 'move_operation', operationId: 'OP1', to: 'C1' },
      { op: 'move_responsibility', responsibilityId: 'C9.R1', to: 'C1' },
      { op: 'move_responsibility', responsibilityId: 'C1.R1', to: 'C1' },
      { op: 'add_responsibility', componentId: 'C9', text: 't', sourceRequirementIds: [], basis: 'inferred' },
      { op: 'update_rationale', componentId: 'C9', boundaryRationale: 'r' },
      { op: 'add_component', id: 'C1', name: 'n', kind: 'component', purpose: 'p', boundaryRationale: null },
    ]);
    expect(outcomes.map((o) => (o.status === 'rejected' ? o.reason : 'applied'))).toEqual([
      'unknown_component',
      'already_there',
      'unknown_responsibility',
      'already_there',
      'unknown_component',
      'unknown_component',
      'duplicate_id',
    ]);
  });

  it('update_rationale replaces the text; move_operation of an operation nobody holds just adds it', () => {
    const { model: out, outcomes } = applyPatch(model, [
      { op: 'update_rationale', componentId: 'C2', boundaryRationale: 'Mới.' },
      { op: 'move_operation', operationId: 'OP9', to: 'C2' },
    ]);
    expect(comp(out, 'C2').boundaryRationale).toBe('Mới.');
    expect(outcomes[1]).toEqual({ status: 'applied', subjectIds: ['OP9', 'C2'], droppedRelationshipIds: [] });
  });

  it('move_operation to a component that holds it already, taken from another that does too, lists it once', () => {
    // Step 3 keeps an operation in both (STEP3-SHARED-OPERATION): C1 is the first holder of OP3 here, C3 the second.
    const shared: PatchModel = { ...model, components: model.components.map((c) => (c.id === 'C1' ? { ...c, operationIds: [...c.operationIds, 'OP3'] } : c)) };
    const { model: out, outcomes } = applyPatch(shared, [{ op: 'move_operation', operationId: 'OP3', to: 'C3' }]);
    expect(outcomes[0]).toEqual({ status: 'applied', subjectIds: ['OP3', 'C3', 'C1'], droppedRelationshipIds: [] });
    expect([comp(out, 'C1').operationIds, comp(out, 'C3').operationIds]).toEqual([['OP1', 'OP2'], ['OP3', 'OP4']]);
  });

  it('merge_responsibility: one goes, the one kept says the merged text and rests on the requirements of both', () => {
    const text = 'Chặn truy cập khác chủ sở hữu, kể cả hủy lịch không phải của mình.';
    const { model: out, outcomes } = applyPatch(model, [{ op: 'merge_responsibility', responsibilityId: 'C1.R3', into: 'C2.R1', text }]);
    expect(outcomes).toEqual([{ status: 'applied', subjectIds: ['C1.R3', 'C2.R1', 'C1', 'C2'], droppedRelationshipIds: [] }]);
    expect(comp(out, 'C1').responsibilities.map((r) => r.id)).toEqual(['C1.R1', 'C1.R2', 'C1.R4']);
    // Text and sources change together: run 2026-11-18T17-03-00-342Z cited the cancel requirement on a sentence that did not mention cancelling.
    expect(comp(out, 'C2').responsibilities[0]).toEqual({ id: 'C2.R1', text, sourceRequirementIds: ['R4', 'R2'], basis: 'explicit' });
  });

  it('merge_responsibility inside one component lists the component once and cites a shared requirement once', () => {
    const { model: out, outcomes } = applyPatch(model, [{ op: 'merge_responsibility', responsibilityId: 'C2.R2', into: 'C2.R1', text: 't' }]);
    expect(outcomes[0]).toEqual({ status: 'applied', subjectIds: ['C2.R2', 'C2.R1', 'C2'], droppedRelationshipIds: [] });
    expect(comp(out, 'C2').responsibilities.map((r) => [r.id, r.sourceRequirementIds])).toEqual([['C2.R1', ['R4']], ['C2.R3', ['R4']]]);
  });

  it('merge_responsibility: a stated rule stays explicit; anything that rests on an assumption stays unknown', () => {
    const basisOf = (from: Basis, into: Basis) => {
      const [a, b, ...rest] = comp(model, 'C2').responsibilities;
      const start = { ...model, components: model.components.map((c) => (c.id === 'C2' ? { ...c, responsibilities: [{ ...a!, basis: into }, { ...b!, basis: from }, ...rest] } : c)) };
      return comp(applyPatch(start, [{ op: 'merge_responsibility', responsibilityId: b!.id, into: a!.id, text: 't' }]).model, 'C2').responsibilities[0]!.basis;
    };
    expect([basisOf('explicit', 'inferred'), basisOf('inferred', 'explicit'), basisOf('inferred', 'inferred')]).toEqual(['explicit', 'explicit', 'inferred']);
    expect([basisOf('unknown', 'unknown'), basisOf('unknown', 'explicit'), basisOf('explicit', 'unknown')]).toEqual(['unknown', 'unknown', 'unknown']);
  });

  it('merge_responsibility: into itself, an unknown or an already merged responsibility is rejected', () => {
    const { model: out, outcomes } = applyPatch(model, [
      { op: 'merge_responsibility', responsibilityId: 'C2.R1', into: 'C2.R1', text: 't' },
      { op: 'merge_responsibility', responsibilityId: 'C9.R1', into: 'C2.R1', text: 't' },
      { op: 'merge_responsibility', responsibilityId: 'C2.R2', into: 'C9.R1', text: 't' },
      { op: 'merge_responsibility', responsibilityId: 'C2.R2', into: 'C2.R1', text: 't' },
      { op: 'merge_responsibility', responsibilityId: 'C2.R3', into: 'C2.R2', text: 't' },
    ]);
    expect(outcomes.map((o) => (o.status === 'rejected' ? o.reason : o.status))).toEqual(['same_responsibility', 'unknown_responsibility', 'unknown_responsibility', 'applied', 'unknown_responsibility']);
    expect(comp(out, 'C2').responsibilities.map((r) => r.id)).toEqual(['C2.R1', 'C2.R3']);
  });

  it('drop_relationship removes one dependency; an unknown or already dropped one is rejected', () => {
    const { model: out, outcomes } = applyPatch(model, [
      { op: 'drop_relationship', relationshipId: 'REL3' },
      { op: 'drop_relationship', relationshipId: 'REL3' },
      { op: 'drop_relationship', relationshipId: 'REL9' },
    ]);
    expect(outcomes[0]).toEqual({ status: 'applied', subjectIds: ['REL3', 'C3', 'C1'], droppedRelationshipIds: [] });
    expect(outcomes.slice(1).map((o) => (o.status === 'rejected' ? o.reason : o.status))).toEqual(['unknown_relationship', 'unknown_relationship']);
    expect(out.relationships.map((r) => r.id)).toEqual(['REL1', 'REL2']);
    expect(out.components).toEqual(model.components);
  });

  it('a dropped relationship number is not reused by a later add', () => {
    const { model: out } = applyPatch(model, [{ op: 'drop_relationship', relationshipId: 'REL3' }, rel({ from: 'C2', to: 'C3' })]);
    expect(out.relationships.map((r) => r.id)).toEqual(['REL1', 'REL2', 'REL4']);
  });

  describe('no id is given out twice', () => {
    it('a responsibility merged away keeps its number, also as the highest one of its component', () => {
      // Run mama-crm/cmp-sonnet56-mama-crm-r2, pass 0: C9.R2 was merged into C9.R1 and the same pass gave C9.R2 to another obligation.
      const { model: out, outcomes } = applyPatch(model, [
        { op: 'merge_responsibility', responsibilityId: 'C2.R3', into: 'C2.R1', text: 't' },
        { op: 'add_responsibility', componentId: 'C2', text: 'Mới.', sourceRequirementIds: ['R4'], basis: 'explicit' },
      ]);
      expect(outcomes[1]).toMatchObject({ subjectIds: ['C2.R4', 'C2'] });
      expect(comp(out, 'C2').responsibilities.map((r) => r.id)).toEqual(['C2.R1', 'C2.R2', 'C2.R4']);
    });

    it('what the patch itself adds and takes out again does not come back either', () => {
      const added: PatchOp = { op: 'add_component', id: 'C4', name: 'n', kind: 'component', purpose: 'p', boundaryRationale: null };
      const { model: out, outcomes } = applyPatch(model, [rel(), { op: 'drop_relationship', relationshipId: 'REL4' }, rel(), added, { op: 'remove_component', componentId: 'C4' }, added]);
      expect(out.relationships.map((r) => r.id)).toEqual(['REL1', 'REL2', 'REL3', 'REL5']);
      expect(outcomes[5]).toEqual({ status: 'rejected', reason: 'duplicate_id' });
    });

    it('nor does one an earlier patch took out, when the caller names it', () => {
      const retired = Object.freeze(['C4', 'C1.R5', 'REL6']);
      const { outcomes } = applyPatch(model, [
        { op: 'add_component', id: 'C4', name: 'n', kind: 'component', purpose: 'p', boundaryRationale: null },
        { op: 'add_component', id: 'C5', name: 'n', kind: 'component', purpose: 'p', boundaryRationale: null },
        { op: 'add_responsibility', componentId: 'C1', text: 'Mới.', sourceRequirementIds: [], basis: 'inferred' },
        rel(),
      ], retired);
      expect(outcomes.map((o) => (o.status === 'applied' ? o.subjectIds[0] : o.reason))).toEqual(['duplicate_id', 'C5', 'C1.R6', 'REL7']);
    });
  });

  describe('the operations only the reviewer makes (step 9)', () => {
    const reasonOf = (ops: PatchOp[], from: PatchModel = model) => applyPatch(from, ops).outcomes.map((o) => (o.status === 'rejected' ? o.reason : o.status));
    const resp = (m: PatchModel, id: string) => m.components.flatMap((c) => c.responsibilities).find((r) => r.id === id)!;

    it('edit_component changes what is given and nothing else', () => {
      const { model: out, outcomes } = applyPatch(model, [
        { op: 'edit_component', componentId: 'C1', name: 'Lịch hẹn', purpose: null },
        { op: 'edit_component', componentId: 'C2', name: null, purpose: 'Giữ quyền.' },
      ]);
      expect(outcomes.map((o) => (o.status === 'applied' ? o.subjectIds : o.reason))).toEqual([['C1'], ['C2']]);
      expect(comp(out, 'C1')).toEqual({ ...comp(model, 'C1'), name: 'Lịch hẹn' });
      expect(comp(out, 'C2')).toEqual({ ...comp(model, 'C2'), purpose: 'Giữ quyền.' });
      expect(reasonOf([{ op: 'edit_component', componentId: 'C9', name: 'x', purpose: null }, { op: 'edit_component', componentId: 'C1', name: comp(model, 'C1').name, purpose: null }])).toEqual(['unknown_component', 'no_change']);
    });

    it('merge_component: operations, responsibilities and dependencies go to the other one with their ids; what would link it to itself is dropped', () => {
      const { model: out, outcomes } = applyPatch(model, [{ op: 'merge_component', componentId: 'C3', into: 'C2' }]);
      // REL1 C3 → C2 is between the two; REL3 C3 → C1 is now C2 → C1.
      expect(outcomes).toEqual([{ status: 'applied', subjectIds: ['C3', 'C2'], droppedRelationshipIds: ['REL1'] }]);
      expect(out.components.map((c) => c.id)).toEqual(['C1', 'C2']);
      expect(comp(out, 'C2')).toMatchObject({ operationIds: ['OP3', 'OP4'], responsibilities: [{ id: 'C2.R1' }, { id: 'C2.R2' }, { id: 'C2.R3' }, { id: 'C3.R1' }, { id: 'C3.R2' }] });
      expect(out.relationships).toEqual([model.relationships[1], { ...model.relationships[2], from: 'C2' }]);
    });

    it('merge_component: a dependency that would double an existing pair is dropped, and an operation both hold is held once', () => {
      const shared: PatchModel = { ...model, components: model.components.map((c) => (c.id === 'C1' ? { ...c, operationIds: [...c.operationIds, 'OP3'] } : c)) };
      const { model: out, outcomes } = applyPatch(shared, [{ op: 'merge_component', componentId: 'C3', into: 'C1' }]);
      // REL1 C3 → C2 would double REL2 C1 → C2, and REL3 C3 → C1 is between the two.
      expect(outcomes[0]).toMatchObject({ droppedRelationshipIds: ['REL1', 'REL3'] });
      expect(out.relationships.map((r) => r.id)).toEqual(['REL2']);
      expect(comp(out, 'C1').operationIds).toEqual(['OP1', 'OP2', 'OP3', 'OP4']);
      // Two dependencies of the one that goes can also meet each other: C4 → C3 and C4 → C1 are one pair after the merge.
      const both = applyPatch({ ...model, components: [...model.components, { ...comp(model, 'C2'), id: 'C4', responsibilities: [], operationIds: [] }], relationships: [...model.relationships, { ...model.relationships[0]!, id: 'REL4', from: 'C4', to: 'C3' }, { ...model.relationships[0]!, id: 'REL5', from: 'C4', to: 'C1' }] }, [{ op: 'merge_component', componentId: 'C3', into: 'C1' }]);
      expect(both.outcomes[0]).toMatchObject({ droppedRelationshipIds: ['REL1', 'REL3', 'REL4'] });
    });

    it('merge_component: into itself, or with a component that is not there, is rejected; the id that went does not come back', () => {
      expect(reasonOf([{ op: 'merge_component', componentId: 'C1', into: 'C1' }, { op: 'merge_component', componentId: 'C9', into: 'C1' }, { op: 'merge_component', componentId: 'C1', into: 'C9' }])).toEqual(['same_component', 'unknown_component', 'unknown_component']);
      expect(reasonOf([{ op: 'merge_component', componentId: 'C3', into: 'C1' }, { op: 'add_component', id: 'C3', name: 'n', kind: 'component', purpose: 'p', boundaryRationale: null }])).toEqual(['applied', 'duplicate_id']);
    });

    it('edit_responsibility and remove_responsibility', () => {
      const { model: out, outcomes } = applyPatch(model, [
        { op: 'edit_responsibility', responsibilityId: 'C2.R3', text: 'Biết ai đang hỏi.', sourceRequirementIds: ['R4', 'R2'], basis: 'explicit' },
        { op: 'edit_responsibility', responsibilityId: 'C1.R1', text: null, sourceRequirementIds: null, basis: 'inferred' },
        { op: 'remove_responsibility', responsibilityId: 'C2.R2' },
        { op: 'add_responsibility', componentId: 'C2', text: 'Mới.', sourceRequirementIds: [], basis: 'inferred' },
      ]);
      expect(outcomes.map((o) => (o.status === 'applied' ? o.subjectIds : o.reason))).toEqual([['C2.R3', 'C2'], ['C1.R1', 'C1'], ['C2.R2', 'C2'], ['C2.R4', 'C2']]);
      expect(resp(out, 'C2.R3')).toEqual({ id: 'C2.R3', text: 'Biết ai đang hỏi.', sourceRequirementIds: ['R4', 'R2'], basis: 'explicit' });
      expect(resp(out, 'C1.R1')).toEqual({ ...resp(model, 'C1.R1'), basis: 'inferred' });
      expect(comp(out, 'C2').responsibilities.map((r) => r.id)).toEqual(['C2.R1', 'C2.R3', 'C2.R4']);
      expect(reasonOf([
        { op: 'edit_responsibility', responsibilityId: 'C9.R1', text: 't', sourceRequirementIds: null, basis: null },
        { op: 'edit_responsibility', responsibilityId: 'C1.R1', text: null, sourceRequirementIds: ['R1'], basis: 'explicit' },
        { op: 'remove_responsibility', responsibilityId: 'C9.R1' },
      ])).toEqual(['unknown_responsibility', 'no_change', 'unknown_responsibility']);
    });

    it('edit_relationship changes what is given; the ends stay', () => {
      const { model: out, outcomes } = applyPatch(model, [{ op: 'edit_relationship', relationshipId: 'REL3', capability: null, mode: 'async', sourceRequirementIds: ['R4'], basis: 'explicit' }]);
      expect(outcomes[0]).toEqual({ status: 'applied', subjectIds: ['REL3', 'C3', 'C1'], droppedRelationshipIds: [] });
      expect(out.relationships[2]).toEqual({ ...model.relationships[2], mode: 'async', sourceRequirementIds: ['R4'], basis: 'explicit' });
      const nothing = { capability: null, mode: null, sourceRequirementIds: null, basis: null };
      expect(reasonOf([{ op: 'edit_relationship', relationshipId: 'REL9', ...nothing, mode: 'sync' }, { op: 'edit_relationship', relationshipId: 'REL3', ...nothing, mode: 'unknown' }])).toEqual(['unknown_relationship', 'no_change']);
    });

    it('edit_relationship takes the reason of the new words with them; other reasons alone are no change', () => {
      const words = { op: 'edit_relationship' as const, relationshipId: 'REL3', capability: 'say it anew', mode: null, sourceRequirementIds: null, basis: null, rationale: 'because' };
      expect(applyPatch(model, [words]).model.relationships[2]).toEqual({ ...model.relationships[2], capability: 'say it anew', rationale: 'because' });
      expect(reasonOf([{ ...words, capability: model.relationships[2]!.capability }])).toEqual(['no_change']);
    });

    it('move_operation takes an operation two components hold from the one that is named', () => {
      // Step 3 keeps an operation in both (STEP3-SHARED-OPERATION).
      const shared: PatchModel = { ...model, components: model.components.map((c) => (c.id === 'C1' ? { ...c, operationIds: [...c.operationIds, 'OP4'] } : c)) };
      const { model: out, outcomes } = applyPatch(shared, [{ op: 'move_operation', operationId: 'OP4', to: 'C1', from: 'C3' }]);
      expect(outcomes[0]).toEqual({ status: 'applied', subjectIds: ['OP4', 'C1', 'C3'], droppedRelationshipIds: [] });
      expect([comp(out, 'C1').operationIds, comp(out, 'C3').operationIds]).toEqual([['OP1', 'OP2', 'OP4'], ['OP3']]);
    });
  });

  it('mergedInto follows a component through every merge of a change log', () => {
    const change = (kind: ChangeRecord['kind'], ...subjectIds: string[]): ChangeRecord => ({ id: 'CHG1', kind, subjectIds, reason: 'r', issueIds: [] });
    const now = mergedInto([change('merge_component', 'C3', 'C1'), change('move_operation', 'OP1', 'C4', 'C2'), change('merge_component', 'C1', 'C5')]);
    expect(['C3', 'C1', 'C2', 'C5'].map(now)).toEqual(['C5', 'C5', 'C2', 'C5']);
  });

  it('every op and outcome parses', () => {
    const ops: PatchOp[] = [
      { op: 'add_component', id: 'C4', name: 'n', kind: 'component', purpose: 'p', boundaryRationale: null }, rel(), { op: 'merge_responsibility', responsibilityId: 'C2.R2', into: 'C2.R1', text: 't' },
      { op: 'edit_component', componentId: 'C4', name: 'm', purpose: null }, { op: 'merge_component', componentId: 'C4', into: 'C1' }, { op: 'remove_responsibility', responsibilityId: 'C2.R3' },
      { op: 'edit_responsibility', responsibilityId: 'C2.R1', text: 'u', sourceRequirementIds: null, basis: null }, { op: 'edit_relationship', relationshipId: 'REL1', capability: null, mode: 'async', sourceRequirementIds: null, basis: null },
      { op: 'move_operation', operationId: 'OP1', to: 'C1', from: 'C1' },
    ];
    for (const op of ops) expect(PatchOp.safeParse(op).success).toBe(true);
    for (const o of applyPatch(model, ops).outcomes) expect(PatchOutcome.safeParse(o).success).toBe(true);
  });
});
