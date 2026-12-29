import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SystemInput } from '../api/types';
import { InputPreview } from './InputPreview';

const input: SystemInput = {
  title: 'Library', actors: ['Member'], functional_requirements: [{ id: 'FR-001', text: 'Borrow.', priority: null, acceptance_criteria: [] }], non_functional_requirements: [], constraints: [],
  design_preferences: { metric_priorities: ['scaling_gain', 'response_time_p95'] },
};
const said = (more: Partial<SystemInput> = {}) =>
  renderToStaticMarkup(createElement(InputPreview, { input: { ...input, ...more }, origin: 'Form' })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '); // \s takes a non-breaking space too

describe('the preview of an input', () => {
  it('names the metrics in words, in their order', () => {
    expect(said()).toContain('METRIC PRIORITIES 1 Scaling gain · 2 Response time (95th percentile)');
  });

  it('shows what is known about the operation and the project, and says what is not given', () => {
    const shown = said({ operating_conditions: { peak_load: '40 loans an hour', growth: null, expected_load: '300 loans a day' }, project_details: { external_systems: 'Card reader' } });
    expect(shown).toContain('OPERATING CONDITIONS Expected load: 300 loans a day Peak load: 40 loans an hour Not given: critical scenarios, data volume, growth, resource budget');
    expect(shown).toContain('PROJECT DETAILS External systems: Card reader Not given: scope exclusions, data context');
    expect(said()).toMatch(/OPERATING CONDITIONS none given PROJECT DETAILS none given/);
  });
});
