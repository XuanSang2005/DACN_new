import type { Requirement, SystemInput } from '../api/types';

// Structured Solution Architect requirements as the UI reads them, and the names it gives their fields (the keys are those of
// src/contracts/input.ts).

/** The four metrics whose order `design_preferences` holds. */
export const METRIC_NAME = {
  response_time_p95: 'Response time (95th percentile)',
  sustainable_throughput: 'Sustainable throughput',
  cpu_utilisation: 'CPU utilisation',
  scaling_gain: 'Scaling gain',
} as const;
export type Metric = keyof typeof METRIC_NAME;
export const METRICS = Object.keys(METRIC_NAME) as Metric[];

export const CONDITION_NAME = {
  critical_scenarios: 'Critical scenarios',
  expected_load: 'Expected load',
  peak_load: 'Peak load',
  data_volume: 'Data volume',
  growth: 'Growth',
  resource_budget: 'Resource budget',
} as const;
export type Condition = keyof typeof CONDITION_NAME;
export const CONDITIONS = Object.keys(CONDITION_NAME) as Condition[];

export const PROJECT_NAME = {
  scope_exclusions: 'Scope exclusions',
  external_systems: 'External systems',
  data_context: 'Data context',
} as const;
export type ProjectField = keyof typeof PROJECT_NAME;
export const PROJECT_FIELDS = Object.keys(PROJECT_NAME) as ProjectField[];

/** Which of `fields` hold a text in `record`, and which do not. */
export function givenOf<F extends string>(record: Record<string, string | null> | null | undefined, fields: readonly F[]): { given: F[]; missing: F[] } {
  const has = (f: F) => typeof record?.[f] === 'string';
  return { given: fields.filter(has), missing: fields.filter((f) => !has(f)) };
}

/**
 * Reads a candidate input defensively: it may be a dropped file that step 0 has not accepted,
 * so nothing about its shape is taken for granted. Null when it is not an object at all.
 */
export function asInput(raw: unknown): SystemInput | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const prefs = o.design_preferences as { metric_priorities?: unknown } | undefined;
  return {
    title: typeof o.title === 'string' ? o.title : '(untitled)',
    ...(typeof o.context === 'string' ? { context: o.context } : {}),
    actors: Array.isArray(o.actors) ? o.actors.map(String) : [],
    functional_requirements: requirements(o.functional_requirements),
    non_functional_requirements: requirements(o.non_functional_requirements),
    constraints: requirements(o.constraints),
    design_preferences: { metric_priorities: Array.isArray(prefs?.metric_priorities) ? prefs.metric_priorities.map(String) : [] },
    operating_conditions: texts(o.operating_conditions) ?? {},
    project_details: texts(o.project_details),
  };
}

/** The fields of an object that hold a text; null when it is not an object. */
function texts(value: unknown): Record<string, string> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string'));
}

function requirements(value: unknown): Requirement[] {
  const items = (Array.isArray(value) ? value : []).filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null);
  return items.map((r) => ({
    id: String(r.id ?? '?'),
    ...(typeof r.title === 'string' ? { title: r.title } : {}),
    text: typeof r.text === 'string' ? r.text : '',
    priority: typeof r.priority === 'string' ? r.priority : null,
    acceptance_criteria: Array.isArray(r.acceptance_criteria) ? r.acceptance_criteria.map(String) : [],
  }));
}

export const countRequirements = (input: SystemInput) =>
  input.functional_requirements.length + input.non_functional_requirements.length + input.constraints.length;
