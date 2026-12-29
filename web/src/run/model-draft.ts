import { savedDraft } from './saved-draft';

// Where the draft of the model editor is kept (screens/edit-model/draft.ts has its shape), for the editor and for the screens
// that lead to it.

export const modelDraftOf = (caseName: string, run: string) => `${caseName}/${run}/model-edits`;
export const MODEL_DRAFT_VERSION = '1';

/** How many changes wait in the draft of a run. */
export const waitingChanges = (caseName: string, run: string): number =>
  savedDraft<{ edits?: unknown[] }>(modelDraftOf(caseName, run), MODEL_DRAFT_VERSION)?.edits?.length ?? 0;
