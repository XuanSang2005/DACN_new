import type { Finding } from '../../api/types';
import { andList } from '../../pipeline/format';
import { type Condition, CONDITION_NAME, CONDITIONS, METRICS } from '../../records/input';
import { isObject, type Json } from './json';
import { isComplete, type MetricOrder, NO_ORDER, orderFrom } from './metric-order';
import { LISTS, recordName } from './shape';

// The fields a refused input leaves out although the contract has a way to say "not given" for them (null, or an empty list).
// Step 0 wants every one of them written; one click of the user writes them (LeftOut.tsx). Nothing else is ever filled in: a
// title, the context, an actor, an id or a text has no "not given", and neither has the order of the metrics, which is chosen.

export interface Gap {
  /** The field as the findings of step 0 name it. */
  path: string;
  field: 'priority' | 'must' | 'acceptance_criteria' | 'non_functional_requirements' | 'constraints' | 'operating_conditions' | Condition;
  /** The record that leaves it out; null for a field of the whole input. */
  record: string | null;
}

export interface LeftOut {
  gaps: Gap[];
  /** The order of the metrics as far as the input gives it, when the user still has to choose it; else null. */
  order: MetricOrder | null;
}

const nothing = (value: unknown) => value === undefined || value === null;

/** The input with its gaps written out, and which they are. */
function fill(raw: Json): { value: Json; gaps: Gap[] } {
  const value: Json = { ...raw };
  const gaps: Gap[] = [];
  for (const list of LISTS) {
    const records = raw[list];
    if (!Array.isArray(records)) continue;
    value[list] = records.map((record: unknown, i) => {
      if (!isObject(record)) return record;
      const name = recordName(record.id, list, i);
      const write = (key: string, field: Gap['field'], to: unknown) => {
        gaps.push({ path: `/${list}/${i}/${key}`, field, record: name });
        return { [key]: to };
      };
      // A constraint has one priority, so there is nothing to leave open.
      const must = list === 'constraints' && nothing(record.priority);
      return {
        ...record,
        ...(must ? write('priority', 'must', 'must') : record.priority === undefined ? write('priority', 'priority', null) : {}),
        ...(nothing(record.acceptance_criteria) ? write('acceptance_criteria', 'acceptance_criteria', []) : {}),
      };
    });
  }
  for (const list of ['non_functional_requirements', 'constraints'] as const) {
    if (!nothing(raw[list])) continue;
    value[list] = [];
    gaps.push({ path: `/${list}`, field: list, record: null });
  }
  const given = raw.operating_conditions;
  if (nothing(given) || isObject(given)) {
    const missing = CONDITIONS.filter((c) => !isObject(given) || given[c] === undefined);
    value.operating_conditions = { ...(isObject(given) ? given : {}), ...Object.fromEntries(missing.map((c) => [c, null])) };
    if (nothing(given)) gaps.push({ path: '/operating_conditions', field: 'operating_conditions', record: null });
    else gaps.push(...missing.map((c) => ({ path: `/operating_conditions/${c}`, field: c, record: null })));
  }
  return { value, gaps };
}

/** The order of the metrics when it is left out or not complete; null when it is there, or holds something that is no metric. */
function openOrder(preferences: unknown): MetricOrder | null {
  const given = isObject(preferences) ? preferences.metric_priorities : preferences;
  if (nothing(given)) return NO_ORDER;
  if (!Array.isArray(given) || !isObject(preferences) || !given.every((m) => METRICS.includes(m))) return null;
  const order = orderFrom(given);
  return isComplete(order) && given.length === order.length ? null : order;
}

/** What one click settles for a refused input; null when something else is wrong with it too, which only the user can put right. */
export function leftOut(raw: unknown, findings: readonly Finding[]): LeftOut | null {
  if (!isObject(raw)) return null;
  const { gaps } = fill(raw);
  const order = openOrder(raw.design_preferences);
  const settled = new Set([...gaps.map((g) => g.path), ...(order ? ['/design_preferences', '/design_preferences/metric_priorities'] : [])]);
  const blocking = findings.filter((f) => f.severity === 'blocking');
  return blocking.length > 0 && blocking.every((f) => settled.has(f.path)) ? { gaps, order } : null;
}

/** The input with its gaps written out, and with the order of the metrics when it had to be chosen. */
export function recordGaps(raw: unknown, order: MetricOrder | null): unknown {
  if (!isObject(raw)) return raw;
  return { ...fill(raw).value, ...(order ? { design_preferences: { metric_priorities: order } } : {}) };
}

const FIELD_NAME: Record<Gap['field'], string> = {
  priority: 'priority', must: 'priority', acceptance_criteria: 'acceptance criteria', non_functional_requirements: 'non-functional requirements', constraints: 'constraints',
  operating_conditions: 'operating conditions', ...(Object.fromEntries(CONDITIONS.map((c) => [c, CONDITION_NAME[c].toLowerCase()])) as Record<Condition, string>),
};

/** The gaps in words, one entry per field with the records that leave it out. */
export function gapNames(gaps: readonly Gap[]): string[] {
  return [...new Set(gaps.map((g) => g.field))].map((field) => {
    const records = gaps.flatMap((g) => (g.field === field && g.record !== null ? [g.record] : []));
    const some = records.length > 5 ? `${records.slice(0, 3).join(', ')} and ${records.length - 3} more` : andList(records);
    return `${FIELD_NAME[field]}${records.length ? ` of ${some}` : ''}${field === 'must' ? ' (always must)' : ''}`;
  });
}
