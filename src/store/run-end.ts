import type { RunHandle } from './run-store.js';

// How a run that does not finish is closed. A phase that finishes writes its own end (pipeline/progress.ts: `done` or
// `failed`). One that is stopped, that crashes or that never gets going does not: its summary would say `running` for ever, or
// still be the one of the phase before it. So whoever sees it end writes the end: run-case itself (cli/run-case.ts), the
// server when its child process is over (server/jobs.ts), and a server that starts, for the runs whose process is gone
// (server/run-process.ts).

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
  await run.writeSummary({ ...summary, status, ...(at === null ? {} : { finishedAt: at.toISOString() }), error });
  return true;
}

/**
 * Closes the phase a process was started for, once that process is over. What the process recorded stands when it has an end.
 * When it died before it recorded anything, the run gets a summary that says so, with the rows of the phase before it: without
 * one, a build that dies at once would look as if nobody had asked for it. False when there was nothing to close.
 */
export async function closePhase(run: RunHandle, started: StartedPhase, end: RunEnd): Promise<boolean> {
  const summary = await run.summary();
  if (summary && Date.parse(String(summary.startedAt)) >= Date.parse(started.startedAt)) return closeRun(run, end);
  const before = summary ?? { case: run.caseName, useCache: started.useCache, loop: null, rows: [] };
  await run.writeSummary({ ...before, ...started, status: end.status, finishedAt: (end.at ?? new Date()).toISOString(), error: end.error });
  return true;
}
