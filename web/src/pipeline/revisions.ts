import type { Revision, RunDetail } from '../api/types';
import { revisionsOf, STOP_LABEL } from './status';

// The revisions of a run's model: where the records of each are, and who made it. The pipeline makes revision 0 (steps 3 to
// 5) and one more per pass of step 7; after that the Solution Architect may make others, by hand or with a comment. The run
// detail lists them all; an older server lists none, and then every revision is the pipeline's.

export const revisionOf = (detail: RunDetail, rev: number): Revision | undefined => detail.revisions?.find((r) => r.revision === rev);
const byPerson = (detail: RunDetail, rev: number) => revisionOf(detail, rev)?.madeBy === 'reviewer';

/** The output.json that holds the model and the mapping of a revision; null for revision 0, whose records steps 3, 4 and 5 wrote each on its own. */
export function modelPath(detail: RunDetail, rev: number): string | null {
  if (rev === 0) return null;
  return `${revisionOf(detail, rev)?.source ?? `7-restructure/rev-${rev - 1}`}/output.json`;
}

/** The revisions steps 5 to 7 looped over, without those a person made. */
export const loopRevisions = (detail: RunDetail): number[] => revisionsOf(detail, '5-interactions').filter((rev) => !byPerson(detail, rev));

/** An output.json that says what became of the issues of a revision, and what to call it. */
export interface PassRef { path: string; name: string }

/** Everything that worked on the revisions up to `rev`, oldest first: the passes of step 7 and what a person changed. Ends with null when nothing has worked on `rev` itself. */
export function passesOn(detail: RunDetail, rev: number): (PassRef | null)[] {
  const ran = revisionsOf(detail, '7-restructure');
  const on = (n: number): PassRef[] => [
    ...(ran.includes(n) ? [{ path: `7-restructure/rev-${n}/output.json`, name: `pass ${n + 1}` }] : []),
    ...(byPerson(detail, n + 1) ? [{ path: modelPath(detail, n + 1)!, name: `revision ${n + 1}` }] : []),
  ];
  const passes = Array.from({ length: rev + 1 }, (_, n) => on(n)).flat();
  return on(rev).length > 0 ? passes : [...passes, null];
}

/** Who made a revision, and how. */
export function makerOf({ madeBy, kind, actor, revision }: Revision): string {
  if (madeBy === 'pipeline') return `The pipeline · ${revision === 0 ? 'first model' : `pass ${revision}`}`;
  return `${actor ?? 'A reviewer'} · ${kind === 'comment' ? 'from a comment' : 'by hand'}`;
}

/** What of the comment that made a revision was left undone, and why: a pass cannot say every change (docs/adr/0023), or a fact is missing. */
export const notCarriedOut = (revision: Revision | undefined): string[] =>
  (revision?.kind === 'comment' ? revision.changes.filter((c) => c.kind === 'decline' || c.kind === 'ask_ba').map((c) => c.reason) : []);

const stopText = (stopped: string) => STOP_LABEL[stopped] ?? stopped;
const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/** The drawn revision in one line: why the loop stopped at it, or that a person made it. */
export function revisionLine(detail: RunDetail): string {
  const { revision, stopped } = detail.model!;
  const made = revisionOf(detail, revision);
  if (made?.madeBy !== 'reviewer') return `${revision} · stopped: ${stopText(stopped)}`;
  return `${revision} · ${made.kind === 'comment' ? 'from a comment' : 'changed by hand'}`;
}

/** The same as a sentence for the reviewer, with who made it and why. */
export function originOf(detail: RunDetail): string {
  const { revision, stopped } = detail.model!;
  const made = revisionOf(detail, revision);
  if (made?.madeBy !== 'reviewer') return `The loop stopped: ${stopText(stopped)}.`;
  const who = made.actor ?? 'A reviewer';
  const how = made.kind === 'comment' ? `had this revision made from a comment on revision ${revision - 1}` : `made this revision by hand from revision ${revision - 1}`;
  return sentence(`${who} ${how}${made.note ? `: ${made.note}` : ''}`);
}

/** Why step 7 made no pass on a revision. */
export function noPassOn(detail: RunDetail, rev: number): string {
  if (byPerson(detail, rev)) return `Revision ${rev} was made by a person, and the pipeline does not change it on its own. Step 8 draws this revision.`;
  const loop = detail.summary?.loop;
  const goneOn = byPerson(detail, rev + 1);
  // `stopped` of the model is about the revision drawn now, which a person may have made since.
  const stopped = loop?.revision === rev ? loop.stopped : goneOn ? null : detail.model?.stopped ?? loop?.stopped ?? 'no_issues';
  const end = `The loop stopped at revision ${rev}${stopped === null ? '' : `: ${stopText(stopped)}`}.`;
  return goneOn ? `${end} Revision ${rev + 1} was made from it by a person: see Revisions under the diagram.` : `${end} Step 8 draws this revision.`;
}
