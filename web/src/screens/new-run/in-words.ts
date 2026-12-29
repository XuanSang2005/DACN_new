import type { Finding } from '../../api/types';
import { andList } from '../../pipeline/format';
import { CONDITION_NAME, CONDITIONS, METRICS, PROJECT_FIELDS, PROJECT_NAME } from '../../records/input';
import { isObject, meant, quoted } from './json';
import { DETAIL_NAME, DETAILS, isList, LIST, type List, LISTS, RECORD_FIELDS, recordName, TOP_FIELDS } from './shape';

// What step 0 found in an input the user pasted or dropped, in the user's words: where, what is wrong, and what to write. The
// rule and the path of the finding stay beside it (InputCheck.tsx), to find the place in the JSON.

/** Where a field is, and what to write into it. */
type Say = readonly [where: string, todo: string];

const FOUR = andList([...METRICS]);
const TOP: Record<string, Say> = {
  schema_version: ['Schema version', 'Write "1.0.0", or leave it out.'],
  title: ['Title', 'Give the system a name.'],
  context: ['Context', 'Say what the system is for and what is in scope.'],
  actors: ['Actors', 'List at least one person, role or system that uses it.'],
  functional_requirements: ['Functional requirements', 'List at least one, with an id and a text.'],
  non_functional_requirements: ['Non-functional requirements', 'Write them as a list, or [] when none are given.'],
  constraints: ['Constraints', 'Write them as a list, or [] when none are given.'],
  design_preferences: ['Order of the metrics', `List ${FOUR} under design_preferences.metric_priorities, the most important first.`],
  operating_conditions: ['Operating conditions', 'Write all six fields, each with null when it is not known.'],
  project_details: ['Project details', 'Write them as an object, or leave them out.'],
};
const OPTIONAL = 'Write it as a text, or null when there is none.';
const RECORD: Record<string, (list: List) => Say> = {
  id: (list) => ['Id', `Give it one that no other record has, for example "${LIST[list].prefix}-001".`],
  title: () => ['Title', OPTIONAL],
  text: (list) => ['Text', `Say ${LIST[list].text}.`],
  priority: (list) => ['Priority', list === 'constraints' ? 'A constraint is always "must"; a wish belongs to the requirements.' : 'Write "must", "should" or "could", or null when none is given.'],
  acceptance_criteria: () => ['Acceptance criteria', 'Write them as a list of texts, or [] when none are given.'],
  group: () => ['Group', OPTIONAL],
  details: () => ['Details', 'Write them as an object, or null when there are none.'],
};

const segments = (path: string) => path.split('/').slice(1).map((s) => s.replaceAll('~1', '/').replaceAll('~0', '~'));
const valueAt = (raw: unknown, path: readonly string[]): unknown =>
  path.reduce<unknown>((at, key) => (typeof at === 'object' && at !== null ? (at as Record<string, unknown>)[key] : undefined), raw);

/** The fields that belong into the object a path leads to. */
function fieldsAt(path: readonly string[]): readonly string[] {
  if (path.length === 0) return TOP_FIELDS;
  if (isList(path[0])) return path.length === 2 ? RECORD_FIELDS : DETAILS;
  return path[0] === 'operating_conditions' ? CONDITIONS : path[0] === 'project_details' ? PROJECT_FIELDS : ['metric_priorities'];
}

/** Where the field of a finding is and what to write there. */
function about(path: readonly string[], raw: unknown): Say {
  const [top, second, field, part] = path;
  if (top === undefined) return ['The JSON', 'Write one object with the fields of the template.'];
  if (isList(top) && second !== undefined) {
    const record = recordName(valueAt(raw, [top, second, 'id']), top, Number(second));
    if (field === undefined) return [`${record[0]!.toUpperCase()}${record.slice(1)}`, 'Write it as an object with an id and a text.'];
    if (part !== undefined) {
      return field === 'details' ? [`${DETAIL_NAME[part as keyof typeof DETAIL_NAME] ?? part} of ${record}`, OPTIONAL]
        : [`Acceptance criterion ${Number(part) + 1} of ${record}`, 'Write it as a text, or take the entry out.'];
    }
    const [name, todo] = RECORD[field]?.(top) ?? [field, OPTIONAL];
    return [`${name} of ${field === 'id' ? recordName(null, top, Number(second)) : record}`, todo];
  }
  if (top === 'actors' && second !== undefined) return [`Actor ${Number(second) + 1}`, 'Write a name, or take the entry out.'];
  if (top === 'operating_conditions' && second !== undefined) return [CONDITION_NAME[second as keyof typeof CONDITION_NAME] ?? second, 'Describe it as a text, or write null when it is not known.'];
  if (top === 'project_details' && second !== undefined) return [PROJECT_NAME[second as keyof typeof PROJECT_NAME] ?? second, OPTIONAL];
  return TOP[top] ?? [top, OPTIONAL];
}

/** A name the input does not know: the field it most likely means, else what to do with what it says. */
function unknownField(path: readonly string[], raw: unknown): string {
  const name = path.at(-1)!;
  const parent = path.slice(0, -1);
  const [top, index, ...rest] = path;
  const where = isList(top) && index !== undefined && rest.length > 0 ? `${rest.join('.')} of ${recordName(valueAt(raw, [top, index, 'id']), top, Number(index))}` : path.join('.');
  const field = meant(name, fieldsAt(parent));
  const holder = valueAt(raw, parent);
  const free = field !== undefined && isObject(holder) && !(field in holder);
  return `${where}: not a field of the input. ${free ? `Write ${field} instead.` : 'Put what it says into a field of the template, or take it out.'}`;
}

function duplicateId(id: string, raw: unknown): string {
  const places = LISTS.flatMap((list) => {
    const records = valueAt(raw, [list]);
    return (Array.isArray(records) ? records : []).flatMap((r, i) => (isObject(r) && r.id === id ? [recordName(null, list, i)] : []));
  });
  return `${id}: the id of ${places.join(' and of ')}. Give each record an id of its own.`;
}

function metricOrder(order: unknown): string {
  const given: unknown[] = Array.isArray(order) ? order : [];
  const missing = METRICS.filter((m) => !given.includes(m));
  const twice = METRICS.filter((m) => given.indexOf(m) !== given.lastIndexOf(m));
  const names = missing.length ? missing : twice;
  return `Order of the metrics: ${andList(names)} ${names.length === 1 ? 'is' : 'are'} ${missing.length ? 'left out' : 'listed more than once'}. List each of the four once, the most important first.`;
}

export function inWords({ ruleId, path: pointer, recordId }: Finding, raw: unknown): string {
  const path = segments(pointer);
  const value = valueAt(raw, path);
  if (ruleId === 'STEP0-UNKNOWN-FIELD') return unknownField(path, raw);
  if (ruleId === 'STEP0-DUPLICATE-ID') return duplicateId(recordId ?? String(value), raw);
  if (ruleId === 'STEP0-DUPLICATE-ACTOR') return `Actors: ${quoted(value)} is listed more than once. Keep one.`;
  if (ruleId === 'STEP0-METRIC-PRIORITIES') return metricOrder(value);
  if (path[0] === 'design_preferences' && path.length === 3) return `Order of the metrics: ${quoted(value)} is not one of the four. Use ${FOUR}, each once.`;
  const [where, todo] = about(path, raw);
  if (value === undefined) return `${where}: left out. ${todo}`;
  if ((typeof value === 'string' && value.trim() === '') || (path.length > 0 && Array.isArray(value) && value.length === 0)) return `${where}: empty. ${todo}`;
  if (path[2] === 'id' && typeof value === 'string') return `${where}: ${quoted(value)} starts or ends with a space. Take the space out.`;
  return `${where}: ${quoted(value)} cannot be used. ${todo}`;
}
