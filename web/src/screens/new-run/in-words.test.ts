import { describe, expect, it } from 'vitest';
import { validateInput } from '../../../../src/steps/0-input/step';
import { inWords } from './in-words';

const base = () => ({
  title: 'Library', context: 'A library lends books.', actors: ['Member'],
  functional_requirements: [{ id: 'FR-001', title: null, text: 'A member borrows a book copy.', priority: 'must', acceptance_criteria: ['One copy, one loan.'], details: { trigger: 'At the desk' } }],
  non_functional_requirements: [], constraints: [{ id: 'CON-001', text: 'Data stays in the library.', priority: 'must', acceptance_criteria: [] }],
  design_preferences: { metric_priorities: ['response_time_p95', 'sustainable_throughput', 'cpu_utilisation', 'scaling_gain'] },
  operating_conditions: { critical_scenarios: null, expected_load: null, peak_load: null, data_volume: null, growth: null, resource_budget: null },
}) as any;
/** What the screen says about an input spoiled in one place. */
const said = (spoil: (raw: any) => unknown): string[] => {
  const raw = base();
  spoil(raw);
  return validateInput(raw).findings.map((f) => inWords(f, raw));
};

describe('a finding in the words of the user', () => {
  it('says where a field is left out and what to write', () => {
    expect(said((r) => delete r.title)).toEqual(['Title: left out. Give the system a name.']);
    expect(said((r) => delete r.functional_requirements[0].text)).toEqual(['Text of FR-001: left out. Say what the system must do.']);
    expect(said((r) => delete r.functional_requirements[0].priority)).toEqual(['Priority of FR-001: left out. Write "must", "should" or "could", or null when none is given.']);
    expect(said((r) => delete r.functional_requirements[0].acceptance_criteria)).toEqual(['Acceptance criteria of FR-001: left out. Write them as a list of texts, or [] when none are given.']);
    expect(said((r) => delete r.functional_requirements[0].id)).toEqual(['Id of functional requirement 1: left out. Give it one that no other record has, for example "FR-001".']);
    expect(said((r) => delete r.non_functional_requirements)).toEqual(['Non-functional requirements: left out. Write them as a list, or [] when none are given.']);
    expect(said((r) => delete r.operating_conditions)).toEqual(['Operating conditions: left out. Write all six fields, each with null when it is not known.']);
    expect(said((r) => delete r.operating_conditions.peak_load)).toEqual(['Peak load: left out. Describe it as a text, or write null when it is not known.']);
    expect(said((r) => delete r.design_preferences)).toEqual(['Order of the metrics: left out. List response_time_p95, sustainable_throughput, cpu_utilisation and scaling_gain under design_preferences.metric_priorities, the most important first.']);
  });

  it('says what stands there when it cannot stay', () => {
    expect(said((r) => { r.functional_requirements[0].priority = 'high'; })).toEqual(['Priority of FR-001: “high” cannot be used. Write "must", "should" or "could", or null when none is given.']);
    expect(said((r) => { r.operating_conditions.expected_load = 500; })).toEqual(['Expected load: 500 cannot be used. Describe it as a text, or write null when it is not known.']);
    expect(said((r) => { r.context = '  '; })).toEqual(['Context: empty. Say what the system is for and what is in scope.']);
    expect(said((r) => { r.actors = []; })).toEqual(['Actors: empty. List at least one person, role or system that uses it.']);
    expect(said((r) => { r.actors.push(''); })).toEqual(['Actor 2: empty. Write a name, or take the entry out.']);
    expect(said((r) => { r.functional_requirements[0].id = ' FR-001'; })).toEqual(['Id of functional requirement 1: “ FR-001” starts or ends with a space. Take the space out.']);
    expect(said((r) => { r.functional_requirements[0].acceptance_criteria = 'One copy.'; })).toEqual(['Acceptance criteria of FR-001: “One copy.” cannot be used. Write them as a list of texts, or [] when none are given.']);
    expect(said((r) => { r.functional_requirements[0].details.data = 3; })).toEqual(['Data of FR-001: 3 cannot be used. Write it as a text, or null when there is none.']);
    expect(said((r) => { r.constraints[0].priority = 'should'; })).toEqual(['Priority of CON-001: “should” cannot be used. A constraint is always "must"; a wish belongs to the requirements.']);
    expect(said((r) => { r.design_preferences.metric_priorities[1] = 'latency'; })).toEqual(['Order of the metrics: “latency” is not one of the four. Use response_time_p95, sustainable_throughput, cpu_utilisation and scaling_gain, each once.']);
  });

  it('names both records of a duplicate, and what is missing from the order of the metrics', () => {
    expect(said((r) => { r.constraints[0].id = 'FR-001'; })).toEqual(['FR-001: the id of functional requirement 1 and of constraint 1. Give each record an id of its own.']);
    expect(said((r) => r.actors.push('Member'))).toEqual(['Actors: “Member” is listed more than once. Keep one.']);
    expect(said((r) => { r.design_preferences.metric_priorities = ['scaling_gain', 'scaling_gain', 'cpu_utilisation']; }))
      .toEqual(['Order of the metrics: response_time_p95 and sustainable_throughput are left out. List each of the four once, the most important first.']);
    expect(said((r) => r.design_preferences.metric_priorities.push('scaling_gain'))).toEqual(['Order of the metrics: scaling_gain is listed more than once. List each of the four once, the most important first.']);
  });

  it('says which field a name most likely means', () => {
    expect(said((r) => { r.functional_requirements[0].acceptanceCriteria = ['x']; delete r.functional_requirements[0].acceptance_criteria; }))
      .toContain('acceptanceCriteria of FR-001: not a field of the input. Write acceptance_criteria instead.');
    // The right one is there too: the other cannot take its name.
    expect(said((r) => { r.functional_requirements[0].acceptanceCriteria = ['x']; })).toEqual(['acceptanceCriteria of FR-001: not a field of the input. Put what it says into a field of the template, or take it out.']);
    expect(said((r) => { r.owner = 'Jane'; })).toEqual(['owner: not a field of the input. Put what it says into a field of the template, or take it out.']);
    expect(said((r) => { r.functional_requirements[0].details.note = 'x'; })).toEqual(['details.note of FR-001: not a field of the input. Put what it says into a field of the template, or take it out.']);
  });

  it('has words for whatever is wrong with an input, wherever it is', () => {
    expect(validateInput([]).findings.map((f) => inWords(f, []))).toEqual(['The JSON: [] cannot be used. Write one object with the fields of the template.']);
    const seen: string[] = [];
    // Every value of the input in turn replaced by one that does not fit, or taken out.
    const spoil = (node: any, root: any) => {
      for (const key of Object.keys(node)) {
        const kept = node[key];
        for (const bad of [undefined, '', 7, [7], { x: 1 }]) {
          if (bad === undefined && !Array.isArray(node)) delete node[key];
          else node[key] = bad;
          seen.push(...validateInput(root).findings.map((f) => inWords(f, root)));
          node[key] = kept;
        }
        if (kept && typeof kept === 'object') spoil(kept, root);
      }
    };
    const raw = base();
    spoil(raw, raw);
    expect(seen.length).toBeGreaterThan(100);
    for (const text of seen) expect(text).toMatch(/^[^/]+: [^/]+\. [A-Z][^/]+\.$/);
  });
});
