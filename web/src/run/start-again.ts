import { api } from '../api/client';
import type { RunDetail } from '../api/types';
import { DRAFTS_VERSION, draftsOf, type Drafts } from './context';
import { saveDraft } from './saved-draft';

// The other way on from a run that has a model, for when an answer was wrong rather than the model (which the reviewer
// changes in the run itself): a model is built once, from the requirements and the answers to step 1, and both are fixed for a
// run, so other answers take a new run. That run opens with the answers of this one filled in (matched by question,
// screens/1-clarify/answer-of.ts), and says why it was started: what the reviewer said must change, or that the run before
// it stopped on an error.

type From = Pick<RunDetail, 'run' | 'state' | 'answers' | 'package' | 'reviews'>;

export function carriedDrafts(from: From): Drafts {
  const decision = from.reviews.filter((r) => r.revision === from.package?.revision).at(-1);
  const rejected = decision?.decision === 'reject';
  return {
    answers: {}, comment: '',
    carried: {
      run: from.run,
      after: rejected ? 'rejected' : from.state === 'done' ? 'done' : 'failed',
      change: rejected ? decision.comment ?? '' : '',
      answers: (from.answers ?? []).map(({ question, answer }) => ({ question, answer })),
    },
  };
}

/** Starts the new run and returns its id. Saved LLM replies are reused, so step 1 asks the same questions. */
export async function startAgain(caseName: string, from: From): Promise<string> {
  const { run } = await api.startRun(caseName, true);
  saveDraft(draftsOf(caseName, run), DRAFTS_VERSION, carriedDrafts(from));
  return run;
}
