import type { CharacteristicRecord } from '../contracts/characteristics.js';
import type { AnsweredClarification, ClarificationRecord, OpenQuestion } from '../contracts/clarification.js';
import type { ComponentModel } from '../contracts/model.js';
import type { BaQuestion } from '../contracts/restructure.js';
import { possiblyAnswered, questionKey } from './answers.js';

/** A question of step 6 or 7: nothing is assumed for it, and it says itself which components it is about. */
type LaterQuestion = Pick<OpenQuestion, 'id' | 'question' | 'requirementIds' | 'componentIds'> & { raisedBy: string };

/** The same question in the shape step 1 gives its own, so that one rule (answers.ts) says which answers may settle it. */
const asClarification = ({ id, question, requirementIds, raisedBy }: LaterQuestion): ClarificationRecord => ({
  id, kind: 'business_gap', requirementIds, summary: question, affects: question, question, options: [], recommended: null, neededBy: 'unknown', raisedBy, status: 'open', answer: null,
});

/**
 * What the Solution Architect has not answered when the model is drawn: the step 1 questions
 * without a Solution Architect answer of the same text (what the UI writes), then the questions
 * step 7 raised (RQ1, ...: Q1, ... name the quanta of the later stages), then those of the
 * characteristics step 6 left on the final revision, with the characteristic's id. Step 6 was told
 * what is asked already (answers.ts `unanswered`), so one of its questions is left out only when it
 * has the text of an earlier one; sharing a requirement does not make it the same question. A step 1 question the
 * pipeline went on with by assuming its recommended option (`assumed`, from answers.ts) is still
 * open: it carries that assumption. A step 1 question also names the records resting on one of
 * its requirements, unless it is only needed later; the others name the components they are about,
 * as far as the model still has them. Their `basis` is not touched: it still says where the record
 * comes from. An answer worded differently from every question does not close one; it is listed under
 * `possiblyAnswered` of the open questions sharing a requirement with it.
 */
export function openQuestions(
  issues: readonly ClarificationRecord[],
  fromBa: readonly AnsweredClarification[],
  model: ComponentModel,
  raised: readonly BaQuestion[],
  assumed: ReadonlyMap<string, string> = new Map(),
  characteristics: readonly CharacteristicRecord[] = [],
): OpenQuestion[] {
  const done = new Set(fromBa.map((a) => questionKey(a.question)));
  const isOpen = (question: string) => !done.has(questionKey(question));
  const asked = new Set([...issues.flatMap((i) => i.question ?? []), ...raised.map((q) => q.question)].map(questionKey));
  const later: LaterQuestion[] = [
    ...raised.map((q, i) => ({ id: `RQ${i + 1}`, question: q.question, requirementIds: q.requirementIds ?? [], componentIds: q.componentIds ?? [], raisedBy: '7-restructure' })),
    ...characteristics.flatMap((c) => {
      if (c.question === null || asked.has(questionKey(c.question))) return [];
      asked.add(questionKey(c.question));
      return [{ id: c.id, question: c.question, requirementIds: c.sourceRequirementIds, componentIds: c.componentIds, raisedBy: '6-characteristics' }];
    }),
  ];
  const maybe = possiblyAnswered([...issues, ...later.map(asClarification)], fromBa);

  const fromStep1 = issues.flatMap((issue): OpenQuestion[] => {
    if (issue.question === null || !isOpen(issue.question)) return [];
    const wanted = new Set(issue.neededBy === 'later' ? [] : issue.requirementIds);
    const rests = (record: { sourceRequirementIds: string[] }) => record.sourceRequirementIds.some((id) => wanted.has(id));
    return [{
      id: issue.id,
      requirementIds: issue.requirementIds,
      question: issue.question,
      assumedAnswer: assumed.get(issue.id) ?? null,
      possiblyAnswered: maybe.get(issue.id) ?? [],
      neededBy: issue.neededBy,
      componentIds: model.components.filter((c) => c.responsibilities.some(rests)).map((c) => c.id),
      responsibilityIds: model.components.flatMap((c) => c.responsibilities.filter(rests).map((r) => r.id)),
      relationshipIds: model.relationships.filter(rests).map((r) => r.id),
    }];
  });
  const present = new Set(model.components.map((c) => c.id));
  const fromSteps6And7 = later.filter((q) => isOpen(q.question)).map((q): OpenQuestion => ({
    id: q.id,
    requirementIds: q.requirementIds,
    question: q.question,
    assumedAnswer: null,
    possiblyAnswered: maybe.get(q.id) ?? [],
    neededBy: 'unknown',
    componentIds: q.componentIds.filter((id) => present.has(id)),
    responsibilityIds: [],
    relationshipIds: [],
  }));
  return [...fromStep1, ...fromSteps6And7];
}
