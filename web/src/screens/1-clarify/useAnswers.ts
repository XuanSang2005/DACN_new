import { useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { Issue } from '../../api/types';
import { useRun } from '../../run/context';
import { answerOf } from './answer-of';
import { groupQuestions, type QuestionGroup } from './question-groups';

// The Solution Architect's answers to step 1: what was asked, what has been chosen, typed or already sent, whether
// the run still takes answers, and sending them (which starts steps 2-9). An answer is always
// text: the option the Solution Architect picked, or their own words. A question left unanswered goes on with
// its recommended option as an assumption (src/pipeline/answers.ts).

export interface Answers {
  /** The questions for the Solution Architect under their headings (question-groups.ts). */
  groups: QuestionGroup<Issue>[];
  /** All of them, in the order they are shown. */
  asked: Issue[];
  /** Design alternatives: noted by step 1, never asked. */
  recorded: Issue[];
  /** True while the run takes answers: after step 1, or after a build that ended without a model (a model is never built over). */
  editable: boolean;
  /** The answer of an issue (answer-of.ts); '' when it has none. */
  valueOf: (issue: Issue) => string;
  isAnswered: (issue: Issue) => boolean;
  /**
   * The option assumed for a question without a Solution Architect answer; null when there is none. Before the
   * build it is the recommended option; once the run has a model it is what the pipeline did.
   */
  assumedFor: (issue: Issue) => string | null;
  /**
   * Answers the run was given to a question worded differently from every one of step 1, about a requirement of this question:
   * they may settle it already. The pipeline does not decide that (src/pipeline/answers.ts), so the question stays open.
   */
  maybeFor: (issue: Issue) => string[];
  type: (issue: Issue, text: string) => void;
  submit: () => Promise<void>;
  sending: boolean;
  error: string | null;
}

/** The option step 1 recommended for a question, when it named one of its options. */
export const recommendedOf = (issue: Issue): string | null =>
  issue.recommended === null || issue.recommended === undefined ? null : issue.options?.[issue.recommended] ?? null;

export function useAnswers(): Answers {
  const { detail, caseName, run, reload, go, drafts, setDrafts } = useRun();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const questions = detail.issues.filter((i) => i.question !== null);
  const groups = groupQuestions(questions);
  const asked = groups.flatMap((g) => g.issues);
  const recorded = detail.issues.filter((i) => i.question === null);
  const stoppedInBuild = detail.phase === 'build' && (detail.state === 'failed' || detail.state === 'interrupted');
  const editable = detail.state === 'awaiting_answers' || (stoppedInBuild && detail.model === null);
  const valueOf = (issue: Issue) => answerOf(issue, { editable, drafts: drafts.answers, sent: detail.answers ?? [], carried: drafts.carried?.answers ?? [] });
  /** The open questions of the built model: which unanswered questions went on with an assumption. */
  const decided = detail.model?.openQuestions;

  const submit = async () => {
    setSending(true);
    try {
      // In the order step 1 stored them: the prompts of steps 2-7 list the answers in the order they are sent.
      await api.answer(caseName, run, questions.map((i) => ({ issueId: i.id, answer: valueOf(i) })));
      setError(null);
      await reload();
      setDrafts((d) => ({ answers: {}, comment: d.comment })); // sent: from here on the run's own answers count
      go('overview'); // follow the build phase instead of staying on the questions
    } catch (e) {
      setError((e as Error).message);
      // Refused because the run has moved on, e.g. it was answered in another tab: stay on the questions and show how it stands now.
      if (e instanceof ApiError && e.status === 409) {
        go('1-clarify');
        await reload();
      }
    } finally {
      setSending(false);
    }
  };

  return {
    groups,
    asked,
    recorded,
    editable,
    valueOf,
    isAnswered: (issue) => valueOf(issue).trim() !== '',
    assumedFor: (issue) => {
      if (valueOf(issue).trim() !== '') return null;
      // The pipeline may have assumed nothing for a question that has a recommendation (src/pipeline/answers.ts).
      if (!editable && decided) return decided.find((q) => q.id === issue.id)?.assumedAnswer ?? null;
      return recommendedOf(issue);
    },
    maybeFor: (issue) => (valueOf(issue).trim() !== '' ? [] : decided?.find((q) => q.id === issue.id)?.possiblyAnswered ?? []),
    type: (issue, text) => setDrafts((d) => ({ ...d, answers: { ...d.answers, [issue.id]: text } })),
    submit,
    sending,
    error,
  };
}
