import { CONDITIONS, PROJECT_FIELDS } from '../../records/input';
import type { InputForm, Row } from './form';
import { isObject, type Json } from './json';
import { DETAILS } from './shape';

// The input a form makes: the JSON of src/contracts/input.ts with every gap written out (null, or an empty list). Nothing is
// made up for what is still missing: a blank title stays blank, and step 0 refuses it.

const given = (text: string | undefined) => (text === undefined || text.trim() === '' ? null : text);
const lines = (texts: readonly string[]) => texts.filter((t) => t.trim() !== '');
const fields = <K extends string>(keys: readonly K[], texts: Partial<Record<K, string>>): Json => Object.fromEntries(keys.map((k) => [k, given(texts[k])]));

/** Nothing is given: null, no field at all, or an object that holds nothing else. */
const isGap = (value: unknown): boolean => value === null || value === undefined || (isObject(value) && Object.values(value).every(isGap));

/**
 * The contract lets an optional field say "not given" in several ways. Where nothing is given, the way of the opened input (`was`)
 * stays, so opening an input and writing it again changes nothing; without one the gap is written as it is in `now`.
 */
function keepGaps(now: Json, was: Json | undefined): Json {
  if (!was) return now;
  return Object.fromEntries(Object.entries(now).flatMap(([key, value]) => {
    const before = was[key];
    if (isGap(value) && isGap(before)) return key in was ? [[key, before]] : [];
    return [[key, isObject(value) && isObject(before) ? keepGaps(value, before) : value]];
  }));
}

function writeRow(row: Row, priority: string | null): Json {
  const details = fields(DETAILS, row.details);
  const { title, ...rest } = keepGaps({ title: given(row.title), group: given(row.group), details: isGap(details) ? null : details }, row.was);
  return { id: row.id.trim(), ...(title === undefined ? {} : { title }), text: row.text, priority, acceptance_criteria: lines(row.criteria), ...rest };
}

export function writeInput(form: InputForm): Json {
  return {
    ...(form.was && !('schema_version' in form.was) ? {} : { schema_version: '1.0.0' }),
    title: form.title,
    context: form.context,
    actors: lines(form.actors),
    functional_requirements: form.functional_requirements.map((r) => writeRow(r, given(r.priority))),
    non_functional_requirements: form.non_functional_requirements.map((r) => writeRow(r, given(r.priority))),
    constraints: form.constraints.map((r) => writeRow(r, 'must')),
    design_preferences: { metric_priorities: form.metrics.filter((m) => m !== '') },
    operating_conditions: fields(CONDITIONS, form.conditions),
    ...keepGaps({ project_details: fields(PROJECT_FIELDS, form.project) }, form.was),
  };
}
