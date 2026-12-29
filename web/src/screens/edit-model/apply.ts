import type { Basis, Component, ModelRecords, Responsibility, ReviewerEdit } from '../../api/types';

// One change by hand applied to a model, for the preview of the draft. The rules are the server's, which applies the whole
// list again when it is saved: a change that does not fit the model as it stands is refused and changes nothing.

export interface Applied {
  model: ModelRecords;
  /** What the change is about, the subject first, as the change log of a revision names it. */
  subjectIds: string[];
}

/** Explicit says that a requirement states it: without one the record counts as inferred. */
export const settledBasis = (basis: Basis, sources: readonly string[]): Basis => (basis === 'explicit' && sources.length === 0 ? 'inferred' : basis);

export const operationsOf = (c: Component): string[] => c.operationIds ?? [];

/** The record as an edit leaves it, or null when nothing in it differs: the server refuses such an edit. */
const differing = <T extends object>(was: T, is: T): T | null => (JSON.stringify(was) === JSON.stringify(is) ? null : is);

/** What an edit says about the sources and the label of a record; null is as it was. */
function relabelled<T extends { sourceRequirementIds: string[]; basis: Basis }>(record: T, edit: { sourceRequirementIds: string[] | null; basis: Basis | null }): T {
  const sources = edit.sourceRequirementIds ?? record.sourceRequirementIds;
  return { ...record, sourceRequirementIds: sources, basis: settledBasis(edit.basis ?? record.basis, sources) };
}

/** The model after `edit`, or null when the edit does not fit it. `newId` is what the preview calls a responsibility or a dependency it adds (the server gives it its real id). */
export function applyEdit({ components, relationships }: ModelRecords, edit: ReviewerEdit, newId: string): Applied | null {
  const component = (id: string) => components.find((c) => c.id === id);
  const ownerOf = (responsibilityId: string) => components.find((c) => c.responsibilities.some((r) => r.id === responsibilityId));
  const pair = (from: string, to: string) => relationships.some((r) => r.from === from && r.to === to);
  const withComponent = (id: string, change: (c: Component) => Component) => components.map((c) => (c.id === id ? change(c) : c));
  const withResponsibilities = (owner: Component, change: (list: Responsibility[]) => Responsibility[]) => withComponent(owner.id, (c) => ({ ...c, responsibilities: change(c.responsibilities) }));

  switch (edit.op) {
    case 'add_component': {
      if (component(edit.key)) return null;
      const added: Component = { id: edit.key, name: edit.name, kind: edit.kind, purpose: edit.purpose, responsibilities: [], boundaryRationale: null, operationIds: [] };
      return { model: { components: [...components, added], relationships }, subjectIds: [edit.key] };
    }
    case 'edit_component': {
      const was = component(edit.componentId);
      const is = was && differing(was, { ...was, name: edit.name ?? was.name, purpose: edit.purpose ?? was.purpose });
      return is ? { model: { components: withComponent(is.id, () => is), relationships }, subjectIds: [is.id] } : null;
    }
    case 'merge_component': {
      const [gone, into] = [component(edit.componentId), component(edit.into)];
      if (!gone || !into || gone === into || gone.kind !== into.kind) return null;
      const merged = withComponent(into.id, (c) => ({ ...c, operationIds: [...new Set([...operationsOf(c), ...operationsOf(gone)])], responsibilities: [...c.responsibilities, ...gone.responsibilities] }));
      const end = (id: string) => (id === gone.id ? into.id : id);
      const left = relationships.flatMap((r) => {
        if (r.from !== gone.id && r.to !== gone.id) return [r];
        const moved = { ...r, from: end(r.from), to: end(r.to) };
        return moved.from === moved.to || pair(moved.from, moved.to) ? [] : [moved];
      });
      return { model: { components: merged.filter((c) => c.id !== gone.id), relationships: left }, subjectIds: [gone.id, into.id] };
    }
    case 'remove_component': {
      const gone = component(edit.componentId);
      if (!gone || operationsOf(gone).length > 0) return null;
      return { model: { components: components.filter((c) => c !== gone), relationships: relationships.filter((r) => r.from !== gone.id && r.to !== gone.id) }, subjectIds: [gone.id] };
    }
    case 'move_operation': {
      // Several components can hold one: whoever moves it says which one holds it, so it leaves all the others (src/steps/9-review/step.ts).
      const to = component(edit.to);
      const holds = (c: Component) => operationsOf(c).includes(edit.operationId);
      const from = components.filter((c) => c !== to && holds(c));
      if (!to || to.kind === 'external_system' || (from.length === 0 && holds(to))) return null;
      const moved = components.map((c) => {
        if (from.includes(c)) return { ...c, operationIds: operationsOf(c).filter((id) => id !== edit.operationId) };
        return c === to && !holds(c) ? { ...c, operationIds: [...operationsOf(c), edit.operationId] } : c;
      });
      return { model: { components: moved, relationships }, subjectIds: [edit.operationId, to.id, ...from.map((c) => c.id)] };
    }
    case 'move_responsibility': {
      const [from, to] = [ownerOf(edit.responsibilityId), component(edit.to)];
      if (!from || !to || from === to) return null;
      const moving = from.responsibilities.find((r) => r.id === edit.responsibilityId)!;
      const moved = components.map((c) => (c === from ? { ...c, responsibilities: c.responsibilities.filter((r) => r !== moving) } : c === to ? { ...c, responsibilities: [...c.responsibilities, moving] } : c));
      return { model: { components: moved, relationships }, subjectIds: [moving.id, to.id, from.id] };
    }
    case 'add_responsibility': {
      const owner = component(edit.componentId);
      if (!owner) return null;
      const added = { id: newId, text: edit.text, sourceRequirementIds: edit.sourceRequirementIds, basis: settledBasis(edit.basis, edit.sourceRequirementIds) };
      return { model: { components: withResponsibilities(owner, (list) => [...list, added]), relationships }, subjectIds: [newId, owner.id] };
    }
    case 'edit_responsibility': {
      const owner = ownerOf(edit.responsibilityId);
      const was = owner?.responsibilities.find((r) => r.id === edit.responsibilityId);
      const is = was && differing(was, { ...relabelled(was, edit), text: edit.text ?? was.text });
      return is ? { model: { components: withResponsibilities(owner!, (list) => list.map((r) => (r === was ? is : r))), relationships }, subjectIds: [is.id, owner!.id] } : null;
    }
    case 'remove_responsibility': {
      const owner = ownerOf(edit.responsibilityId);
      if (!owner) return null;
      return { model: { components: withResponsibilities(owner, (list) => list.filter((r) => r.id !== edit.responsibilityId)), relationships }, subjectIds: [edit.responsibilityId, owner.id] };
    }
    case 'add_relationship': {
      const { from, to, capability, mode, sourceRequirementIds } = edit;
      if (!component(from) || !component(to) || from === to || pair(from, to)) return null;
      const added = { id: newId, from, to, capability, sourceRequirementIds, basis: settledBasis(edit.basis, sourceRequirementIds), mode, rationale: null, operationIds: [], workflowIds: [] };
      return { model: { components, relationships: [...relationships, added] }, subjectIds: [newId, from, to] };
    }
    case 'edit_relationship': {
      const was = relationships.find((r) => r.id === edit.relationshipId);
      const is = was && differing({ ...was, mode: was.mode ?? 'unknown' }, { ...relabelled(was, edit), capability: edit.capability ?? was.capability, mode: edit.mode ?? was.mode ?? 'unknown' });
      return is ? { model: { components, relationships: relationships.map((r) => (r === was ? is : r)) }, subjectIds: [is.id, is.from, is.to] } : null;
    }
    case 'drop_relationship': {
      const gone = relationships.find((r) => r.id === edit.relationshipId);
      if (!gone) return null;
      return { model: { components, relationships: relationships.filter((r) => r !== gone) }, subjectIds: [gone.id, gone.from, gone.to] };
    }
  }
}
