import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ComponentsOutput } from '../contracts/components.js';
import { InteractionsOutput } from '../contracts/interactions.js';
import type { Basis } from '../contracts/model.js';
import { PatchOp, PatchOutcome } from '../contracts/patch.js';
import { applyPatch, type PatchModel } from './patch.js';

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

  it('every op and outcome parses', () => {
    const ops: PatchOp[] = [{ op: 'add_component', id: 'C4', name: 'n', kind: 'component', purpose: 'p', boundaryRationale: null }, rel(), { op: 'merge_responsibility', responsibilityId: 'C2.R2', into: 'C2.R1', text: 't' }];
    for (const op of ops) expect(PatchOp.safeParse(op).success).toBe(true);
    for (const o of applyPatch(model, ops).outcomes) expect(PatchOutcome.safeParse(o).success).toBe(true);
  });
});
