import type { RunHandle, Summary } from './run-store.js';

// How a run that does not finish is closed. A phase that finishes writes its own end (pipeline/progress.ts: `done` or
// `failed`). One that is stopped, that crashes or that never gets going does not: its summary would say `running` for ever, or
// still be the one of the phase before it. So whoever sees it end writes the end: run-case itself (cli/run-case.ts), the
// server when its child process is over (server/jobs.ts), and a server that starts, for the runs whose process is gone
// (server/run-process.ts).
//
// A comment of the reviewer is carried out on a run that is finished (phase `revise`, ADR 0023). While that job goes, the summary
// keeps the one it writes over (`revising`), and whoever closes it puts that one back with `revisionFailed`: the run is
// then what it was before, whatever happened to the job.

export interface RunEnd {
  /** `stopped`: somebody stopped it, or it was cut off. `failed`: it ended on an error. */
  status: 'stopped' | 'failed';
  /** One line for the screen: the error, or that it was stopped. */
  error: string;
  /** When it ended, now by default; null when nobody saw it end. */
  at?: Date | null;
}

/** The phase a process was started for, as the server that started it knows it. */
export interface StartedPhase {
  phase: string;
  /** null when the process could not be started. */
  pid: number | null;
  startedAt: string;
  useCache: boolean;
}

export const STOPPED = 'The run was stopped.';
/** Why a run that says `running` was closed, or is shown as ended, when its process is no longer there. */
export const GONE = 'Its process is gone: it was killed, or the computer or the server went down.';

/** In the summary of a run while a comment of the reviewer is carried out on it. */
interface Revising {
  /** The revision the job makes. */
  revision: number;
  /** When the comment was sent. */
  askedAt: string;
  before: Summary;
}
/** What the reviewer is told of the last comment that made no revision. */
export interface RevisionFailed {
  revision: number;
  error: string;
  at: string;
}

const revisingOf = (summary: Summary | null): Revising | null => (summary?.status === 'running' && typeof summary.revising === 'object' ? (summary.revising as Revising | null) : null);

/** The summary of a run from the moment a comment on it is accepted. The job adds its rows and its process number. */
export function revisingSummary(before: Summary, revision: number, askedAt: string): Summary {
  const { revisionFailed: _, ...kept } = before;
  const { finishedAt: _finished, error: _error, ...shown } = kept;
  return { ...shown, phase: 'revise', status: 'running', pid: null, revising: { revision, askedAt, before: kept } satisfies Revising };
}

/** The summary of a run once the reviewer has a new revision of it: a build that had failed has a result now. */
export const revisedSummary = (before: Summary, rows: unknown[]): Summary => ({ ...before, status: 'done', rows, error: undefined, revisionFailed: undefined });

/** What `revising` leaves behind when its job is over without having said so. `model`: the revision the run is at. */
function afterRevising(summary: Summary, { revision, askedAt, before }: Revising, { error, at }: Pick<RunEnd, 'error' | 'at'>, model: unknown): Summary {
  // The revision was stored; only the last line of the job is missing.
  if (model === revision) return revisedSummary(before, Array.isArray(summary.rows) ? summary.rows : []);
  const failed: RevisionFailed = { revision, error: error === STOPPED ? 'It was stopped.' : error, at: at?.toISOString() ?? askedAt };
  return { ...before, revisionFailed: failed };
}

/** The summary of a run whose process is known to be gone, as a reader should see it before anybody has closed it. */
export function asItHolds(summary: Summary, model: unknown): Summary {
  const revising = revisingOf(summary);
  return revising === null ? summary : afterRevising(summary, revising, { error: GONE, at: null }, model);
}

const MAX_LINE = 300;
/** A message as one line that fits the screen. */
export function oneLine(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line;
}

/** An error as the line a run's summary keeps: `TypeError: x is not a function`. */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return oneLine(String(error));
  const message = error.message || (error instanceof AggregateError ? error.errors.map((e: Error) => e.message).join('; ') : '');
  return oneLine(`${error.name}: ${message}`);
}

/** Closes a run whose summary says `running`. False when there was nothing to close: it has its end, or never started. */
export async function closeRun(run: RunHandle, { status, error, at = new Date() }: RunEnd): Promise<boolean> {
  const summary = await run.summary();
  if (summary?.status !== 'running') return false;
  const revising = revisingOf(summary);
  if (revising !== null) {
    await run.writeSummary(afterRevising(summary, revising, { error, at }, (await run.json('model.json'))?.revision));
    return true;
  }
  await run.writeSummary({ ...summary, status, ...(at === null ? {} : { finishedAt: at.toISOString() }), error });
  return true;
}

/**
 * Closes the phase a process was started for, once that process is over. What the process recorded stands when it has an end.
 * When it died before it recorded anything, the run gets a summary that says so, with the rows of the phase before it: without
 * one, a build that dies at once would look as if nobody had asked for it. False when there was nothing to close.
 */
export async function closePhase(run: RunHandle, started: StartedPhase, end: RunEnd): Promise<boolean> {
  // Marked as running before its process was started (revisingSummary), so what the summary says is enough.
  if (started.phase === 'revise') return closeRun(run, end);
  const summary = await run.summary();
  if (summary && Date.parse(String(summary.startedAt)) >= Date.parse(started.startedAt)) return closeRun(run, end);
  const before = summary ?? { case: run.caseName, useCache: started.useCache, loop: null, rows: [] };
  await run.writeSummary({ ...before, ...started, status: end.status, finishedAt: (end.at ?? new Date()).toISOString(), error: end.error });
  return true;
}
