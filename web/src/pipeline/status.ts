import type { Row, RunDetail } from '../api/types';
import { stepMeta, STEPS, type StepKey } from './steps';

// What a run's summary rows say about each step: which ran, on which revisions, how it ended,
// and which one a running job is on.

/** The rows of the run, without those of a revision that a comment is making, or never made: its records come with the model, at the end. */
function rowsOf(detail: RunDetail): Row[] {
  const rows = detail.summary?.rows ?? [];
  const made = detail.model?.revision;
  if (made === undefined) return rows;
  return rows.filter((r) => Number(/@rev(\d+)$/.exec(r.step)?.[1] ?? 0) <= made);
}

/** The summary row of a step: `5-interactions@rev1` for loop steps. */
export const rowOf = (detail: RunDetail, key: StepKey, rev?: number): Row | undefined =>
  rowsOf(detail).find((r) => r.step === (rev === undefined ? key : `${key}@rev${rev}`));

/** Revisions a loop step ran on, from the summary rows (`5-interactions@rev0`, ...). */
export const revisionsOf = (detail: RunDetail, key: StepKey): number[] =>
  rowsOf(detail)
    .map((r) => new RegExp(`^${key}@rev(\\d+)$`).exec(r.step))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]));

export type StepStatus = 'done' | 'failed' | 'running' | 'waiting' | 'idle';

/** A job makes another revision from the reviewer's comment: the run has its model already. The model on screen stays until the job is done. */
export const revising = (detail: RunDetail): boolean =>
  detail.state === 'running' && detail.model !== null && (detail.job === null || detail.job.phase === 'revise');

/** What that job does, in order: step 7 on the comment (kept under step 9), steps 5 and 6 on the new revision, its drawing. */
const REVISION_STEPS: StepKey[] = ['9-review', '5-interactions', '6-characteristics', '8-render'];

/** The step the running job is on: the first step after the last summary row. */
export function nextStep(detail: RunDetail): StepKey | null {
  const rows = detail.summary?.rows ?? [];
  if (revising(detail)) return REVISION_STEPS.find((key) => !rows.some((r) => r.step === `${key}@rev${detail.model!.revision + 1}`))!;
  const last = rows.at(-1)?.step.split('@')[0];
  if (!last) return '0-input';
  // The loop has said why it stopped (summary.loop): no other pass comes, the diagram is drawn.
  if (stepMeta(last)?.loop && detail.summary?.loop) return '8-render';
  if (last === '5-interactions') return '6-characteristics';
  if (last === '6-characteristics') return '7-restructure';
  if (last === '7-restructure') return '5-interactions';
  // After step 0 the clarify phase runs step 1; the build phase reuses it and goes to step 2.
  if (last === '0-input' && rows.some((r) => r.step === '1-clarify')) return '2-workflows';
  const i = STEPS.findIndex((s) => s.key === last);
  return STEPS[i + 1]?.key ?? null;
}

/** Where a step without output stands: the running job is on it, has yet to come to it, or (null) no job will write it. */
export function pendingOf(detail: RunDetail, key: StepKey): 'running' | 'ahead' | null {
  const now = detail.state === 'running' ? nextStep(detail) : null;
  if (now === null) return null;
  if (now === key) return 'running';
  if (revising(detail)) return REVISION_STEPS.indexOf(key) > REVISION_STEPS.indexOf(now) ? 'ahead' : null;
  // The loop is over once the diagram is being drawn: a loop step without output did not run on that revision.
  return now === '8-render' && stepMeta(key)!.loop ? null : 'ahead';
}

export function statusOf(detail: RunDetail, key: StepKey): StepStatus {
  const meta = stepMeta(key)!;
  const running = detail.state === 'running' && nextStep(detail) === key;
  if (key === '9-review') {
    // Nothing to decide until the comment has made its revision.
    if (revising(detail)) return 'running';
    if (detail.reviews.some((r) => r.revision === detail.package?.revision)) return 'done';
    return detail.package?.rendered ? 'waiting' : 'idle';
  }
  const rows = meta.loop ? revisionsOf(detail, key).map((rev) => rowOf(detail, key, rev)!) : [rowOf(detail, key)].filter((r): r is Row => r !== undefined);
  if (rows.some((r) => !r.ok)) return 'failed';
  if (running) return 'running';
  if (rows.length > 0) return key === '1-clarify' && detail.state === 'awaiting_answers' ? 'waiting' : 'done';
  return 'idle';
}

export const STOP_LABEL: Record<string, string> = {
  no_issues: 'no issues left',
  settled: 'every issue settled',
  no_progress: 'step 7 changed nothing more',
  limit: 'all restructure passes used',
  blocked: 'blocking finding',
  reviewer: 'changed by the reviewer',
};

export const totals = (detail: RunDetail) =>
  (detail.summary?.rows ?? []).reduce((t, r) => ({ calls: t.calls + r.calls, ms: t.ms + r.ms, tokens: t.tokens + r.prompt + r.completion }), { calls: 0, ms: 0, tokens: 0 });
