import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validateInput } from '../../../../src/steps/0-input/step';
import { addRow, changeRow, emptyForm, type InputForm } from './form';
import { openInput } from './open-input';
import { writeInput } from './write-input';

const casesDir = new URL('../../../../cases/', import.meta.url);
const cases = readdirSync(casesDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
const caseInput = (name: string): any => JSON.parse(readFileSync(new URL(`${name}/input.json`, casesDir), 'utf8'));
/** Opened in the form and written again. */
const again = (raw: unknown) => writeInput(openInput(raw)!.form);

/** The least a user has to fill in. */
function least(): InputForm {
  const form = changeRow(emptyForm(), 'functional_requirements', 1, { text: 'A member borrows a book copy.' });
  return { ...form, title: 'Library', context: 'A library lends books.', actors: ['Member'], metrics: ['scaling_gain', 'cpu_utilisation', 'response_time_p95', 'sustainable_throughput'] };
}

describe('the input a form makes', () => {
  it('writes what was not given as null or an empty list, and passes step 0', () => {
    const input = writeInput(addRow(addRow(least(), 'non_functional_requirements'), 'constraints'));
    expect(input).toEqual({
      schema_version: '1.0.0', title: 'Library', context: 'A library lends books.', actors: ['Member'],
      functional_requirements: [{ id: 'FR-001', title: null, text: 'A member borrows a book copy.', priority: null, acceptance_criteria: [], group: null, details: null }],
      non_functional_requirements: [{ id: 'NFR-001', title: null, text: '', priority: null, acceptance_criteria: [], group: null, details: null }],
      constraints: [{ id: 'CON-001', title: null, text: '', priority: 'must', acceptance_criteria: [], group: null, details: null }],
      design_preferences: { metric_priorities: ['scaling_gain', 'cpu_utilisation', 'response_time_p95', 'sustainable_throughput'] },
      operating_conditions: { critical_scenarios: null, expected_load: null, peak_load: null, data_volume: null, growth: null, resource_budget: null },
      project_details: { scope_exclusions: null, external_systems: null, data_context: null },
    });
    expect(validateInput(writeInput(least()))).toMatchObject({ ok: true, findings: [] });
  });

  it('keeps every text as it was typed, and leaves out a line of a list that is blank', () => {
    const form = changeRow({ ...least(), actors: ['Member', '  ', 'Librarian', ''], conditions: { growth: ' \n', peak_load: 'Saturday,\n40 loans an hour' } }, 'functional_requirements', 1, {
      id: ' FR-001 ', title: ' ', criteria: ['', 'One copy, one loan.'], details: { data: 'Loan, copy' },
    });
    const input: any = writeInput(form);
    expect(input.actors).toEqual(['Member', 'Librarian']);
    expect(input.operating_conditions).toMatchObject({ growth: null, peak_load: 'Saturday,\n40 loans an hour' });
    expect(input.functional_requirements[0]).toMatchObject({
      id: 'FR-001', title: null, acceptance_criteria: ['One copy, one loan.'], details: { trigger: null, data: 'Loan, copy', business_rules: null, exceptions: null },
    });
  });

  it('makes up nothing for what is still missing: step 0 refuses it', () => {
    const input: any = writeInput(emptyForm());
    expect([input.title, input.context, input.actors, input.design_preferences.metric_priorities, input.functional_requirements[0].text]).toEqual(['', '', [], [], '']);
    expect(validateInput(input).ok).toBe(false);
  });
});

describe('an input opened in the form and written again', () => {
  it('is the same for every shipped case', () => {
    expect(cases).toEqual(expect.arrayContaining(['biking2', 'clinic', 'mama-crm']));
    for (const name of cases) {
      expect(openInput(caseInput(name))!.left, name).toEqual([]);
      expect(again(caseInput(name)), name).toEqual(caseInput(name));
    }
  });

  it('is the same however a valid input leaves its optional fields out', () => {
    const base = writeInput(least()) as any;
    const [fr] = base.functional_requirements;
    const { title: _t, group: _g, details: _d, ...bare } = fr;
    const { schema_version: _s, project_details: _p, ...without } = base;
    const variants = [
      without,
      { ...base, project_details: null },
      { ...base, project_details: {} },
      { ...base, project_details: { external_systems: 'Card reader' } },
      { ...base, project_details: { external_systems: 'Card reader', data_context: null } },
      { ...base, functional_requirements: [bare] },
      { ...base, functional_requirements: [{ ...bare, title: 'Borrow' }, { ...bare, id: 'FR-002', title: null, group: 'Loans' }] },
      { ...base, functional_requirements: [{ ...bare, details: {} }, { ...bare, id: 'FR-002', details: { trigger: null } }, { ...bare, id: 'FR-003', details: { trigger: 'At the desk' } }] },
      { ...base, non_functional_requirements: [{ ...bare, id: 'NFR-001', priority: 'could', acceptance_criteria: ['Two\nlines.', ' indented'] }] },
    ];
    for (const input of variants) {
      expect(validateInput(input).findings, JSON.stringify(input)).toEqual([]);
      expect(again(input)).toEqual(input);
    }
  });

  it('writes a field that was left out once something is typed into it, and null for one that is emptied', () => {
    const opened = openInput({ ...(writeInput(least()) as any), functional_requirements: [{ id: 'FR-001', text: 'x', priority: null, acceptance_criteria: [], group: 'Loans' }] })!.form;
    const key = opened.functional_requirements[0]!.key;
    const input: any = writeInput(changeRow(opened, 'functional_requirements', key, { title: 'Borrow', group: '' }));
    expect(input.functional_requirements[0]).toEqual({ id: 'FR-001', title: 'Borrow', text: 'x', priority: null, acceptance_criteria: [], group: null });
  });
});
