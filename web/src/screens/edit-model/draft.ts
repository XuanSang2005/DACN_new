import type { EditsBody, ModelRecords, ReviewerEdit } from '../../api/types';
import { applyEdit, operationsOf } from './apply';

// The draft of the model editor: a list of changes on one revision. The model on screen is always the revision with the list
// applied to it (replay), so what is shown is what is sent. Every function here gives back a list whose changes all fit.

/** `n` names a change for as long as the draft lives: its line in the list, the record it added (addedId), what the server says about it. */
export interface DraftEdit { n: number; edit: ReviewerEdit }

/** What is kept in the browser until it is sent. */
export interface ModelDraft {
  base: number;
  edits: DraftEdit[];
  note: string;
  /** What was typed into forms and is neither added nor cancelled yet, by the name of the form (useOpenForm.ts). */
  typed?: Record<string, object>;
  /** The component and the form that were on screen: whoever comes back finds the editor as it was left. */
  picked?: string | null;
  open?: string | null;
}

/** A change with the model before and after it. */
export interface Step extends DraftEdit { subjectIds: string[]; before: ModelRecords; after: ModelRecords }

/** The id in the preview of a responsibility or a dependency that a change adds. A new component goes by its `key`. */
export const addedId = (n: number) => `new-${n}`;

/** The most changes the server takes at once. */
export const MAX_EDITS = 200;

export function replay(base: ModelRecords, edits: readonly DraftEdit[]): { model: ModelRecords; steps: Step[]; dropped: DraftEdit[] } {
  let model = base;
  const steps: Step[] = [];
  const dropped: DraftEdit[] = [];
  for (const { n, edit } of edits) {
    const applied = applyEdit(model, edit, addedId(n));
    if (applied === null) {
      dropped.push({ n, edit });
      continue;
    }
    steps.push({ n, edit, subjectIds: applied.subjectIds, before: model, after: applied.model });
    model = applied.model;
  }
  return { model, steps, dropped };
}

const plain = (steps: Step[]): DraftEdit[] => steps.map(({ n, edit }) => ({ n, edit }));

/** Takes a change back. Later ones that stood on it no longer fit and go with it: `also`. */
export function undo(base: ModelRecords, edits: readonly DraftEdit[], n: number): { edits: DraftEdit[]; also: DraftEdit[] } {
  const { steps, dropped } = replay(base, edits.filter((e) => e.n !== n));
  return { edits: plain(steps), also: dropped };
}

export const nextN = (edits: readonly DraftEdit[]) => Math.max(0, ...edits.map((e) => e.n)) + 1;

/** The record of the revision an edit changes; null for one that adds a record. */
function recordOf(edit: ReviewerEdit): string | null {
  if ('operationId' in edit) return edit.operationId;
  if ('responsibilityId' in edit) return edit.responsibilityId;
  if ('relationshipId' in edit) return edit.relationshipId;
  return edit.op === 'edit_component' || edit.op === 'merge_component' || edit.op === 'remove_component' ? edit.componentId : null;
}
const TAKES_OUT: ReviewerEdit['op'][] = ['merge_component', 'remove_component', 'remove_responsibility', 'drop_relationship'];
/** The later change says anew what the earlier one said, or takes the record out. */
const overrides = (later: ReviewerEdit, earlier: ReviewerEdit) =>
  recordOf(later) !== null && recordOf(later) === recordOf(earlier) && (later.op === earlier.op || TAKES_OUT.includes(later.op));

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
/** A model as text, whatever the order of its records. */
const print = ({ components, relationships }: ModelRecords) => JSON.stringify([
  [...components].sort(byId).map((c) => ({ ...c, operationIds: [...operationsOf(c)].sort(), responsibilities: [...c.responsibilities].sort(byId) })),
  [...relationships].sort(byId),
]);

/**
 * Adds a change that moves a record or takes it out. What it overrides goes, so that a record moved twice is one line and one
 * moved back is none, but only when the model comes out the same: a change in between may stand on the earlier one.
 */
export function put(base: ModelRecords, edits: readonly DraftEdit[], edit: ReviewerEdit): DraftEdit[] {
  const last = { n: nextN(edits), edit };
  const all = [...edits, last];
  const first = edits.findIndex((e) => overrides(edit, e.edit));
  if (first === -1) return all;
  const rest = edits.filter((e) => !overrides(edit, e.edit));
  const wanted = print(replay(base, all).model);
  const inPlace = [...rest.slice(0, first), { n: edits[first]!.n, edit }, ...rest.slice(first)];
  const gives = (list: DraftEdit[]) => {
    const { model, dropped } = replay(base, list);
    return dropped.length === 0 && print(model) === wanted;
  };
  return [rest, inPlace, [...rest, last]].find(gives) ?? all;
}

export const toRequest = ({ base, edits, note }: ModelDraft): EditsBody => ({ base, note: note.trim(), edits: edits.map((e) => e.edit) });
