import { useMemo, useState } from 'react';
import type { Component, ModelRecords } from '../../api/types';
import { useRun } from '../../run/context';
import { MODEL_DRAFT_VERSION, modelDraftOf } from '../../run/model-draft';
import { useSavedDraft } from '../../run/saved-draft';
import { replay, undo, type DraftEdit, type ModelDraft, type Step } from './draft';
import { marks, type Mark } from './marks';
import { ADD, panelsOf, PLACE, useFocusOn, type Typed } from './useOpenForm';

// The state of the model editor: the draft, the model it gives, which component and which form are on screen. All of it is in
// the draft (draft.ts), which the browser keeps until it is saved or thrown away.

export interface ModelEditor extends Typed {
  /** The number of the revision on which the draft is made. */
  revision: number;
  /** That revision as it is, and with the draft applied: what is on screen. */
  base: ModelRecords;
  model: ModelRecords;
  /** The changes that fit the revision: all of them, unless the draft was made on another one. */
  steps: Step[];
  marks: ReadonlyMap<string, Mark>;
  /** Operation names by id. */
  operations: ReadonlyMap<string, string>;
  draft: ModelDraft;
  /** The run has another revision than the one the draft was made on: the user says first what becomes of it. */
  movedOn: boolean;
  setNote: (text: string) => void;
  /** Puts another list of changes in the draft. A form that is open stays, with what was typed in it. `focus`: where to go on. */
  change: (edits: DraftEdit[], focus?: string) => void;
  /** The same from the form that is open, which has done its work and closes; the focus goes back to what opened it, or to `focus`. */
  submit: (edits: DraftEdit[], focus?: string) => void;
  /** Takes a change back. When later ones stand on it, asks first (`asking`), unless `sure`. */
  takeBack: (n: number, sure?: boolean) => void;
  asking: { n: number; also: DraftEdit[] } | null;
  dontTakeBack: () => void;
  /** Empties the draft: it was sent, or is not wanted. */
  forget: () => void;
  /** The component on screen; null when the draft leaves none. */
  current: Component | null;
  /** The form that is open on it, by name (useOpenForm.ts). */
  open: string | null;
  openForm: (name: string) => void;
  /** Closes it without what was typed; the focus goes back to the button that opened it. */
  closeForm: () => void;
  /** A form somewhere else with something typed in it that is not in the draft: its name, and the component it stands on. */
  elsewhere: { name: string; component: Component | null } | null;
  /** Goes to that form. */
  goOn: () => void;
  /** Shows a component; the form that was open there is open again. */
  pick: (id: string) => void;
  focusOn: (name: string) => void;
}

const start = (revision: number): ModelDraft => ({ base: revision, edits: [], note: '' });

export function useModelEditor(base: ModelRecords, revision: number, operations: ReadonlyMap<string, string>): ModelEditor {
  const { caseName, run } = useRun();
  const [saved, setDraft, dropSaved] = useSavedDraft<ModelDraft>(modelDraftOf(caseName, run), MODEL_DRAFT_VERSION, () => start(revision));
  // A draft without changes was made on nothing.
  const draft = saved.edits.length === 0 ? { ...saved, base: revision } : saved;
  const { model, steps } = useMemo(() => replay(base, saved.edits), [base, saved.edits]);
  const marked = useMemo(() => marks(base, model), [base, model]);
  const [asking, setAsking] = useState<ModelEditor['asking']>(null);
  const focusOn = useFocusOn();

  const current = model.components.find((c) => c.id === draft.picked) ?? model.components[0] ?? null;
  const wanted = draft.open ?? null;
  const open = wanted === ADD.component || (wanted !== null && current !== null && panelsOf(model, wanted).includes(current.id)) ? wanted : null;
  const elsewhere = useMemo(() => {
    for (const name of Object.keys(saved.typed ?? {})) {
      if (name === open) continue;
      const component = model.components.find((c) => panelsOf(model, name).includes(c.id)) ?? null;
      // What is about a record that is gone is of no use any more.
      if (component || name === ADD.component) return { name, component };
    }
    return null;
  }, [saved.typed, open, model]);

  const say = (some: Partial<ModelDraft>) => setDraft((d) => ({ ...d, ...some }));
  const type = (name: string, values: object | undefined) => setDraft(({ typed = {}, ...d }) => {
    const { [name]: _, ...rest } = typed;
    return { ...d, typed: values === undefined ? rest : { ...rest, [name]: values } };
  });
  const change = (edits: DraftEdit[], focus?: string) => {
    setAsking(null);
    // Only what fits is ever kept.
    say({ base: revision, edits: replay(base, edits).steps.map(({ n, edit }) => ({ n, edit })) });
    if (focus) focusOn(focus);
  };
  const closeForm = () => {
    if (open === null) return;
    type(open, undefined);
    say({ open: null });
    focusOn(open);
  };
  return {
    revision, base, model, steps, marks: marked, operations, draft, movedOn: draft.base !== revision, change, asking, current, open, closeForm, elsewhere, focusOn,
    typed: (name) => saved.typed?.[name], type,
    setNote: (note) => say({ note }),
    submit: (edits, focus) => {
      closeForm();
      change(edits, focus);
    },
    takeBack: (n, sure = false) => {
      const { edits, also } = undo(base, steps, n);
      if (also.length > 0 && !sure) setAsking({ n, also });
      else change(edits, PLACE.draft);
    },
    dontTakeBack: () => {
      setAsking(null);
      focusOn(PLACE.draft);
    },
    forget: () => {
      setDraft(start(revision));
      dropSaved();
    },
    openForm: (name) => say({ open: name }),
    goOn: () => elsewhere && say({ open: elsewhere.name, ...(elsewhere.component ? { picked: elsewhere.component.id } : {}) }),
    // The form that adds a component stands in the place of the one on screen.
    pick: (id) => say({ picked: id, ...(open === ADD.component ? { open: null } : {}) }),
  };
}
