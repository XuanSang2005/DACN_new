import { useSavedDraft, type SavedDraft } from '../../run/saved-draft';
import type { ReviewDraft } from './review-form';
import type { SelectionDraft } from './selection-draft';

// Unsaved work of a 4.5 round, kept while its form is not on screen and over a reload (run/saved-draft.ts): the
// review of the round (steps 1–5) until it is recorded, the selection (step 9) until it is confirmed, and the
// feedback for the next round until that round starts. One draft of each kind per run (case/run), under a key
// that names what it was made for: the revision and round; for the selection also its options (selection-draft.ts).

/** The review draft of `round` (revision/round) in `run`; `forget` once the round is recorded. */
export const useReviewDraft = (run: string, round: string, start: () => ReviewDraft): SavedDraft<ReviewDraft> => useSavedDraft(`${run}/quantum-review`, round, start);

/** The selection draft under `key` (selectionDraftKey) in `run`; `forget` once the selection is confirmed. */
export const useSelectionDraft = (run: string, key: string, start: () => SelectionDraft): SavedDraft<SelectionDraft> => useSavedDraft(`${run}/quantum-selection`, key, start);

/** What the next round should change, typed on `round`; `forget` once that round has started. */
export const useFeedbackDraft = (run: string, round: string): SavedDraft<string> => useSavedDraft(`${run}/quantum-feedback`, round, () => '');
