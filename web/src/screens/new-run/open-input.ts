import { CONDITIONS, METRICS, PROJECT_FIELDS } from '../../records/input';
import { type InputForm, nextId, type Row } from './form';
import { isObject, type Json, named, whole } from './json';
import { orderFrom } from './metric-order';
import { DETAILS, type List, LISTS, PRIORITIES, RECORD_FIELDS, recordName, TOP_FIELDS } from './shape';

// An input opened in the form, whatever its state: step 0 may have refused it. A gap is a blank field; what is only written
// another way is taken (a number, one text for a list, `acceptanceCriteria`); the rest is named, never dropped in silence.

export interface Opened {
  form: InputForm;
  /** What the form has no place for, each with what stood there. */
  left: string[];
}

const nothing = (value: unknown) => value === undefined || value === null;
const pick = (object: Json, keys: readonly string[]): Json => Object.fromEntries(keys.filter((k) => k in object).map((k) => [k, object[k]]));
/** How the optional fields were written, for write-input.ts: `texts`, and `group` with the fields `parts` of its own. */
function optional(object: Json, texts: readonly string[], group: string, parts: readonly string[]): Json {
  const was = pick(object, [...texts, group]);
  return isObject(was[group]) ? { ...was, [group]: pick(named(was[group], parts), parts) } : was;
}

/** Reads values into fields and keeps what has no place in `left`. */
class Reader {
  readonly left: string[] = [];

  leave(name: string, value: unknown): void {
    this.left.push(`${name}: ${whole(value)}`);
  }

  text(value: unknown, name: string): string {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (!nothing(value)) this.leave(name, value);
    return '';
  }

  /** A list of texts; one text stands for a list of one. */
  texts(value: unknown, name: string, item: (n: number) => string): string[] {
    if (Array.isArray(value)) return value.map((v, i) => this.text(v, item(i + 1)));
    const one = this.text(value, name);
    return one === '' ? [] : [one];
  }

  /** The texts of an object with the fields `keys`; `name` says where a field stands. */
  fields<K extends string>(value: unknown, keys: readonly K[], whole: string, name: (key: string) => string): Partial<Record<K, string>> {
    if (!isObject(value)) {
      if (!nothing(value)) this.leave(whole, value);
      return {};
    }
    const object = named(value, keys);
    this.unknown(object, keys, name);
    return Object.fromEntries(keys.filter((k) => k in object).map((k) => [k, this.text(object[k], name(k))])) as Partial<Record<K, string>>;
  }

  unknown(object: Json, keys: readonly string[], name: (key: string) => string): void {
    for (const key of Object.keys(object)) if (!keys.includes(key)) this.leave(name(key), object[key]);
  }
}

/** One record of a list, without a key yet and with a blank id when it has none; null when nothing of it can be read. */
function readRow(reader: Reader, value: unknown, list: List, index: number): Omit<Row, 'key'> | null {
  const place = recordName(null, list, index);
  if (!isObject(value)) {
    const text = typeof value === 'string' ? value : '';
    if (text === '' && !nothing(value)) reader.leave(place, value);
    return text === '' ? null : { id: '', title: '', text, priority: '', criteria: [], group: '', details: {} };
  }
  const record = named(value, RECORD_FIELDS);
  const id = reader.text(record.id, `id of ${place}`);
  const of = (field: string) => `${field} of ${recordName(id, list, index)}`;
  reader.unknown(record, RECORD_FIELDS, of);
  const title = reader.text(record.title, of('title'));
  const text = reader.text(record.text, of('text'));
  const written = typeof record.priority === 'string' ? record.priority.trim().toLowerCase() : record.priority;
  const priority = PRIORITIES.find((p) => p === written && (list !== 'constraints' || p === 'must')) ?? '';
  if (priority === '' && !nothing(written) && written !== '') reader.leave(of('priority'), record.priority);
  return {
    id, title, text, priority: list === 'constraints' ? '' : priority,
    criteria: reader.texts(record.acceptance_criteria, of('acceptance_criteria'), (n) => of(`acceptance criterion ${n}`)),
    group: reader.text(record.group, of('group')),
    details: reader.fields(record.details, DETAILS, of('details'), (key) => of(`details.${key}`)),
    was: optional(record, ['title', 'group'], 'details', DETAILS),
  };
}

/** Null when it is not an object at all. */
export function openInput(given: unknown): Opened | null {
  if (!isObject(given)) return null;
  const raw = named(given, TOP_FIELDS);
  const reader = new Reader();
  reader.unknown(raw, TOP_FIELDS, (key) => key);
  if (!nothing(raw.schema_version) && raw.schema_version !== '1.0.0') reader.leave('schema_version', raw.schema_version);
  const title = reader.text(raw.title, 'title');
  const context = reader.text(raw.context, 'context');
  const actors = reader.texts(raw.actors, 'actors', (n) => `actor ${n}`);

  const read = LISTS.map((list) => {
    const value = raw[list];
    if (!nothing(value) && !Array.isArray(value)) reader.leave(list, value);
    return (Array.isArray(value) ? value : []).flatMap((v, i) => readRow(reader, v, list, i) ?? []);
  });
  // A row without an id gets the next free one, as a new row does.
  const used = read.flat().map((r) => r.id);
  let nextKey = 1;
  const rows = Object.fromEntries(LISTS.map((list, l) => [list, read[l]!.map((r): Row => {
    const id = r.id.trim() === '' ? nextId(list, used) : r.id;
    used.push(id);
    return { ...r, id, key: nextKey++ };
  })])) as Record<List, Row[]>;

  const prefs = isObject(raw.design_preferences) ? named(raw.design_preferences, ['metric_priorities']) : raw.design_preferences;
  if (isObject(prefs)) reader.unknown(prefs, ['metric_priorities'], (key) => `design_preferences.${key}`);
  const order = isObject(prefs) ? prefs.metric_priorities : prefs;
  for (const metric of Array.isArray(order) ? order : nothing(order) ? [] : [order]) {
    if (!METRICS.includes(metric as never)) reader.leave('design_preferences.metric_priorities', metric);
  }
  const under = (whole: string) => (key: string) => `${whole}.${key}`;
  const conditions = reader.fields(raw.operating_conditions, CONDITIONS, 'operating_conditions', under('operating_conditions'));
  const project = reader.fields(raw.project_details, PROJECT_FIELDS, 'project_details', under('project_details'));
  return {
    form: {
      title, context, actors, ...rows, metrics: orderFrom(order), conditions, project, nextKey,
      was: optional(raw, ['schema_version'], 'project_details', PROJECT_FIELDS),
    },
    left: reader.left,
  };
}
