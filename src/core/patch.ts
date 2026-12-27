import type { ComponentCandidate } from '../contracts/components.js';
import type { InteractionRecord } from '../contracts/interactions.js';
import type { Basis } from '../contracts/model.js';
import type { PatchOp, PatchOutcome } from '../contracts/patch.js';

// Applies patch operations to a component model, one after the other. Pure:
// returns a new model and one outcome per op; an op that does not fit the model
// as it stands is rejected and changes nothing. Ids are stable: a moved
// responsibility keeps its id, so mappings stay valid. No id is given out twice,
// also when its record is gone: concerns, scenarios and mappings that name it
// are carried over to the next revision by id (ADR 0018).

export interface PatchModel {
  components: ComponentCandidate[];
  relationships: InteractionRecord[];
}

/** Next number after the highest `<prefix><n>` among `ids`. */
function next(ids: Iterable<string>, prefix: string): number {
  let max = 0;
  for (const id of ids) {
    if (!id.startsWith(prefix)) continue;
    const n = Number(id.slice(prefix.length));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return max + 1;
}

const applied = (subjectIds: string[], droppedRelationshipIds: string[] = []): PatchOutcome => ({ status: 'applied', subjectIds, droppedRelationshipIds });
const rejected = (reason: Extract<PatchOutcome, { status: 'rejected' }>['reason']): PatchOutcome => ({ status: 'rejected', reason });

/** What rests on an assumed answer in any part stays unknown; otherwise one side that a requirement states makes it explicit. */
function mergedBasis(a: Basis, b: Basis): Basis {
  if (a === 'unknown' || b === 'unknown') return 'unknown';
  return a === 'explicit' || b === 'explicit' ? 'explicit' : 'inferred';
}

/** `retired`: the ids that earlier patches of the same model took out of it. The applier cannot see them, and none may come back. */
export function applyPatch(model: PatchModel, ops: readonly PatchOp[], retired: readonly string[] = []): { model: PatchModel; outcomes: PatchOutcome[] } {
  const components: ComponentCandidate[] = model.components.map((c) => ({ ...c, responsibilities: [...c.responsibilities], operationIds: [...c.operationIds] }));
  let relationships: InteractionRecord[] = [...model.relationships];
  const find = (id: string) => components.find((c) => c.id === id);
  /** Every id given out so far; an op that takes a record out leaves its id here. */
  const given = new Set([...retired, ...components.flatMap((c) => [c.id, ...c.responsibilities.map((r) => r.id)]), ...relationships.map((r) => r.id)]);
  const newId = (prefix: string) => {
    const id = `${prefix}${next(given, prefix)}`;
    given.add(id);
    return id;
  };

  const outcomes = ops.map((op): PatchOutcome => {
    switch (op.op) {
      case 'add_component': {
        if (given.has(op.id)) return rejected('duplicate_id');
        given.add(op.id);
        components.push({ id: op.id, name: op.name, kind: op.kind, purpose: op.purpose, responsibilities: [], boundaryRationale: op.boundaryRationale, operationIds: [] });
        return applied([op.id]);
      }
      case 'move_operation': {
        const to = find(op.to);
        if (!to) return rejected('unknown_component');
        const from = components.find((c) => c.operationIds.includes(op.operationId));
        if (from === to) return rejected('already_there');
        if (from) from.operationIds = from.operationIds.filter((id) => id !== op.operationId);
        to.operationIds.push(op.operationId);
        return applied([op.operationId, to.id, ...(from ? [from.id] : [])]);
      }
      case 'move_responsibility': {
        const to = find(op.to);
        if (!to) return rejected('unknown_component');
        const from = components.find((c) => c.responsibilities.some((r) => r.id === op.responsibilityId));
        if (!from) return rejected('unknown_responsibility');
        if (from === to) return rejected('already_there');
        const responsibility = from.responsibilities.find((r) => r.id === op.responsibilityId)!;
        from.responsibilities = from.responsibilities.filter((r) => r.id !== op.responsibilityId);
        to.responsibilities.push(responsibility);
        return applied([op.responsibilityId, to.id, from.id]);
      }
      case 'merge_responsibility': {
        if (op.responsibilityId === op.into) return rejected('same_responsibility');
        const from = components.find((c) => c.responsibilities.some((r) => r.id === op.responsibilityId));
        const owner = components.find((c) => c.responsibilities.some((r) => r.id === op.into));
        if (!from || !owner) return rejected('unknown_responsibility');
        // Text and sources change together: the one kept cites the other's requirements because it now says what they ask for.
        const gone = from.responsibilities.find((r) => r.id === op.responsibilityId)!;
        from.responsibilities = from.responsibilities.filter((r) => r.id !== op.responsibilityId);
        owner.responsibilities = owner.responsibilities.map((r) => (r.id !== op.into ? r : {
          ...r, text: op.text, sourceRequirementIds: [...new Set([...r.sourceRequirementIds, ...gone.sourceRequirementIds])], basis: mergedBasis(r.basis, gone.basis),
        }));
        return applied([op.responsibilityId, op.into, from.id, ...(owner === from ? [] : [owner.id])]);
      }
      case 'add_responsibility': {
        const owner = find(op.componentId);
        if (!owner) return rejected('unknown_component');
        const id = newId(`${owner.id}.R`);
        owner.responsibilities.push({ id, text: op.text, sourceRequirementIds: op.sourceRequirementIds, basis: op.basis });
        return applied([id, owner.id]);
      }
      case 'update_rationale': {
        const target = find(op.componentId);
        if (!target) return rejected('unknown_component');
        target.boundaryRationale = op.boundaryRationale;
        return applied([target.id]);
      }
      case 'remove_component': {
        const target = find(op.componentId);
        if (!target) return rejected('unknown_component');
        if (target.operationIds.length > 0 || target.responsibilities.length > 0) return rejected('not_empty');
        components.splice(components.indexOf(target), 1);
        const dropped = relationships.filter((r) => r.from === target.id || r.to === target.id).map((r) => r.id);
        relationships = relationships.filter((r) => !dropped.includes(r.id));
        return applied([target.id], dropped);
      }
      case 'drop_relationship': {
        const target = relationships.find((r) => r.id === op.relationshipId);
        if (!target) return rejected('unknown_relationship');
        relationships = relationships.filter((r) => r.id !== op.relationshipId);
        return applied([target.id, target.from, target.to]);
      }
      case 'add_relationship': {
        if (!find(op.from) || !find(op.to)) return rejected('unknown_component');
        if (op.from === op.to) return rejected('self_dependency');
        if (relationships.some((r) => r.from === op.from && r.to === op.to)) return rejected('duplicate_pair');
        const id = newId('REL');
        relationships.push({ id, from: op.from, to: op.to, capability: op.capability, sourceRequirementIds: op.sourceRequirementIds, basis: op.basis, mode: op.mode, rationale: op.rationale, operationIds: [], workflowIds: [] });
        return applied([id, op.from, op.to]);
      }
    }
  });

  return { model: { components, relationships }, outcomes };
}
