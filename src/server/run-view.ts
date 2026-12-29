import { dirname } from 'node:path';
import type { AnsweredClarification } from '../contracts/clarification.js';
import { answerTo, questionKey } from '../pipeline/answers.js';
import { openIssues } from '../pipeline/open-issues.js';
import { readReviews, reviewedPackage } from '../pipeline/review-run.js';
import { revisionsOf } from '../pipeline/revise.js';
import { currentRevision, list, saidUpTo } from '../pipeline/revision-artefacts.js';
import { asItHolds, type RevisionFailed } from '../store/run-end.js';
import { runOf, type ReplyCount, type RunHandle, type RunStore, type Summary } from '../store/run-store.js';
import type { ActiveJob, JobRunner } from './jobs.js';
import { commandOf, isRunning, type CommandOf } from './run-process.js';

// How a stored run is shown: its state, the line it gets in a list, and everything the UI needs
// on one screen. Nothing here writes; the routes in app.ts decide what a request may do.

/**
 * What the UI shows for a run, derived from its summary and the active job:
 * running → awaiting_answers (clarify phase done) → running → done | failed.
 * interrupted: it was stopped, or its summary says running but its process is gone (store/run-end.ts, run-process.ts).
 * A run a comment of the reviewer is carried out on is running again; however that ends, it is then what it was before, or done.
 */
export type RunState = 'running' | 'awaiting_answers' | 'done' | 'failed' | 'interrupted';

export function createRunView(store: RunStore, jobs: JobRunner, command: CommandOf = commandOf) {
  const isActive = (run: RunHandle) => {
    const job = jobs.active();
    return job !== null && job.caseName === run.caseName && job.runId === run.runId;
  };

  /** The summary as it holds: when the process that was carrying out a comment is gone, the run is what it was before (store/run-end.ts). */
  const summaryOf = async (run: RunHandle): Promise<Summary | null> => {
    const summary = await run.summary();
    const { caseName, runId } = run;
    if (summary?.status !== 'running' || summary.revising === undefined || isActive(run) || (await isRunning({ caseName, runId, summary }, command))) return summary;
    return asItHolds(summary, (await run.json('model.json'))?.revision);
  };

  const state = async (run: RunHandle): Promise<RunState> => {
    if (isActive(run)) return 'running';
    const summary = await summaryOf(run);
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
    const [summary, pkg, reviews, runState] = await Promise.all([summaryOf(run), reviewedPackage(run), readReviews(run), state(run)]);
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
    const [line, summary, model, request] = await Promise.all([brief(run), summaryOf(run), run.json('model.json'), run.json('1-clarify/request.json')]);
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

  /** Every non-empty findings.json of the run, labelled by where it is (e.g. 5-interactions/rev-1). Of step 9 only those of a revision the reviewer made. */
  const findings = async (run: RunHandle) => {
    const found = (await run.ending('/findings.json'))
      .filter((a) => a.kind === 'json' && Array.isArray(a.value) && a.value.length > 0)
      .filter((a) => (!a.path.startsWith('9-review/') || /^9-review\/revision-\d+\/findings\.json$/.test(a.path)) && a.path.split('/').length <= 4)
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
   * answers.json, or --answers), which only the input of step 2 keeps. A question of step 1 that a comment of the reviewer has
   * answered since has that answer, after the one of the build when there was one (ADR 0023).
   */
  const answersOf = async (run: RunHandle): Promise<unknown[] | null> => {
    const given = answersWithIssues(await run.json('answers.json')) ?? (await run.json('2-workflows/input.json'))?.answered;
    const revision = await currentRevision(run);
    const said = revision === null ? [] : await saidUpTo(run, revision);
    if (said.length === 0) return Array.isArray(given) ? given : null;
    const before = list(given) as (AnsweredClarification & { issueId?: string })[];
    const since = list((await run.json('1-clarify/output.json'))?.issues).flatMap(({ id, question, requirementIds }) =>
      (typeof question === 'string' && answerTo(question, said) !== null ? [{ issueId: id, question, requirementIds, answer: answerTo(question, [...before, ...said])! }] : []));
    const same = (a: { question: string }) => (b: { question: string }) => questionKey(a.question) === questionKey(b.question);
    return [...before.map((a) => since.find(same(a)) ?? a), ...since.filter((s) => !before.some(same(s)))];
  };

  /** Everything one run screen of the UI reads; `job` is the active job as this user may see it. */
  const detail = async (run: RunHandle, job: ActiveJob | null) => {
    const [line, summary, clarify, answers, model, hasSvg, found, pkg, issuesLeft, reviews, log, revisions] = await Promise.all([
      brief(run), summaryOf(run), run.json('1-clarify/output.json'), answersOf(run), run.json('model.json'),
      run.has('diagram.svg'), findings(run), reviewedPackage(run), openIssues(run), readReviews(run), run.text('console.log'), revisionsOf(run),
    ]);
    // What a job writes over while it carries out a comment is for whoever closes it.
    const { revising: _, ...shown } = summary ?? {};
    const llmReview = model && Number.isInteger(model.revision)
      ? await run.json(`10-llm-review/rev-${model.revision}/output.json`)
      : null;
    return {
      ...line,
      summary: summary === null ? null : shown,
      issues: clarify?.issues ?? [],
      answers,
      model,
      hasSvg,
      findings: found,
      package: pkg,
      openIssues: issuesLeft,
      reviews,
      revisions,
      /** The last comment that did not end in a revision, until there is a new one; the model stayed as it was. */
      revisionFailed: (summary?.revisionFailed as RevisionFailed | undefined) ?? null,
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
