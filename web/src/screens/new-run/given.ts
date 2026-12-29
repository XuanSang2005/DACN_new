import { asInput } from '../../records/input';
import { slug } from './case-name';
import type { Invalid } from './useCandidate';

// An input the user gave as text: a dropped file, the paste box, what the form made. Text that does not parse is kept as an
// Invalid with its origin, so the label and the error on screen always name the same input.

export type Given = { ok: true; value: unknown } | { ok: false; invalid: Invalid };

export function readGiven(text: string, origin: string): Given {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (e) {
    return { ok: false, invalid: { origin, message: (e as Error).message } };
  }
}

/** The line that says why the input cannot be used. */
export const invalidText = (invalid: Invalid) => `${invalid.origin}: not valid JSON (${invalid.message}).`;

/** What the new-run screen keeps over a reload (run/saved-draft.ts). */
export interface GivenDraft {
  given: { text: string; origin: string } | null;
  /** The text in the paste box; null while it is closed. */
  paste: string | null;
  /** The name the given input will be saved under. */
  name: string;
  /** What was written into it as not given, at the user's request (left-out.ts gapNames). */
  recorded?: string[];
}
export const NOTHING: GivenDraft = { given: null, paste: null, name: '', recorded: [] };

/** The name an input is saved under unless the user types another; null for a text that is not JSON. */
function suggestedName(text: string): string | null {
  const read = readGiven(text, '');
  return read.ok ? slug(asInput(read.value)?.title ?? '') || 'new-case' : null;
}

/** Closes the paste box when it holds `text`; what was typed into it since stays. */
export const closeBox = (draft: GivenDraft, text: string): GivenDraft => (draft.paste === text ? { ...draft, paste: null } : draft);

/** Another text is the input now. Its name follows the title, unless the user typed one for the input it corrects. */
export function take(draft: GivenDraft, text: string, origin: string): GivenDraft {
  const before = draft.given?.text;
  const typed = before !== undefined && draft.name !== '' && draft.name !== suggestedName(before);
  const next = { ...draft, given: { text, origin }, name: typed ? draft.name : suggestedName(text) ?? draft.name, recorded: [] };
  return before === undefined || before === text ? next : closeBox(next, before);
}

/** The given input with what it left out written as not given; `names` says what that was. */
export function recordIn(draft: GivenDraft, input: unknown, names: string[]): GivenDraft {
  if (!draft.given) return draft;
  const text = JSON.stringify(input, null, 2);
  return { ...draft, given: { ...draft.given, text }, paste: draft.paste === draft.given.text ? text : draft.paste, recorded: names };
}
