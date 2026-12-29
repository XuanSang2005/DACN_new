import type { Basis, ModelRecords, RelationshipMode, ReviewerEdit } from '../../api/types';
import { settledBasis } from './apply';
import { addedId, nextN, put, replay, type DraftEdit } from './draft';

// From what a form says to the changes of the draft. A record of the revision is one change however often it is edited: what
// differs from the revision. A record the draft added has no id the server knows, so editing it changes the very change that
// added it; an edit of it is never sent.

export interface ComponentForm { name: string; purpose: string }
export interface ResponsibilityForm { componentId: string; text: string; sourceRequirementIds: string[]; basis: Basis }
export interface DependencyForm { from: string; to: string; capability: string; mode: RelationshipMode; sourceRequirementIds: string[]; basis: Basis }

type Added = Extract<ReviewerEdit, { op: 'add_component' | 'add_responsibility' | 'add_relationship' }>;

/** The change that added a record, by the record's id in the preview; undefined for a record of the revision. */
export const ownEdit = (edits: readonly DraftEdit[], id: string): DraftEdit | undefined =>
  edits.find((e) => (e.edit.op === 'add_component' ? e.edit.key === id : e.edit.op.startsWith('add_') && addedId(e.n) === id));

const append = (edits: readonly DraftEdit[], edit: ReviewerEdit): DraftEdit[] => [...edits, { n: nextN(edits), edit }];
/** What the change of the draft that matches says now: in its place, last when there is none yet, gone when nothing differs any more. */
function say(edits: readonly DraftEdit[], matches: (edit: ReviewerEdit) => boolean, edit: ReviewerEdit | null): DraftEdit[] {
  if (edit === null) return edits.filter((e) => !matches(e.edit));
  return edits.some((e) => matches(e.edit)) ? edits.map((e) => (matches(e.edit) ? { n: e.n, edit } : e)) : append(edits, edit);
}

/** A text as the server keeps it: in one line, without what stands around it. */
export const inLine = (text: string): string => text.trim().replace(/\s+/g, ' ');
/** The value when it is another one, else null: left as it is. */
const other = <T>(was: T, is: T): T | null => (was === is ? null : is);
const otherText = (was: string, is: string): string | null => (inLine(was) === inLine(is) ? null : inLine(is));
const otherList = (was: readonly string[], is: string[]) => (was.length === is.length && was.every((x) => is.includes(x)) ? null : is);
/** The label of a record that is added: a new record is not unknown, the person who adds it says so. */
const addedBasis = ({ basis, sourceRequirementIds }: { basis: Basis; sourceRequirementIds: string[] }) => (settledBasis(basis, sourceRequirementIds) === 'explicit' ? 'explicit' : 'inferred');

export function addComponent(edits: readonly DraftEdit[], form: ComponentForm & { kind: 'component' | 'external_system' }): { edits: DraftEdit[]; id: string } {
  let k = 1;
  while (ownEdit(edits, `NEW${k}`)) k++;
  return { id: `NEW${k}`, edits: append(edits, { op: 'add_component', key: `NEW${k}`, name: inLine(form.name), purpose: inLine(form.purpose), kind: form.kind }) };
}

export function setComponent(base: ModelRecords, edits: readonly DraftEdit[], id: string, { name, purpose }: ComponentForm): DraftEdit[] {
  const own = ownEdit(edits, id);
  if (own) return edits.map((e) => (e === own ? { n: e.n, edit: { ...(e.edit as Added), name: inLine(name), purpose: inLine(purpose) } as ReviewerEdit } : e));
  const was = base.components.find((c) => c.id === id)!;
  const edit = { op: 'edit_component' as const, componentId: id, name: otherText(was.name, name), purpose: otherText(was.purpose, purpose) };
  return say(edits, (e) => e.op === 'edit_component' && e.componentId === id, edit.name === null && edit.purpose === null ? null : edit);
}

const addedResponsibility = (form: ResponsibilityForm): ReviewerEdit =>
  ({ op: 'add_responsibility', componentId: form.componentId, text: inLine(form.text), sourceRequirementIds: form.sourceRequirementIds, basis: addedBasis(form) });
export const addResponsibility = (edits: readonly DraftEdit[], form: ResponsibilityForm): DraftEdit[] => append(edits, addedResponsibility(form));

export function setResponsibility(base: ModelRecords, edits: readonly DraftEdit[], id: string, form: ResponsibilityForm): DraftEdit[] {
  const own = ownEdit(edits, id);
  const owner = (list: readonly DraftEdit[]) => replay(base, list).model.components.find((c) => c.responsibilities.some((r) => r.id === id))?.id;
  if (own?.edit.op === 'add_responsibility') {
    // In its place it goes where it was added, and with that component if it was merged since. Moved, it is added last: the other component may be newer than it.
    const said = { n: own.n, edit: addedResponsibility({ ...form, componentId: own.edit.componentId }) };
    return owner(edits) === form.componentId ? edits.map((e) => (e === own ? said : e)) : [...edits.filter((e) => e !== own), { n: own.n, edit: addedResponsibility(form) }];
  }
  const was = base.components.flatMap((c) => c.responsibilities).find((r) => r.id === id)!;
  const edit = {
    op: 'edit_responsibility' as const, responsibilityId: id, text: otherText(was.text, form.text),
    sourceRequirementIds: otherList(was.sourceRequirementIds, form.sourceRequirementIds), basis: other(was.basis, settledBasis(form.basis, form.sourceRequirementIds)),
  };
  const nothing = edit.text === null && edit.sourceRequirementIds === null && edit.basis === null;
  const said = say(edits, (e) => e.op === 'edit_responsibility' && e.responsibilityId === id, nothing ? null : edit);
  return owner(said) === form.componentId ? said : put(base, said, { op: 'move_responsibility', responsibilityId: id, to: form.componentId });
}

const addedDependency = (form: DependencyForm): ReviewerEdit => ({ op: 'add_relationship', ...form, capability: inLine(form.capability), basis: addedBasis(form) });
export const addDependency = (edits: readonly DraftEdit[], form: DependencyForm): DraftEdit[] => append(edits, addedDependency(form));

/** Everything but the two components: a dependency between others is another dependency. */
export function setDependency(base: ModelRecords, edits: readonly DraftEdit[], id: string, form: DependencyForm): DraftEdit[] {
  const own = ownEdit(edits, id);
  if (own?.edit.op === 'add_relationship') {
    const { from, to } = own.edit;
    return edits.map((e) => (e === own ? { n: e.n, edit: addedDependency({ ...form, from, to }) } : e));
  }
  const was = base.relationships.find((r) => r.id === id)!;
  const edit = {
    op: 'edit_relationship' as const, relationshipId: id, capability: otherText(was.capability, form.capability), mode: other(was.mode ?? 'unknown', form.mode),
    sourceRequirementIds: otherList(was.sourceRequirementIds, form.sourceRequirementIds), basis: other(was.basis, settledBasis(form.basis, form.sourceRequirementIds)),
  };
  const nothing = edit.capability === null && edit.mode === null && edit.sourceRequirementIds === null && edit.basis === null;
  return say(edits, (e) => e.op === 'edit_relationship' && e.relationshipId === id, nothing ? null : edit);
}
