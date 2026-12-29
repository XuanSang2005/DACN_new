import type { Issue } from '../../api/types';

// The questions of step 1 in the order they are asked: first what the component model needs, then what is needed only
// later. Step 1 numbers its questions in this order (src/steps/1-clarify/step.ts); a run stored before 2026-12-29 has them
// in the order of the LLM's response, so the screen groups them itself and never reads the order from the ids.

type Need = Pick<Issue, 'neededBy'>;

export interface QuestionGroup<T> { title: string; issues: T[] }

const NOW = 'Needed for the component model';
const LATER = 'Needed later';

/** The group of a question. Any need but `later` counts as needed now, as in src/pipeline/answers.ts. */
export const neededText = ({ neededBy }: Need): string => (neededBy === 'later' ? LATER : NOW);

/** The groups that hold a question, each in the order the questions were given in. */
export function groupQuestions<T extends Need>(asked: readonly T[]): QuestionGroup<T>[] {
  return [NOW, LATER]
    .map((title) => ({ title, issues: asked.filter((i) => neededText(i) === title) }))
    .filter((g) => g.issues.length > 0);
}
