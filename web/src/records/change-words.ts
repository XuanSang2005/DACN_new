import type { Change, ModelRecords, Relationship, Responsibility } from '../api/types';
import { andList, label } from '../pipeline/format';

// A change of the component model in words, the same in the draft of the model editor and in the list of revisions. A
// change log names records by id, the subject first (Change.subjectIds); the words come from the model before and after.

export interface ChangeContext {
  before: ModelRecords;
  after: ModelRecords;
  /** Operation names by id (step 2). */
  operations: ReadonlyMap<string, string>;
}

/** Not an entry of the log that leaves the model as it is: an issue that was declined, or became a question. */
export const changesModel = ({ kind }: Pick<Change, 'kind'>) => kind !== 'decline' && kind !== 'ask_ba';

/** A text in quotation marks, without its full stop; a long one is cut between two words. */
export function quote(text: string, max = 72): string {
  const whole = text.trim().replace(/\.$/, '');
  if (whole.length <= max) return `“${whole}”`;
  const cut = whole.slice(0, max - 1);
  return `“${cut.includes(' ') ? cut.replace(/\s+\S*$/, '') : cut}…”`;
}

const component = (model: ModelRecords, id: string) => model.components.find((c) => c.id === id);
const responsibility = (model: ModelRecords, id: string) => model.components.flatMap((c) => c.responsibilities).find((r) => r.id === id);
const dependency = (model: ModelRecords, id: string) => model.relationships.find((r) => r.id === id);
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** One thing that changed in a record: as the first of a sentence it names the record (`it` is a phrase for it), after that it says "it". */
type Part = { first: (it: string) => string; then: string };

/** What a responsibility and a dependency have in common: the requirements they cite and their label. */
function sourceParts(was: Responsibility | Relationship, is: Responsibility | Relationship): Part[] {
  const parts: Part[] = [];
  if (!same(was.sourceRequirementIds, is.sourceRequirementIds)) {
    const cite = is.sourceRequirementIds.length ? andList(is.sourceRequirementIds) : 'no requirement';
    parts.push({ first: (it) => `Cite ${cite} for ${it}`, then: `cite ${cite}` });
  }
  if (was.basis !== is.basis) {
    parts.push(was.basis === 'unknown' ? { first: (it) => `Confirm ${it} as ${is.basis}`, then: `confirm it as ${is.basis}` } : { first: (it) => `Label ${it} ${is.basis}`, then: `label it ${is.basis}` });
  }
  return parts;
}

const sentence = ([head, ...rest]: Part[], it: string) => (head ? andList([head.first(it), ...rest.map((p) => p.then)]) : `Change ${it}`);

function responsibilityInWords(id: string, { before, after }: ChangeContext): string {
  const [was, is] = [responsibility(before, id), responsibility(after, id)];
  if (!was || !is) return `Change ${was || is ? quote((was ?? is)!.text) : id}`;
  const reworded: Part[] = was.text === is.text ? [] : [{ first: () => `Reword ${quote(was.text, 56)} to ${quote(is.text, 56)}`, then: '' }];
  return sentence([...reworded, ...sourceParts(was, is)], quote(was.text));
}

function dependencyInWords(id: string, { before, after }: ChangeContext, name: (id: string) => string): string {
  const [was, is] = [dependency(before, id), dependency(after, id)];
  const r = was ?? is;
  if (!r) return `Change ${id}`;
  const it = `the dependency of ${name(r.from)} on ${name(r.to)}`;
  if (!was || !is) return `Change ${it}`;
  const reworded: Part[] = was.capability === is.capability ? [] : [{ first: () => `Reword ${it} to ${quote(is.capability)}`, then: '' }];
  const mode = is.mode ?? 'unknown';
  const moded: Part[] = (was.mode ?? 'unknown') === mode ? [] : [{ first: () => `Set the mode of ${it} to ${mode}`, then: `set its mode to ${mode}` }];
  return sentence([...reworded, ...moded, ...sourceParts(was, is)], it);
}

function componentInWords(id: string, { before, after }: ChangeContext): string {
  const [was, is] = [component(before, id), component(after, id)];
  if (!was || !is) return `Change ${(was ?? is)?.name ?? id}`;
  const renamed = was.name !== is.name && `Rename ${was.name} to ${is.name}`;
  if (was.purpose === is.purpose) return renamed || `Change ${was.name}`;
  return renamed ? `${renamed} and reword its purpose` : `Reword the purpose of ${was.name}`;
}

/** One entry of a change log that changed the model (`changesModel`), in words. */
export function changeInWords({ kind, subjectIds }: Pick<Change, 'kind' | 'subjectIds'>, context: ChangeContext): string {
  const { before, after, operations } = context;
  const [subject = '', second = '', ...from] = subjectIds;
  /** By the name it had before, for what is left or gone; by the one it has now, for what is there. */
  const was = (id: string) => (component(before, id) ?? component(after, id))?.name ?? id;
  const now = (id: string) => (component(after, id) ?? component(before, id))?.name ?? id;
  const said = (id: string) => {
    const text = (responsibility(before, id) ?? responsibility(after, id))?.text;
    return text === undefined ? id : quote(text);
  };
  const move = (what: string) => (from.length === 0 ? `Give ${what} to ${now(second)}` : `Move ${what} from ${andList(from.map(was))} to ${now(second)}`);
  switch (kind) {
    case 'add_component': return `Add the ${component(after, subject)?.kind === 'external_system' ? 'external system' : 'component'} ${now(subject)}`;
    case 'edit_component': return componentInWords(subject, context);
    case 'merge_component': return `Merge ${was(subject)} into ${now(second)}`;
    case 'remove_component': return `Remove ${was(subject)}`;
    case 'update_rationale': return `Give ${now(subject)} another boundary rationale`;
    case 'move_operation': return move(`the operation ${quote(operations.get(subject) ?? subject)}`);
    case 'move_responsibility': return move(said(subject));
    case 'merge_responsibility': return `Merge ${said(subject)} into ${said(second)}`;
    case 'add_responsibility': return `Add to ${now(second)}: ${said(subject)}`;
    case 'edit_responsibility': return responsibilityInWords(subject, context);
    case 'remove_responsibility': return `Remove ${said(subject)} from ${was(second)}`;
    case 'edit_relationship': return dependencyInWords(subject, context, was);
    case 'add_relationship':
    case 'drop_relationship': {
      const r = dependency(kind === 'add_relationship' ? after : before, subject) ?? dependency(before, subject) ?? dependency(after, subject);
      if (!r) return `${kind === 'add_relationship' ? 'Add' : 'Drop'} the dependency ${subject}`;
      return kind === 'add_relationship' ? `Add a dependency: ${now(r.from)} needs ${now(r.to)} for ${quote(r.capability)}` : `Drop the dependency of ${was(r.from)} on ${was(r.to)} for ${quote(r.capability)}`;
    }
    default: {
      const named = (id: string) => {
        const r = dependency(after, id) ?? dependency(before, id);
        const text = (responsibility(after, id) ?? responsibility(before, id))?.text ?? operations.get(id);
        return r ? `the dependency of ${now(r.from)} on ${now(r.to)}` : text ? quote(text) : now(id);
      };
      const words = label(kind);
      return `${words[0]?.toUpperCase() ?? ''}${words.slice(1)}: ${subjectIds.map(named).join(', ')}`;
    }
  }
}
