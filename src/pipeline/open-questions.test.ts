import { describe, expect, it } from 'vitest';
import type { CharacteristicRecord } from '../contracts/characteristics.js';
import { type ClarificationRecord, OpenQuestion } from '../contracts/clarification.js';
import type { ComponentModel } from '../contracts/model.js';
import { openQuestions } from './open-questions.js';

const issue = (id: string, o: Partial<ClarificationRecord> = {}): ClarificationRecord => ({
  id, kind: 'business_gap', requirementIds: ['R1'], summary: 's', affects: 'a', question: `Question ${id}?`,
  options: ['first', 'second', 'third'], recommended: 0,
  neededBy: 'component_modelling', raisedBy: '1-clarify', status: 'open', answer: null, ...o,
});
const resp = (id: string, sourceRequirementIds: string[]) => ({ id, text: 't', sourceRequirementIds, basis: 'explicit' as const });
const comp = (id: string, ...responsibilities: ReturnType<typeof resp>[]) => ({ id, name: id, kind: 'component' as const, purpose: 'p', responsibilities, boundaryRationale: null });
const model: ComponentModel = {
  components: [comp('C1', resp('C1.R1', ['R1']), resp('C1.R2', ['R2'])), comp('C2', resp('C2.R1', ['R2']))],
  relationships: [{ id: 'REL1', from: 'C2', to: 'C1', capability: 'c', sourceRequirementIds: ['R1'], basis: 'inferred', mode: 'unknown', rationale: null }],
};

describe('openQuestions', () => {
  it('lists an unanswered question with the records resting on its requirements', () => {
    expect(openQuestions([issue('I1')], [], model, [])).toEqual([
      { id: 'I1', requirementIds: ['R1'], question: 'Question I1?', assumedAnswer: null, possiblyAnswered: [], neededBy: 'component_modelling', componentIds: ['C1'], responsibilityIds: ['C1.R1'], relationshipIds: ['REL1'] },
    ]);
  });

  it('keeps a question open when its answer was only assumed, and carries the assumption', () => {
    const [q, other] = openQuestions([issue('I1'), issue('I2')], [], model, [], new Map([['I1', 'first']]));
    expect(q).toMatchObject({ id: 'I1', assumedAnswer: 'first', componentIds: ['C1'] });
    expect(other).toMatchObject({ id: 'I2', assumedAnswer: null });
  });

  it('leaves out answered questions (same text up to case and spacing) and issues that ask nothing', () => {
    const answered = [{ question: '  question   i1? ', requirementIds: ['R1'], answer: 'yes' }];
    expect(openQuestions([issue('I1'), issue('I2', { question: null, kind: 'design_alternative' })], answered, model, [])).toEqual([]);
  });

  it('keeps a question open beside an answer worded differently on its requirements, naming that answer', () => {
    const answered = [{ question: 'Who may cancel?', requirementIds: ['R2'], answer: 'Only the patient.' }];
    const [q, other] = openQuestions([issue('I1', { requirementIds: ['R2'] }), issue('I2')], answered, model, []);
    expect(q).toMatchObject({ id: 'I1', possiblyAnswered: ['Only the patient.'], componentIds: ['C1', 'C2'] });
    expect(other).toMatchObject({ id: 'I2', possiblyAnswered: [] });
  });

  it('keeps a question needed later, without affected records', () => {
    const [q] = openQuestions([issue('I1', { neededBy: 'later' })], [], model, []);
    expect(q).toMatchObject({ id: 'I1', componentIds: [], responsibilityIds: [], relationshipIds: [] });
  });

  describe('questions of step 7', () => {
    const raised = (question: string, o: { componentIds?: string[]; requirementIds?: string[] } = {}) => ({ issueId: 'S3', issueText: 'gap', question, ...o });

    it('are RQ1, RQ2, ... (Q1, Q2, ... are the quanta of stages 4.5 to 4.8), each with what its issue was about', () => {
      const open = openQuestions([], [], model, [raised('What then?', { componentIds: ['C2', 'C1'], requirementIds: ['R2'] }), raised('And then?', { componentIds: ['C1'], requirementIds: [] })]);
      expect(open[0]).toEqual({ id: 'RQ1', requirementIds: ['R2'], question: 'What then?', assumedAnswer: null, possiblyAnswered: [], neededBy: 'unknown', componentIds: ['C2', 'C1'], responsibilityIds: [], relationshipIds: [] });
      expect(open[1]).toMatchObject({ id: 'RQ2', componentIds: ['C1'] });
      for (const q of open) expect(OpenQuestion.safeParse(q).success).toBe(true);
    });

    it('no longer name a component a later pass removed, and name none when they were stored without', () => {
      const [gone, stored] = openQuestions([], [], model, [raised('What then?', { componentIds: ['C7', 'C1'] }), raised('And then?')]);
      expect(gone!.componentIds).toEqual(['C1']);
      expect(stored).toMatchObject({ id: 'RQ2', componentIds: [], requirementIds: [] });
    });
  });

  describe('questions of step 6', () => {
    const need = (id: string, o: Partial<CharacteristicRecord> = {}): CharacteristicRecord => ({
      id, quality: 'performance', name: 'n', sourceRequirementIds: ['R2'], operationIds: ['OP1'], componentIds: ['C2'], priority: null, goal: 'g', conditions: null,
      architectural: true, effect: 'e', verification: null, question: `How fast is ${id}?`, ...o,
    });
    const ids = (needs: CharacteristicRecord[], issues: ClarificationRecord[] = [], answered: Parameters<typeof openQuestions>[1] = []) => openQuestions(issues, answered, model, [], new Map(), needs).map((q) => q.id);

    it('come after the others with the id of the characteristic, its requirements and its components; one that asks nothing is left out', () => {
      const open = openQuestions([issue('I1')], [], model, [{ issueId: 'S3', issueText: 'gap', question: 'What then?' }], new Map(), [need('CH1', { question: null }), need('CH2', { componentIds: ['C2', 'C9'] })]);
      expect(open.map((q) => q.id)).toEqual(['I1', 'RQ1', 'CH2']);
      expect(open[2]).toEqual({ id: 'CH2', requirementIds: ['R2'], question: 'How fast is CH2?', assumedAnswer: null, possiblyAnswered: [], neededBy: 'unknown', componentIds: ['C2'], responsibilityIds: [], relationshipIds: [] });
      expect(OpenQuestion.safeParse(open[2]).success).toBe(true);
    });

    it('stand beside an open question of step 1 on the same requirement: in 30 stored runs most of them asked something else', () => {
      const needs = [need('CH1', { sourceRequirementIds: ['R1', 'R2'] }), need('CH2')];
      expect(ids(needs, [issue('I1')])).toEqual(['I1', 'CH1', 'CH2']);
      expect(ids(needs, [issue('I1', { requirementIds: ['R2'], neededBy: 'later' })])).toEqual(['I1', 'CH1', 'CH2']);
    });

    it('are left out when they repeat the text of a question of step 1, of step 7 or of another characteristic', () => {
      const needs = [need('CH1', { question: ' question  I1? ' }), need('CH2', { question: 'What then?' }), need('CH3', { question: 'How old?' }), need('CH4', { question: 'how old?' })];
      const open = openQuestions([issue('I1')], [], model, [{ issueId: 'S3', issueText: 'gap', question: 'What then?' }], new Map(), needs);
      expect(open.map((q) => q.id)).toEqual(['I1', 'RQ1', 'CH3']);
      // The Solution Architect answered it: step 6 asking it again does not open it.
      expect(ids(needs, [issue('I1')], [{ question: 'Question I1?', requirementIds: ['R1'], answer: 'yes' }])).toEqual(['CH2', 'CH3']);
    });
  });

  it('an answer of the same text closes a question of steps 6 and 7 too; one worded differently stands beside every question on its requirements', () => {
    const raised = ['What then?', 'And then?'].map((question) => ({ issueId: 'S3', issueText: 'gap', question, componentIds: ['C1'], requirementIds: ['R1'] }));
    const needs = [{ id: 'CH1', quality: 'performance' as const, name: 'n', sourceRequirementIds: ['R1'], operationIds: [], componentIds: [], priority: null, goal: 'g', conditions: null, architectural: false, effect: 'e', verification: null, question: 'How fast?' }];
    const answered = [
      { question: ' what  THEN? ', requirementIds: ['R1'], answer: 'It is refused.' },
      { question: 'Who may cancel?', requirementIds: ['R1'], answer: 'Only the patient.' },
      { question: 'Who may read?', requirementIds: ['R9'], answer: 'Everybody.' },
    ];
    const open = openQuestions([issue('I1', { requirementIds: ['R2'] })], answered, model, raised, new Map(), needs);
    // RQ2 keeps its number although RQ1 is answered: the numbers are the places in model.json `questions`.
    expect(open.map((q) => [q.id, q.possiblyAnswered])).toEqual([['I1', []], ['RQ2', ['Only the patient.']], ['CH1', ['Only the patient.']]]);
  });
});
