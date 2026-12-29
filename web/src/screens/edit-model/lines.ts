import type { Finding, ReviewerEdit } from '../../api/types';
import { andList, plural } from '../../pipeline/format';
import { changeInWords } from '../../records/change-words';
import { operationsOf } from './apply';
import type { DraftEdit, Step } from './draft';

// The lines of "Changes in this draft": each change in words, what goes along with it, and what the server had against it.

export interface Line { text: string; more: string | null }

const dependencies = (n: number) => plural(n, 'dependency', 'dependencies');

/** What goes along with a component that is merged into another or removed; null when it held nothing. */
function goesAlong({ edit, subjectIds, before, after }: Step): string | null {
  if (edit.op !== 'merge_component' && edit.op !== 'remove_component') return null;
  const gone = before.components.find((c) => c.id === subjectIds[0])!;
  const links = before.relationships.filter((r) => r.from === gone.id || r.to === gone.id);
  const dropped = edit.op === 'remove_component' ? [] : links.filter((r) => !after.relationships.some((x) => x.id === r.id));
  const counts = [
    [operationsOf(gone).length, plural(operationsOf(gone).length, 'operation')],
    [gone.responsibilities.length, plural(gone.responsibilities.length, 'responsibility', 'responsibilities')],
    [links.length - dropped.length, dependencies(links.length - dropped.length)],
  ] as const;
  const along = counts.filter(([n]) => n > 0);
  const total = along.reduce((sum, [n]) => sum + n, 0);
  const into = after.components.find((c) => c.id === subjectIds[1])?.name;
  const [is, has, was] = dropped.length === 1 ? ['is', 'it', 'it was'] : ['are', 'them', 'they were'];
  const parts = [
    ...(along.length ? [`${andList(along.map(([, text]) => text))} ${total === 1 ? 'goes' : 'go'} along.`] : []),
    ...(dropped.length ? [`${dependencies(dropped.length)} ${is} dropped: ${into} has ${has} already, or ${was} between the two.`] : []),
  ];
  return parts.length ? parts.join(' ') : null;
}

export const lineOf = (step: Step, operations: ReadonlyMap<string, string>): Line => ({
  text: changeInWords({ kind: step.edit.op, subjectIds: step.subjectIds }, { before: step.before, after: step.after, operations }),
  more: goesAlong(step),
});

/** What the server had against one change. It holds while the draft still has that very change: `edit` is the one that was sent. */
export interface Refusal { n: number; edit: ReviewerEdit; message: string }

/** The findings of a refused draft at the changes they are about (their path is `/edits/<index>/...`, the index in the list that was sent), and those about none. */
export function refusals(findings: readonly Finding[], sent: readonly DraftEdit[]): { at: Refusal[]; rest: string[] } {
  const at: Refusal[] = [];
  const rest: string[] = [];
  for (const { path, message } of findings) {
    const change = sent[Number(/^\/edits\/(\d+)(?:\/|$)/.exec(path)?.[1] ?? -1)];
    if (change) at.push({ n: change.n, edit: change.edit, message });
    else rest.push(message);
  }
  return { at, rest };
}
