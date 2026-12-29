import { describe, expect, it } from 'vitest';
import { Metric, OperatingConditions, ProjectDetails } from '../../../src/contracts/input';
import { asInput, CONDITIONS, givenOf, METRICS, PROJECT_FIELDS } from './input';

describe('the fields of the input as the UI names them', () => {
  it('are those of the contract, in its order', () => {
    expect(METRICS).toEqual(Metric.options);
    expect(CONDITIONS).toEqual(Object.keys(OperatingConditions.shape));
    expect(PROJECT_FIELDS).toEqual(Object.keys(ProjectDetails.shape));
  });
});

describe('asInput', () => {
  it('reads whatever is there and takes nothing for granted', () => {
    expect(asInput(null)).toBeNull();
    expect(asInput(['x'])).toBeNull();
    expect(asInput({})).toMatchObject({ title: '(untitled)', actors: [], functional_requirements: [], operating_conditions: {}, project_details: null });
    expect(asInput({ title: 'Library', operating_conditions: { peak_load: '40 loans an hour', growth: null, expected_load: 3 }, project_details: { external_systems: 'Card reader' } })).toMatchObject({
      title: 'Library', operating_conditions: { peak_load: '40 loans an hour' }, project_details: { external_systems: 'Card reader' },
    });
  });
});

describe('givenOf', () => {
  it('splits the fields into those with a text and those without', () => {
    expect(givenOf({ peak_load: '40 loans an hour', growth: null }, CONDITIONS)).toEqual({
      given: ['peak_load'], missing: ['critical_scenarios', 'expected_load', 'data_volume', 'growth', 'resource_budget'],
    });
    expect(givenOf(null, PROJECT_FIELDS)).toEqual({ given: [], missing: ['scope_exclusions', 'external_systems', 'data_context'] });
  });
});
