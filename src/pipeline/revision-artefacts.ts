import type { AnsweredClarification } from '../contracts/clarification.js';
import type { RevisionRequest } from '../steps/9-review/contract.js';
import type { RunHandle } from '../store/run-store.js';
import { readReviews } from './review-run.js';

// Lookups of a model revision's artefacts that stages 4.4 to 4.8 share. Revision 0 is the model of steps 3–5. Revision n > 0
// was made by the pass of step 7 on revision n − 1 (7-restructure/rev-(n−1)) or, after the loop, by the reviewer
// (9-review/revision-n, ADR 0023). `revisionSource` is the one place that knows which: both keep the model and the mapping in
// an output.json of one shape. What steps 5 and 6 said about revision n is in <step>/rev-n whoever made it.

export const object = (value: unknown): Record<string, any> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};
export const list = (value: unknown): Record<string, any>[] => Array.isArray(value) ? value.map(object) : [];
export const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

/** The revision of the run's current model; null when the run has no model yet. */
export async function currentRevision(run: RunHandle): Promise<number | null> {
  const model = await run.json<{ revision?: unknown }>('model.json');
  return typeof model?.revision === 'number' ? model.revision : null;
}

/** Whether the latest Human Review (step 9) of `revision` is "accept". */
export async function isAccepted(run: RunHandle, revision: number): Promise<boolean> {
  return [...await readReviews(run)].reverse().find((r) => r.revision === revision)?.decision === 'accept';
}

/** Where a revision of the reviewer is kept; also what a job that makes one writes to. */
export const reviewerFolder = (revision: number) => `9-review/revision-${revision}`;

/** The folder whose output.json holds the model and the mapping of the revision; null for revision 0, which steps 3-5 made. */
export async function revisionSource(run: RunHandle, revision: number): Promise<string | null> {
  if (revision === 0) return null;
  // The reviewer first: the loop may have left a pass on the revision before that changed nothing.
  const made = reviewerFolder(revision);
  return (await run.has(`${made}/output.json`)) ? made : `7-restructure/rev-${revision - 1}`;
}

/** The output that made the revision; empty for revision 0. */
async function madeBy(run: RunHandle, revision: number): Promise<Record<string, any>> {
  const source = await revisionSource(run, revision);
  return source === null ? {} : object(await run.json(`${source}/output.json`));
}

/** One pass over the model that is on record: the revision it looked at, and what came out (contracts/restructure.ts RestructureOutput). */
export interface StoredPass {
  on: number;
  source: string;
  output: Record<string, any>;
  /** What the reviewer sent; null for a pass of the loop. */
  request: RevisionRequest | null;
}

/**
 * Every pass that is part of the model at `revision`, in order: those of the loop, of which the last may have changed nothing, and
 * those of the reviewer. One of the loop that changed something without making the next revision is not: its mapping failed, so
 * the loop dropped it, or an earlier build of the run was stopped and left it behind.
 */
export async function passesUpTo(run: RunHandle, revision: number): Promise<StoredPass[]> {
  const places = Array.from({ length: revision + 1 }, (_, n) => [{ on: n - 1, source: reviewerFolder(n) }, { on: n, source: `7-restructure/rev-${n}` }]).flat();
  const passes = await Promise.all(places.map(async ({ on, source }): Promise<StoredPass[]> => {
    const stored = await run.json(`${source}/output.json`);
    if (stored === null) return [];
    const output = object(stored);
    const counts = object(output.model).revision === on || (on < revision && (await revisionSource(run, on + 1)) === source);
    return counts ? [{ on, source, output, request: source === reviewerFolder(on + 1) ? await run.json<RevisionRequest>(`${source}/request.json`) : null }] : [];
  }));
  return passes.flat();
}

/** What the comments that made the revisions up to this one say, in order: each is an answer of the Solution Architect (ADR 0023). */
export async function saidUpTo(run: RunHandle, revision: number): Promise<AnsweredClarification[]> {
  const requests = await Promise.all(Array.from({ length: revision + 1 }, (_, n) => run.json<RevisionRequest>(`${reviewerFolder(n)}/request.json`)));
  return requests.flatMap((r) => r?.answers ?? []);
}

/** Where the drawing of a revision is, when it was drawn: the run's own for the current one; one before it is put aside when the reviewer makes the next. */
export const drawingPath = (revision: number, current: number) => (revision === current ? 'diagram.svg' : `revisions/rev-${revision}/diagram.svg`);

export async function drawingOf(run: RunHandle, revision: number): Promise<string | null> {
  const current = await currentRevision(run);
  return current === null || revision > current ? null : run.text(drawingPath(revision, current));
}

/** Components of the revision with the step 2 operations they hold: step 3 for revision 0, else those of what made it. */
export async function revisionComponents(run: RunHandle, revision: number): Promise<Record<string, any>[]> {
  if (revision === 0) return list(object(await run.json('3-components/output.json')).components);
  return list(object((await madeBy(run, revision)).model).components);
}

/** Operation id → id of the first component holding it. */
export function operationHolders(components: readonly Record<string, any>[]): Map<string, string> {
  const holder = new Map<string, string>();
  for (const c of components) for (const op of strings(c.operationIds)) if (!holder.has(op)) holder.set(op, String(c.id));
  return holder;
}

/** The requirement mapping of the revision: step 4 for revision 0, else the updated one of what made it. */
export async function revisionMapping(run: RunHandle, revision: number): Promise<Record<string, any>> {
  if (revision === 0) return object(await run.json('4-mapping/output.json'));
  return object((await madeBy(run, revision)).mapping);
}

/** Step 5 output of the revision (older runs kept it without the rev-<n> folder). */
export async function revisionInteractions(run: RunHandle, revision: number): Promise<Record<string, any>> {
  return object((await run.json(`5-interactions/rev-${revision}/output.json`)) ?? (await run.json('5-interactions/output.json')));
}

/** Step 6 output of the revision (older runs kept it without the rev-<n> folder). */
export async function revisionCharacteristics(run: RunHandle, revision: number): Promise<Record<string, any>> {
  return object((await run.json(`6-characteristics/rev-${revision}/output.json`)) ?? (await run.json('6-characteristics/output.json')));
}
