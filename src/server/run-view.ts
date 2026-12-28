import { dirname } from 'node:path';
import { openIssues } from '../pipeline/open-issues.js';
import { readReviews, reviewedPackage } from '../pipeline/review-run.js';
import { runOf, type ReplyCount, type RunHandle, type RunStore } from '../store/run-store.js';
import type { ActiveJob, JobRunner } from './jobs.js';
import { commandOf, isRunning, type CommandOf } from './run-process.js';

// How a stored run is shown: its state, the line it gets in a list, and everything the UI needs
// on one screen. Nothing here writes; the routes in app.ts decide what a request may do.

/**
 * What the UI shows for a run, derived from its summary and the active job:
 * running → awaiting_answers (clarify phase done) → running → done | failed.
 * interrupted: it was stopped, or its summary says running but its process is gone (store/run-end.ts, run-process.ts).
 */
export type RunState = 'running' | 'awaiting_answers' | 'done' | 'failed' | 'interrupted';

export function createRunView(store: RunStore, jobs: JobRunner, command: CommandOf = commandOf) {
  const isActive = (run: RunHandle) => {
    const job = jobs.active();
    return job !== null && job.caseName === run.caseName && job.runId === run.runId;
  };

  const state = async (run: RunHandle): Promise<RunState> => {
    if (isActive(run)) return 'running';
    const summary = await run.summary();
    // Runs made by the CLI before the summary had a status: judged by what they left.
    if (!summary?.status) return (await run.has('diagram.svg')) ? 'done' : 'failed';
    // A run-case the server did not start (CLI), or one that outlived the server that did, runs while its process does.
    if (summary.status === 'running') return (await isRunning({ caseName: run.caseName, runId: run.runId, summary }, command)) ? 'running' : 'interrupted';
    if (summary.status === 'failed') return 'failed';
    if (summary.status === 'stopped') return 'interrupted';
    return summary.phase === 'clarify' ? 'awaiting_answers' : 'done';
  };

  /** The line of a run in the list of a case. */
  const brief = async (run: RunHandle) => {
    const [summary, pkg, reviews, runState] = await Promise.all([run.summary(), reviewedPackage(run), readReviews(run), state(run)]);
    const latest = pkg ? reviews.filter((v) => v.revision === pkg.revision).at(-1) ?? null : null;
    return {
      run: run.runId,
      state: runState,
      phase: summary?.phase ?? 'all',
      startedAt: summary?.startedAt ?? null,
      revision: pkg?.revision ?? null,
      stopped: pkg?.stopped ?? null,
      decision: latest?.decision ?? null,
    };
  };

  /**
   * The line of a run on the history screen: its list line, when it ended, what it cost, which
   * model it called and what it produced. Heavier than `brief` (two more artefacts per run), so
   * only the history route reads it. `replies`: its count of RunStore.countReplies.
   */
  const history = async (run: RunHandle, replies: ReplyCount = { stored: 0, reused: 0 }) => {
    const [line, summary, model, request] = await Promise.all([brief(run), run.summary(), run.json('model.json'), run.json('1-clarify/request.json')]);
    const rows: Record<string, unknown>[] = Array.isArray(summary?.rows) ? summary.rows : [];
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    // That a run may reuse replies does not say that it did, and its rows count a replayed call like a new one: the stored replies
    // say it. A run that only replayed cost nothing; what a mixed one spent cannot be told apart, so all of it is counted.
    const cost = replies.stored > 0 && replies.reused === replies.stored ? [] : rows;
    const open: Record<string, unknown>[] = Array.isArray(model?.openQuestions) ? model.openQuestions : [];
    const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);
    return {
      ...line,
      finishedAt: typeof summary?.finishedAt === 'string' ? summary.finishedAt : null,
      /** Whether replies were reused: true when some were, false when every call was new, null when none was needed yet. */
      useCache: replies.stored === 0 ? null : replies.reused > 0,
      llmModel: typeof request?.body?.model === 'string' ? request.body.model : null,
      cost: {
        calls: cost.reduce((n, r) => n + num(r.calls), 0),
        tokens: cost.reduce((n, r) => n + num(r.prompt) + num(r.completion), 0),
        ms: cost.reduce((n, r) => n + num(r.ms), 0),
      },
      result: model
        ? {
            components: count(model.components),
            relationships: count(model.relationships),
            openQuestions: open.length,
            assumed: open.filter((q) => typeof q.assumedAnswer === 'string').length,
          }
        : null,
    };
  };

  /** Every non-empty findings.json of the run, labelled by where it is (e.g. 5-interactions/rev-1). Step 9's are left out. */
  const findings = async (run: RunHandle) => {
    const found = (await run.ending('/findings.json'))
      .filter((a) => a.kind === 'json' && Array.isArray(a.value) && a.value.length > 0)
      .filter((a) => !a.path.startsWith('9-review/') && a.path.split('/').length <= 4)
      .map((a) => ({ step: dirname(a.path), findings: a.value as unknown[] }));
    return found.sort((a, b) => a.step.localeCompare(b.step, 'en', { numeric: true }));
  };

  /** The answers of answers.json, each with the issue it answers when the file says (`issueIds`, written since 2026-12-07). */
  const answersWithIssues = (file: any): unknown[] | null => {
    if (!Array.isArray(file?.answers)) return null;
    const ids: unknown[] = Array.isArray(file.issueIds) ? file.issueIds : [];
    return file.answers.map((a: unknown, i: number) => (typeof ids[i] === 'string' && a && typeof a === 'object' ? { ...a, issueId: ids[i] } : a));
  };

  /**
   * The Solution Architect's answers of a run: those sent in the UI, else those it was given from a file (the case's
   * answers.json, or --answers), which only the input of step 2 keeps.
   */
  const answersOf = async (run: RunHandle): Promise<unknown[] | null> => {
    const sent = answersWithIssues(await run.json('answers.json'));
    if (sent) return sent;
    const given = (await run.json('2-workflows/input.json'))?.answered;
    return Array.isArray(given) ? given : null;
  };

  /** Everything one run screen of the UI reads; `job` is the active job as this user may see it. */
  const detail = async (run: RunHandle, job: ActiveJob | null) => {
    const [line, summary, clarify, answers, model, hasSvg, found, pkg, issuesLeft, reviews, log] = await Promise.all([
      brief(run), run.summary(), run.json('1-clarify/output.json'), answersOf(run), run.json('model.json'),
      run.has('diagram.svg'), findings(run), reviewedPackage(run), openIssues(run), readReviews(run), run.text('console.log'),
    ]);
    const llmReview = model && Number.isInteger(model.revision)
      ? await run.json(`10-llm-review/rev-${model.revision}/output.json`)
      : null;
    return {
      ...line,
      summary,
      issues: clarify?.issues ?? [],
      answers,
      model,
      hasSvg,
      findings: found,
      package: pkg,
      openIssues: issuesLeft,
      reviews,
      llmReview,
      log: (log ?? '').slice(-6000),
      job,
    };
  };

  return {
    of: (caseName: string, runId: string) => runOf(store, caseName, runId),
    state,
    brief,
    history,
    detail,
    /** The run is stored, or it is the job that has just started and has stored nothing yet. */
    exists: async (run: RunHandle) => isActive(run) || (await run.exists()),
    /**
     * A run-case this server did not start that is still going, e.g. "clinic/2026-...". The provider
     * account allows one request at a time, so the UI does not start a job beside it.
     */
    external: async (): Promise<string | null> => {
      for (const r of await store.listRunning()) if (await isRunning(r, command)) return `${r.caseName}/${r.runId}`;
      return null;
    },
  };
}
