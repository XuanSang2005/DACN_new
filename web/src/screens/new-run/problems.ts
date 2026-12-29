import type { InputForm } from './form';
import { type List, LIST, LISTS, recordName } from './shape';

// What keeps a form from being used, field by field and in its order. These are the rules of step 0 a form can break
// (src/steps/0-input/rules.ts), said before anything is sent; step 0 still decides.

export interface Problem {
  /** The DOM id of the field, to mark it and to go to it. */
  field: string;
  /** Where it is: the name of the field, or the id of the record. */
  where: string;
  todo: string;
  /** What was typed cannot stay; false while the field is only blank. */
  wrong: boolean;
}

/** The DOM ids of the form's fields. */
export const fieldId = {
  /** The heading beside the form. */
  top: 'input-form',
  title: 'input-title',
  context: 'input-context',
  /** The items of a list of texts: `${list}-${index}`. */
  actors: 'actors',
  metric: (place: number) => `metric-${place}`,
  row: (key: number, field: string) => `row${key}-${field}`,
  add: (list: List) => `add-${list}`,
};

const blank = (text: string) => text.trim() === '';

export function problemsOf(form: InputForm): Problem[] {
  const problems: Problem[] = [];
  const say = (field: string, where: string, todo: string, wrong = false) => void problems.push({ field, where, todo, wrong });

  if (blank(form.title)) say(fieldId.title, 'Title', 'Give the system a name.');
  if (blank(form.context)) say(fieldId.context, 'Context', 'Say what the system is for and what is in scope.');
  const actors = form.actors.map((a) => a.trim());
  if (actors.every(blank)) say(`${fieldId.actors}-0`, 'Actors', 'Name at least one person, role or system that uses it.');
  actors.forEach((a, i) => {
    if (a !== '' && actors.indexOf(a) < i) say(`${fieldId.actors}-${i}`, 'Actors', `“${a}” is listed more than once. Keep one.`, true);
  });

  const ids = LISTS.flatMap((list) => form[list].map((r) => r.id.trim()));
  for (const list of LISTS) {
    if (list === 'functional_requirements' && form[list].length === 0) say(fieldId.add(list), LIST[list].name, 'Add at least one.');
    form[list].forEach((row, i) => {
      const id = row.id.trim();
      const shared = ids.filter((other) => other === id).length > 1;
      // By its place when its id names no record, or more than one.
      const name = recordName(shared ? null : id, list, i);
      const where = `${name[0]!.toUpperCase()}${name.slice(1)}`;
      if (id === '') say(fieldId.row(row.key, 'id'), where, `Give it an id that no other record has, for example ${LIST[list].prefix}-001.`);
      else if (shared) say(fieldId.row(row.key, 'id'), id, 'Another record has this id too. Give each its own.', true);
      // The one functional requirement an input needs cannot be taken out instead.
      const only = list === 'functional_requirements' && form[list].length === 1;
      if (blank(row.text)) say(fieldId.row(row.key, 'text'), where, `Say ${LIST[list].text}${only ? '' : ', or remove it'}.`);
    });
  }

  const free = form.metrics.indexOf('');
  if (free !== -1) say(fieldId.metric(free), 'Order of the metrics', 'Give each of the four a place.');
  return problems;
}

/** The problems as a list to work off: records that share an id are one thing to do, although each of their fields says it. */
export const thingsToDo = (problems: readonly Problem[]): Problem[] => [...new Map(problems.map((p) => [`${p.where} ${p.todo}`, p])).values()];
