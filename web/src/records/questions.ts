import type { OpenQuestion } from '../api/types';
import { plural } from '../pipeline/format';

// What is still open on the drawn revision, counted for the diagram's badges and the review decision.

/** Open questions per component id. */
export function questionCounts(questions: OpenQuestion[] | undefined): Map<string, number> {
  const counts = new Map<string, number>();
  for (const q of questions ?? []) for (const id of q.componentIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  return counts;
}

/** `5 issues and 9 questions are still open`; null when nothing is. */
export function stillOpen(issues: number, questions: number): string | null {
  const parts = [...(issues ? [plural(issues, 'issue')] : []), ...(questions ? [plural(questions, 'question')] : [])];
  return parts.length ? `${parts.join(' and ')} ${issues + questions === 1 ? 'is' : 'are'} still open` : null;
}
