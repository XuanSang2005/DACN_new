import type { Answer, Issue } from '../../api/types';
import type { CarriedAnswer } from '../../run/context';

// Which answer a question has: what the user just picked or typed, else what was sent (or came from a file), else the
// answer the earlier run gave to the same question (a run started from another one, run/start-again.ts).

export interface AnswerSources {
  /** False once the run takes no more answers: then only what was sent counts. */
  editable: boolean;
  /** Unsent answers by issue id; '' is an answer the user took back. */
  drafts: Record<string, string>;
  /** Sent answers; older ones carry no issue id and are matched by the question's text. */
  sent: Pick<Answer, 'question' | 'answer' | 'issueId'>[];
  carried: CarriedAnswer[];
}

/** The same question up to case and spacing, as the pipeline matches answers (src/pipeline/answers.ts `questionKey`). */
export const sameQuestion = (a: string, b: string | null) => b !== null && key(a) === key(b);
const key = (question: string) => question.trim().toLowerCase().replace(/\s+/g, ' ');

export function answerOf(issue: Pick<Issue, 'id' | 'question'>, { editable, drafts, sent, carried }: AnswerSources): string {
  const given = sent.find((a) => a.issueId === issue.id) ?? sent.find((a) => !a.issueId && sameQuestion(a.question, issue.question));
  if (!editable) return given?.answer ?? '';
  return drafts[issue.id] ?? given?.answer ?? carried.find((a) => sameQuestion(a.question, issue.question))?.answer ?? '';
}
