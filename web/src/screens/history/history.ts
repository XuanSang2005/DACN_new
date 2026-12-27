import type { RunHistory, RunState } from '../../api/types';
import { fmtMs, fmtRun, fmtTime } from '../../pipeline/format';

// What the history screen knows about runs, without React: which filter a run falls under, the
// order they are listed in, and how their times and model are written.

export type Filter = 'all' | 'done' | 'awaiting_answers' | 'running' | 'failed';

/** The filter of each run state; a stopped run counts with the failed ones. */
const FILTER_OF: Record<RunState, Exclude<Filter, 'all'>> = {
  done: 'done',
  awaiting_answers: 'awaiting_answers',
  running: 'running',
  failed: 'failed',
  interrupted: 'failed',
};

export const FILTERS: { id: Filter; text: string }[] = [
  { id: 'all', text: 'All' },
  { id: 'done', text: 'Done' },
  { id: 'awaiting_answers', text: 'Awaiting Solution Architect' },
  { id: 'running', text: 'Running' },
  { id: 'failed', text: 'Failed / stopped' },
];

export const matches = (run: RunHistory, filter: Filter) => filter === 'all' || FILTER_OF[run.state] === filter;

/** How many runs each filter shows. */
export function counts(runs: readonly RunHistory[]): Record<Filter, number> {
  const out: Record<Filter, number> = { all: runs.length, done: 0, awaiting_answers: 0, running: 0, failed: 0 };
  for (const r of runs) out[FILTER_OF[r.state]] += 1;
  return out;
}

/** Newest first: by start time, then by run id (a run id is its start time, or a name). */
export function newestFirst(runs: readonly RunHistory[]): RunHistory[] {
  return [...runs].sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? '') || b.run.localeCompare(a.run));
}

/** When the run started; a run without a recorded start shows its id read as a time, or the id. */
export const started = (run: RunHistory) => fmtTime(run.startedAt) ?? fmtRun(run.run);

/** How long the run took, from its summary; null while it runs or when nothing was recorded. */
export function took(run: RunHistory): string | null {
  if (!run.startedAt || !run.finishedAt) return null;
  const ms = new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime();
  return Number.isFinite(ms) && ms > 0 ? fmtMs(ms) : null;
}

/** `claude-opus-5-5` → `opus-5-5`; other names as they are. */
export const shortModel = (model: string | null) => (model ? model.replace(/^claude-/, '') : null);

/** Whether the LLM was called for this run or earlier replies were used again; null when it needed none yet. */
export const replies = ({ useCache, cost }: RunHistory): string | null =>
  useCache === null ? null : !useCache ? 'new calls' : cost.calls > 0 ? 'some replies reused' : 'replies reused';
