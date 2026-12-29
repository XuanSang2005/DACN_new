import type { Condition, ProjectField } from '../../records/input';
import { type MetricOrder, NO_ORDER } from './metric-order';
import { type Detail, type List, LIST, LISTS, type Priority } from './shape';

// The requirements as the form holds them: every field as the text in it, blank for "not given". write-input.ts makes the
// input of it, open-input.ts fills it from one.

/** One requirement or constraint. */
export interface Row {
  /** Tells the rows apart on the screen, whatever their ids are; never written. */
  key: number;
  id: string;
  title: string;
  text: string;
  /** '' when none is given. A constraint has none here: it is always a must. */
  priority: Priority | '';
  criteria: string[];
  group: string;
  details: Partial<Record<Detail, string>>;
  /** The optional fields as the opened input had them (write-input.ts); absent on a row made in the form. */
  was?: Record<string, unknown>;
}

export interface InputForm extends Record<List, Row[]> {
  title: string;
  context: string;
  actors: string[];
  metrics: MetricOrder;
  conditions: Partial<Record<Condition, string>>;
  project: Partial<Record<ProjectField, string>>;
  /** The key of the next row. */
  nextKey: number;
  /** The optional fields as the opened input had them (write-input.ts); absent on a form started empty. */
  was?: Record<string, unknown>;
}

/** The id a new row of `list` gets: one more than the highest number of its kind in use, so no other row changes its id. */
export function nextId(list: List, used: readonly string[]): string {
  const { prefix } = LIST[list];
  const number = new RegExp(`^${prefix}-(\\d+)$`);
  const highest = Math.max(0, ...used.map((id) => Number(number.exec(id.trim())?.[1] ?? 0)));
  return `${prefix}-${String(highest + 1).padStart(3, '0')}`;
}

const idsOf = (form: InputForm) => LISTS.flatMap((list) => form[list].map((r) => r.id));

/** A new row at the end of a list; its key is `form.nextKey`. */
export function addRow(form: InputForm, list: List): InputForm {
  const row: Row = { key: form.nextKey, id: nextId(list, idsOf(form)), title: '', text: '', priority: '', criteria: [], group: '', details: {} };
  return { ...form, [list]: [...form[list], row], nextKey: form.nextKey + 1 };
}

export const removeRow = (form: InputForm, list: List, key: number): InputForm => ({ ...form, [list]: form[list].filter((r) => r.key !== key) });

export const changeRow = (form: InputForm, list: List, key: number, change: Partial<Row>): InputForm =>
  ({ ...form, [list]: form[list].map((r) => (r.key === key ? { ...r, ...change } : r)) });

const NOTHING: InputForm = {
  title: '', context: '', actors: [], functional_requirements: [], non_functional_requirements: [], constraints: [],
  metrics: NO_ORDER, conditions: {}, project: {}, nextKey: 1,
};
/** Nothing given yet, with a functional requirement to start on. */
export const emptyForm = (): InputForm => addRow(NOTHING, 'functional_requirements');
