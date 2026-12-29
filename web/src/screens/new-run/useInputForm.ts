import { useSavedDraft } from '../../run/saved-draft';
import type { InputForm } from './form';
import { blankDraft, draftOf, type FormDraft, holds, madeInto } from './form-draft';
import type { Source } from './useCandidate';

// The form's draft (form-draft.ts), saved in the browser tab (run/saved-draft.ts): neither a reload nor a look at another input
// loses what was typed. It is dropped when the user discards it, or once its input was saved as a case.

export interface InputFormState {
  draft: FormDraft | null;
  /** Opens the form as it was left, or an empty one. */
  open: () => void;
  /** Opens a given input: as it was left when the form holds it already, else in place of what is there. */
  openGiven: (source: Extract<Source, { kind: 'given' }>) => void;
  change: (change: (form: InputForm) => InputForm) => void;
  /** Marks what is still blank, too. */
  mark: () => void;
  /** Leaves the form for the check of the input it made. */
  made: (text: string) => void;
  /** Leaves the form; what was typed stays. */
  close: () => void;
  discard: () => void;
}

export function useInputForm(): InputFormState {
  const [draft, setDraft] = useSavedDraft<FormDraft | null>('new-run-form', '1', () => null);
  const update = (change: (draft: FormDraft) => FormDraft) => setDraft((d) => (d ? change(d) : d));
  return {
    draft,
    open: () => setDraft((d) => (d ? { ...d, open: true } : blankDraft())),
    openGiven: (source) => setDraft((d) => (d && holds(d, source) ? { ...d, open: true } : draftOf(source) ?? d)),
    change: (change) => update((d) => ({ ...d, form: change(d.form), changed: true })),
    mark: () => update((d) => ({ ...d, marked: true })),
    made: (text) => update((d) => madeInto(d, text)),
    close: () => update((d) => ({ ...d, open: false })),
    discard: () => setDraft(null),
  };
}
