import { api } from '../api/client';
import type { RunDetail } from '../api/types';
import { DRAFTS_VERSION, draftsOf, type Drafts } from './context';
import { saveDraft } from './saved-draft';

// The way on after a rejected model: a model is built from the requirements and the answers to step 1, and both are
// fixed for a run, so changing it takes a new run. That run opens with the answers of the rejected one filled in
// (matched by question, screens/1-clarify/answer-of.ts) and shows what the reviewer said must change.

export const carriedDrafts = (from: Pick<RunDetail, 'run' | 'answers'>, change: string): Drafts => ({
  answers: {}, comment: '',
  carried: { run: from.run, change, answers: (from.answers ?? []).map(({ question, answer }) => ({ question, answer })) },
});

/** Starts the new run and returns its id. Saved LLM replies are reused, so step 1 asks the same questions. */
export async function startAgain(caseName: string, from: Pick<RunDetail, 'run' | 'answers'>, change: string): Promise<string> {
  const { run } = await api.startRun(caseName, true);
  saveDraft(draftsOf(caseName, run), DRAFTS_VERSION, carriedDrafts(from, change));
  return run;
}
