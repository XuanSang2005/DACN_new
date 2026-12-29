import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validateInput } from '../../../../src/steps/0-input/step';
import { gapNames, leftOut, recordGaps } from './left-out';
import type { MetricOrder } from './metric-order';

const ORDER: MetricOrder = ['response_time_p95', 'scaling_gain', 'cpu_utilisation', 'sustainable_throughput'];
/** What a Solution Architect writes who does not know the schema. */
const plausible = () => ({
  title: 'Library', context: 'A library lends books to its members.', actors: ['Member', 'Librarian'],
  functional_requirements: [{ id: 'FR-001', text: 'A member borrows a book copy.' }],
}) as any;
const clinic = () => JSON.parse(readFileSync(new URL('../../../../cases/clinic/input.json', import.meta.url), 'utf8'));
const offered = (raw: unknown) => leftOut(raw, validateInput(raw).findings);

describe('the fields an input leaves out', () => {
  it('are settled by one click and the order of the metrics, for an input that says only what the user knows', () => {
    const raw = plausible();
    expect(validateInput(raw).findings).toHaveLength(6);
    const found = offered(raw)!;
    expect(gapNames(found.gaps)).toEqual(['priority of FR-001', 'acceptance criteria of FR-001', 'non-functional requirements', 'constraints', 'operating conditions']);
    expect(found.order).toEqual(['', '', '', '']);

    const filled: any = recordGaps(raw, ORDER);
    expect(filled).toEqual({
      ...plausible(),
      functional_requirements: [{ id: 'FR-001', text: 'A member borrows a book copy.', priority: null, acceptance_criteria: [] }],
      non_functional_requirements: [], constraints: [],
      operating_conditions: { critical_scenarios: null, expected_load: null, peak_load: null, data_volume: null, growth: null, resource_budget: null },
      design_preferences: { metric_priorities: ORDER },
    });
    expect(validateInput(filled)).toMatchObject({ ok: true, findings: [] });
    expect(raw).toEqual(plausible());
  });

  it('are only those with a "not given" of their own; a condition that is left out alone is named alone', () => {
    const raw = clinic();
    delete raw.operating_conditions.growth;
    delete raw.functional_requirements[1].priority;
    delete raw.non_functional_requirements[0].priority;
    delete raw.constraints[0].acceptance_criteria;
    const found = offered(raw)!;
    expect(found.order).toBeNull();
    expect(gapNames(found.gaps)).toEqual(['priority of R2 and R3', 'acceptance criteria of R5', 'growth']);
    expect(recordGaps(raw, null)).toMatchObject({ operating_conditions: { growth: null, critical_scenarios: clinic().operating_conditions.critical_scenarios } });
    expect(validateInput(recordGaps(raw, null)).ok).toBe(true);
  });

  it('are not offered when something else is wrong too: only the user can put that right', () => {
    const wrong: ((raw: any) => void)[] = [
      (r) => delete r.title, (r) => delete r.context, (r) => delete r.actors, (r) => { r.actors = []; }, (r) => delete r.functional_requirements[0].id,
      (r) => delete r.functional_requirements[0].text, (r) => { r.functional_requirements[0].text = ' '; }, (r) => { r.functional_requirements[0].priority = 'high'; },
      (r) => { r.owner = 'Jane'; }, (r) => { r.functional_requirements.push({ id: 'FR-001', text: 'again' }); }, (r) => { r.design_preferences = { metric_priorities: ['latency'] }; },
      (r) => { r.operating_conditions = { growth: 0 }; },
    ];
    for (const spoil of wrong) {
      const raw = plausible();
      spoil(raw);
      expect(offered(raw), JSON.stringify(raw)).toBeNull();
    }
    expect(offered(clinic())).toBeNull();
    expect(offered('x')).toBeNull();
  });

  it('take null for a list or for all the conditions as left out: it says that nothing is given', () => {
    const raw = { ...plausible(), non_functional_requirements: null, constraints: null, operating_conditions: null, design_preferences: null };
    expect(gapNames(offered(raw)!.gaps)).toEqual(['priority of FR-001', 'acceptance criteria of FR-001', 'non-functional requirements', 'constraints', 'operating conditions']);
    expect(validateInput(recordGaps(raw, ORDER)).ok).toBe(true);
  });

  it('write must for a constraint without a priority, the only one it can have, and say so', () => {
    const raw = { ...plausible(), constraints: [{ id: 'CON-001', text: 'Data stays in the library.', acceptance_criteria: [] }, { id: 'CON-002', text: 'One site.', priority: null, acceptance_criteria: [] }] };
    expect(gapNames(offered(raw)!.gaps)).toContain('priority of CON-001 and CON-002 (always must)');
    expect(recordGaps(raw, ORDER)).toMatchObject({ constraints: [{ priority: 'must' }, { priority: 'must' }] });
  });

  it('keep the part of the order the input gives, and ask for the rest', () => {
    const raw = { ...plausible(), design_preferences: { metric_priorities: ['scaling_gain', 'scaling_gain', 'cpu_utilisation'] } };
    expect(offered(raw)!.order).toEqual(['scaling_gain', 'cpu_utilisation', '', '']);
  });

  it('are named in one line however many records there are', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `FR-${String(i + 1).padStart(3, '0')}`, text: 'x', acceptance_criteria: [] }));
    expect(gapNames(offered({ ...plausible(), functional_requirements: many })!.gaps)[0]).toBe('priority of FR-001, FR-002, FR-003 and 9 more');
  });
});
