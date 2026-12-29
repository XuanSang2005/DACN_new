import type { AnsweredClarification, ClarificationRecord } from '../contracts/clarification.js';

// Which answers steps 2-7 work with. A question of step 1 the Solution Architect did not answer is not left
// blank: the pipeline goes on with the option step 1 recommended, as an assumption. Steps 2-7
// get the Solution Architect's answers and the assumed ones apart, so a record resting only on an assumption is
// not stated as explicit. An assumption is never recorded as a Solution Architect answer; the question stays
// open on the model with the assumed answer beside it (open-questions.ts, docs/adr/0003).

/** Two questions are the same when they differ only in case and spacing (the UI sends the issue's own text). */
export const questionKey = (question: string) => question.trim().toLowerCase().replace(/\s+/g, ' ');

/** What the Solution Architect has said on a question, all of it in order: an answer, then what a comment on the model says of it. Null: nothing. */
export const answerTo = (question: string, answers: readonly Pick<AnsweredClarification, 'question' | 'answer'>[]): string | null =>
  answers.filter((a) => questionKey(a.question) === questionKey(question)).map((a) => a.answer).join(' ') || null;

export interface ResolvedAnswers {
  /** The Solution Architect's own answers, as they are, then what the comments say. */
  answered: AnsweredClarification[];
  /**
   * The assumed answers steps 2-7 are given, in issue order. Questions needed only `later`
   * (deployment sizing and the like) are left out: their assumed answer is an invented fact
   * with no use in component modelling.
   */
  assumedAnswers: AnsweredClarification[];
  /** Issue id → the recommended option the pipeline assumed for it, for every assumed question (later ones too). */
  assumed: Map<string, string>;
  /**
   * The questions steps 2-7 get no answer to, not even an assumed one: those needed only `later`, and those with nothing to
   * assume. Step 6 asks questions of its own, so it is told about them (without an answer) and does not ask them again.
   */
  unanswered: AskedQuestion[];
}

/** A question put to the Solution Architect, without its answer. */
export type AskedQuestion = Pick<AnsweredClarification, 'question' | 'requirementIds'>;

type AskedIssue = ClarificationRecord & { question: string };

/**
 * The Solution Architect's answers whose question is none of step 1's (a file of answers written
 * against an earlier step 1 whose questions were worded differently), each with the asked step 1
 * questions no answer matches by text that share a requirement with it. Nothing is closed on this:
 * telling whether an answer also answers a question worded differently is a judgement left to people.
 */
function unmatched(issues: readonly ClarificationRecord[], fromBa: readonly AnsweredClarification[]) {
  const asked = issues.filter((i): i is AskedIssue => i.question !== null);
  const askedKeys = new Set(asked.map((i) => questionKey(i.question)));
  const answeredKeys = new Set(fromBa.map((a) => questionKey(a.question)));
  const open = asked.filter((i) => !answeredKeys.has(questionKey(i.question)));
  return fromBa
    .filter((a) => !askedKeys.has(questionKey(a.question)))
    .map((answer) => ({ answer, near: open.filter((i) => i.requirementIds.some((id) => answer.requirementIds.includes(id))) }));
}

/**
 * Issue id → the texts of the Solution Architect's answers that may already answer it: answers that
 * match no step 1 question by text but share a requirement with this open question. The question
 * stays open (OpenQuestion.possiblyAnswered).
 */
export function possiblyAnswered(issues: readonly ClarificationRecord[], fromBa: readonly AnsweredClarification[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const { answer, near } of unmatched(issues, fromBa)) {
    for (const issue of near) out.set(issue.id, [...(out.get(issue.id) ?? []), answer.answer]);
  }
  return out;
}

/**
 * `issues` are step 1's; `fromBa` is what the Solution Architect answered (the UI's answers of the run, or a
 * file of earlier answers). Nothing is assumed for a question
 * - the Solution Architect answered (same text up to case and spacing),
 * - without a recommended option (also an issue stored before ADR 0003, with no `options` at all),
 * - or that an answer worded differently from every question most likely answers: the question's
 *   requirements all lie within that answer's, and it is the only open question on the answer's
 *   requirements. When several open questions share the answer's requirements, which one it answers
 *   is unclear, so each is still assumed (and stays open, marked possibly answered).
 * `said` is what the comments of the reviewer say (ADR 0023): each names the question it answers, so its text alone decides.
 */
export function resolveAnswers(issues: readonly ClarificationRecord[], fromBa: readonly AnsweredClarification[], said: readonly AnsweredClarification[] = []): ResolvedAnswers {
  const asked = issues.filter((i): i is AskedIssue => i.question !== null);
  const answeredKeys = new Set([...fromBa, ...said].map((a) => questionKey(a.question)));
  const covered = new Set(unmatched(issues, fromBa).flatMap(({ answer, near }) => {
    const only = near.length === 1 ? near[0]! : undefined;
    return only && only.requirementIds.every((id) => answer.requirementIds.includes(id)) ? [only.id] : [];
  }));

  const assumed = new Map<string, string>();
  const assumedAnswers: AnsweredClarification[] = [];
  const unanswered: AskedQuestion[] = [];
  for (const issue of asked) {
    if (answeredKeys.has(questionKey(issue.question))) continue;
    const { question, requirementIds } = issue;
    // Issues stored before ADR 0003 have neither `options` nor `recommended`: no recommended option.
    const option = typeof issue.recommended === 'number' ? issue.options?.[issue.recommended] : undefined;
    const holds = option !== undefined && !covered.has(issue.id);
    if (holds) assumed.set(issue.id, option);
    if (holds && issue.neededBy !== 'later') assumedAnswers.push({ question, requirementIds, answer: option });
    else unanswered.push({ question, requirementIds });
  }
  return { answered: [...fromBa, ...said], assumedAnswers, assumed, unanswered };
}
