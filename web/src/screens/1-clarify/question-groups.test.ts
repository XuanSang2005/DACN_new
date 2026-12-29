import { describe, expect, it } from 'vitest';
import { groupQuestions, neededText } from './question-groups';

const q = (id: string, neededBy: string) => ({ id, neededBy });

describe('groupQuestions', () => {
  it('puts what the component model needs before what is needed later, also for a run stored with its ids in another order', () => {
    const stored = [q('I1', 'later'), q('I2', 'component_modelling'), q('I3', 'component_modelling'), q('I4', 'later')];
    expect(groupQuestions(stored).map((g) => [g.title, g.issues.map((i) => i.id)])).toEqual([
      ['Needed for the component model', ['I2', 'I3']],
      ['Needed later', ['I1', 'I4']],
    ]);
  });

  it('leaves out a group without questions', () => {
    expect(groupQuestions([q('I1', 'later')]).map((g) => g.title)).toEqual(['Needed later']);
    expect(groupQuestions([q('I1', 'component_modelling')]).map((g) => g.title)).toEqual(['Needed for the component model']);
    expect(groupQuestions([])).toEqual([]);
  });

  it('takes any need but "later" as needed now, as the pipeline does', () => {
    expect(groupQuestions([q('I1', 'unknown'), q('I2', ''), q('I3', 'component_modelling')])[0]!.issues.map((i) => i.id)).toEqual(['I1', 'I2', 'I3']);
    expect(neededText(q('I1', 'unknown'))).toBe('Needed for the component model');
    expect(neededText(q('I1', 'later'))).toBe('Needed later');
  });
});
