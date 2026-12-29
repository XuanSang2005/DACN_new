import { emptyForm, type InputForm } from './form';
import { openInput } from './open-input';
import type { Source } from './useCandidate';

// The form as the user left it, and which given input it holds: so an input that is opened again goes on where it was left,
// instead of taking what was typed back to the text it came from.

export interface FormDraft {
  form: InputForm;
  /** The form is on the screen, in place of the preview. */
  open: boolean;
  /** What the input it makes is called: "Form", or the input it was opened from. */
  origin: string;
  /** What of that input the form has no place for (open-input.ts). */
  left: string[];
  /** The user asked for the check, or came to fix an input: a blank field is marked too, not only a wrong one. */
  marked: boolean;
  /** The text of the given input it holds: the one it was opened from, then the one it made; null before there is one. */
  holds: string | null;
  /** Something was typed since then, so that input does not have it. */
  changed: boolean;
}

const EDITED = ', edited in the form';
/** What an input is called once it went through the form. */
export const editedName = (origin: string) => (origin === 'Form' || origin.endsWith(EDITED) ? origin : `${origin}${EDITED}`);

export const blankDraft = (): FormDraft => ({ form: emptyForm(), open: true, origin: 'Form', left: [], marked: false, holds: null, changed: false });

/** The draft an input the user gave starts with; null when it is not an object, which no form can hold. */
export function draftOf({ raw, text, origin }: Extract<Source, { kind: 'given' }>): FormDraft | null {
  const opened = openInput(raw);
  return opened && { ...opened, open: true, origin: editedName(origin), marked: true, holds: text, changed: false };
}

/** The draft once its input went on to the check. */
export const madeInto = (draft: FormDraft, text: string): FormDraft => ({ ...draft, open: false, holds: text, changed: false });

/** The form belongs to this input: it was opened from it, or made it. */
export const holds = (draft: FormDraft | null, source: Source | null): draft is FormDraft => draft !== null && source?.kind === 'given' && draft.holds === source.text;
/** It belongs to this input and has more in it: what was typed since is in the form only, until it is checked again. */
export const ahead = (draft: FormDraft | null, source: Source | null): boolean => holds(draft, source) && draft.changed;
