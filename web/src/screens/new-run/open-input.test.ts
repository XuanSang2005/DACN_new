import { describe, expect, it } from 'vitest';
import { validateInput } from '../../../../src/steps/0-input/step';
import { addRow } from './form';
import { openInput } from './open-input';
import { writeInput } from './write-input';

const order = ['response_time_p95', 'sustainable_throughput', 'cpu_utilisation', 'scaling_gain'];

describe('openInput', () => {
  it('opens an input that lacks most of its fields: what is missing is blank', () => {
    const { form, left } = openInput({ title: 'Library', context: 'A library lends books.', actors: ['Member', 'Librarian'], functional_requirements: [{ id: 'R1', text: 'A member borrows a book.' }] })!;
    expect(left).toEqual([]);
    expect(form).toMatchObject({ title: 'Library', actors: ['Member', 'Librarian'], non_functional_requirements: [], constraints: [], metrics: ['', '', '', ''], conditions: {} });
    expect(form.functional_requirements).toMatchObject([{ id: 'R1', text: 'A member borrows a book.', priority: '', criteria: [] }]);
    // The form writes every gap out, so only the order of the metrics is still needed.
    expect(validateInput(writeInput(form)).findings.map((f) => f.path)).toEqual(['/design_preferences/metric_priorities']);
    expect(validateInput(writeInput({ ...form, metrics: order as never })).ok).toBe(true);
  });

  it('is null for something that is not an object', () => {
    for (const raw of [null, 'x', 3, []]) expect(openInput(raw)).toBeNull();
  });

  it('gives an id to a row without one, and goes on with keys of its own', () => {
    const { form } = openInput({ functional_requirements: [{ id: 'FR-007', text: 'a' }, { text: 'b' }], constraints: [{ id: ' ', text: 'c' }] })!;
    expect(form.functional_requirements.map((r) => r.id)).toEqual(['FR-007', 'FR-008']);
    expect(form.constraints.map((r) => r.id)).toEqual(['CON-001']);
    const more = addRow(form, 'constraints');
    const keys = [...more.functional_requirements, ...more.constraints].map((r) => r.key);
    expect(new Set(keys).size).toBe(4);
  });

  it('reads what is meant when the form of a value is wrong: a number, one text for a list, a text for a requirement, a priority in capitals', () => {
    const { form, left } = openInput({
      title: 2027, actors: 'Member', functional_requirements: ['A member borrows a book.', { id: 3, text: 'b', priority: 'Must', acceptance_criteria: 'One copy, one loan.' }],
      operating_conditions: { expected_load: 500 },
    })!;
    expect(left).toEqual([]);
    expect(form).toMatchObject({ title: '2027', actors: ['Member'], conditions: { expected_load: '500' } });
    expect(form.functional_requirements).toMatchObject([
      { id: 'FR-001', text: 'A member borrows a book.' },
      { id: '3', text: 'b', priority: 'must', criteria: ['One copy, one loan.'] },
    ]);
  });

  it('takes a field whose name is only written another way, unless the right one is there too', () => {
    const { form, left } = openInput({
      Title: 'Library', functionalRequirements: [{ ID: 'FR-001', Text: 'a', 'acceptance-criteria': ['b'], acceptanceCriteria: ['c'], details: { businessRules: 'One copy, one loan.' } }],
      operatingConditions: { peakLoad: 'Saturday' }, designPreferences: { metricPriorities: ['scaling_gain'] },
    })!;
    expect(form).toMatchObject({ title: 'Library', conditions: { peak_load: 'Saturday' }, metrics: ['scaling_gain', '', '', ''] });
    expect(form.functional_requirements).toMatchObject([{ id: 'FR-001', text: 'a', criteria: ['b'], details: { business_rules: 'One copy, one loan.' } }]);
    expect(left).toEqual(['acceptanceCriteria of FR-001: ["c"]']);
  });

  it('does not write a field it has no place for again, also when the field holds nothing', () => {
    const { form, left } = openInput({ functional_requirements: [{ id: 'FR-001', text: 'a', details: { note: null } }], project_details: { budget: null, data_context: null } })!;
    expect(left).toEqual(['details.note of FR-001: null', 'project_details.budget: null']);
    const input = writeInput(form) as any;
    expect([input.functional_requirements[0].details, input.project_details]).toEqual([{}, { data_context: null }]);
  });

  it('gives what it has no place for whole, however long: it is to be put where it belongs', () => {
    const long = 'A member can borrow a book for four weeks, and once more for two weeks when nobody else has asked for it.';
    expect(openInput({ functional_requirements: [{ id: 'FR-001', description: long }] })!.left).toEqual([`description of FR-001: “${long}”`]);
    expect(openInput({ requirements: [{ text: long }] })!.left).toEqual([`requirements: [{"text":"${long}"}]`]);
  });

  it('says what it has no place for, with what stood there', () => {
    const { form, left } = openInput({
      owner: 'Jane', title: { en: 'Library' }, schema_version: '2.0.0',
      functional_requirements: [{ id: 'FR-001', text: 'a', priority: 'high', colour: 'red' }, 7],
      constraints: [{ id: 'CON-001', text: 'c', priority: 'should', details: { trigger: 'x', note: 'n' } }],
      design_preferences: { metric_priorities: ['latency', 'scaling_gain'], weights: [1, 2] },
      operating_conditions: { growth: ['10 %'], season: 'winter' },
    })!;
    expect(left).toEqual([
      'owner: “Jane”',
      'schema_version: “2.0.0”',
      'title: {"en":"Library"}',
      'colour of FR-001: “red”',
      'priority of FR-001: “high”',
      'functional requirement 2: 7',
      'priority of CON-001: “should”',
      'details.note of CON-001: “n”',
      'design_preferences.weights: [1,2]',
      'design_preferences.metric_priorities: “latency”',
      'operating_conditions.season: “winter”',
      'operating_conditions.growth: ["10 %"]',
    ]);
    expect(form.functional_requirements).toMatchObject([{ id: 'FR-001', priority: '' }]);
    expect(form.metrics).toEqual(['scaling_gain', '', '', '']);
  });
});
