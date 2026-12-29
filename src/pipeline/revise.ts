import { rmSync } from 'node:fs';
import type { Finding } from '../contracts/finding.js';
import type { ChangeRecord, RestructureOutput } from '../contracts/restructure.js';
import { writeArtefact } from '../core/artefacts.js';
import { mergedInto } from '../core/patch.js';
import { loadConfigFromProcess } from '../llm/config.js';
import { analyseInteractions } from '../steps/5-interactions/step.js';
import { analyseCharacteristics } from '../steps/6-characteristics/step.js';
import { buildTargetTable } from '../steps/7-restructure/contract.js';
import { collectIssues, rederive } from '../steps/7-restructure/step.js';
import type { renderModel } from '../steps/8-render/step.js';
import { CommentRequest, EditsRequest, type RevisionRequest } from '../steps/9-review/contract.js';
import { notWalked } from '../steps/9-review/rules.js';
import { applyEdits } from '../steps/9-review/step.js';
import { closeRun, revisedSummary, revisingSummary } from '../store/run-end.js';
import type { Artefact, RunHandle, Summary } from '../store/run-store.js';
import { collectArtefacts, Scratch } from '../store/scratch.js';
import { readComment } from './comment.js';
import { drawRevision } from './draw.js';
import { type Row, rowOf, type StepOutcome } from './progress.js';
import { type Decided, judgedAgain, refineOnComment, type RefineSteps, type Seen } from './refine.js';
import { currentRevision, drawingPath, reviewerFolder, revisionSource } from './revision-artefacts.js';
import { afterSaying, followCycles, RevisionRefused, stillSettled, type StoredRevision, storedRevision } from './revision-state.js';
import { DEFAULT_REASONING_EFFORT, loopOutcome } from './run.js';

// The reviewer changes the model of a finished run, which makes its next revision (ADR 0023): by hand, with a list of edits and
// without a model call, or with a comment that one pass of step 7 carries out.
//
// By hand it runs inside the request, under the run's lock. A comment takes minutes, so it is a job like a build: the server
// leaves it in 9-review/comment.json and marks the run (`leaveComment`), then starts run-case --phase revise (`carryOut`).
//
// Artefacts of revision n: 9-review/revision-<n>/{request,output,findings}.json, for a comment also what step 7 was asked and
// answered; 5-interactions/rev-<n>/ and 6-characteristics/rev-<n>/; model.json, diagram.puml and diagram.svg at the top, with
// those of the revision before under revisions/rev-<n-1>/. All of it is stored in one write at the end, so a reader never sees half
// of a revision, and one that is not made costs the run nothing. What a comment that came to nothing asked and answered is
// kept under 9-review/comments/<when it was sent>/, by the paths the revision would have had.

export { CommentRequest as RevisionCommentBody, EditsRequest as RevisionEditsBody, RevisionRefused };

/** The new revision could not be drawn, so it could not be reviewed either: it was not made (HTTP 503). */
export class RevisionNotDrawn extends Error {}

/** Test seams: the LLM steps of a comment, and the renderer. */
export interface ReviseDeps {
  steps?: Partial<RefineSteps>;
  render?: typeof renderModel;
}

const COMMENT = '9-review/comment.json';
/** The last comment the reviewer sent, for the job that carries it out. */
interface LeftComment {
  /**
   * SA1, SA2, ...: one for each comment the model has answered. One it did not answer (an error, a stop) gives its number to the
   * next, so the same comment sent again is the same call, and what was answered before the error is replayed.
   */
  id: string;
  base: number;
  actor: string | null;
  note: string;
  at: string;
  /** It made no revision because of what the model answered. The same call would bring that answer back. */
  answered?: true;
}

const rowsOf = (summary: Summary | null): Row[] => (Array.isArray(summary?.rows) ? (summary.rows as Row[]) : []);

/** What a revision is made of, whoever made it. */
interface Made {
  seen: Seen;
  openIssueIds: string[];
  decided: Decided;
  request: RevisionRequest;
  output: RestructureOutput;
  findings: Finding[];
  /** Its steps before the drawing that the summary of the run does not list yet. */
  outcomes: StepOutcome[];
}

/** Draws the revision into the scratch directory and gives everything the run has to store for it, and the rows of its summary. */
async function finished(run: RunHandle, scratch: Scratch, { input, issues, answers }: StoredRevision, made: Made, render: ReviseDeps['render']): Promise<{ artefacts: Artefact[]; rows: Row[] }> {
  const { seen: { model, characteristics }, openIssueIds, decided: { questions }, request, output, findings, outcomes } = made;
  const folder = scratch.dir(reviewerFolder(model.revision));
  writeArtefact(folder, 'request.json', request);
  writeArtefact(folder, 'output.json', output);
  writeArtefact(folder, 'findings.json', findings);
  const { rendered, outcome } = await drawRevision({ input, issues, fromBa: answers.answered, assumed: answers.assumed, model, stopped: 'reviewer', openIssueIds, questions, characteristics: characteristics.characteristics }, scratch, render);
  if (!rendered.ok || rendered.svg === undefined) throw new RevisionNotDrawn(`The diagram of revision ${model.revision} could not be drawn, so the revision was not made: ${rendered.findings.find((f) => f.severity === 'blocking')?.message ?? 'step 8 did not say why.'}`);
  const before = `revisions/rev-${request.base}`;
  const [old, puml, svg] = await Promise.all([run.json('model.json'), run.text('diagram.puml'), run.text('diagram.svg')]);
  return {
    artefacts: [
      { path: `${before}/model.json`, kind: 'json', value: old },
      ...[['diagram.puml', puml] as const, ['diagram.svg', svg] as const].flatMap(([name, value]): Artefact[] => (value === null ? [] : [{ path: `${before}/${name}`, kind: 'text', value }])),
      ...collectArtefacts(scratch.root),
    ],
    rows: [...rowsOf(await run.summary()).filter((r) => r.step !== '8-render'), ...[...outcomes, outcome].map(rowOf)],
  };
}

// ------------------------------------------------------------------ by hand

export type EditsOutcome =
  | { ok: true; revision: number; changes: ChangeRecord[]; findings: Finding[] }
  /** An edit does not fit the model; nothing was stored. */
  | { ok: false; error: string; findings: Finding[] };

const NOBODY = { callStructured: () => { throw new Error('An edit by hand asks no model.'); } };

/** Makes the next revision from a list of edits. Steps 5 and 6 are carried over by code, which says what nobody has judged again since. */
export async function reviseByHand(run: RunHandle, { base, note, edits, actor }: EditsRequest & { actor: string | null }, now = new Date(), deps: ReviseDeps = {}): Promise<EditsOutcome> {
  const stored = await storedRevision(run, base);
  const { input, analysis, seen, decided, answers } = stored;
  const table = buildTargetTable(input);
  const result = applyEdits(edits, seen.model, seen.mapping.mappings, {
    operations: new Map(analysis.operations.map((o) => [o.id, o.name])), requirementIds: new Set([...table.refs.values()].map((r) => r.requirementId)), retired: decided.retired,
  });
  if (!result.ok) {
    const { findings } = result;
    // A finding on the list as a whole says it all.
    const error = findings[0]!.path === '/edits' ? findings[0]!.message : `${findings.length} of ${edits.length} edits ${findings.length === 1 ? 'does' : 'do'} not fit the model, so nothing was changed.`;
    return { ok: false, error, findings };
  }

  const { model, changes } = result;
  const { revision, components, relationships } = model;
  const mapping = rederive(result.mappings, table, model);
  const scratch = new Scratch(run);
  try {
    const common = { answered: answers.answered, assumed: answers.assumedAnswers };
    const five = await analyseInteractions(input, analysis, { components }, mapping, {
      ...common, relationships, artefactDir: scratch.dir(`5-interactions/rev-${revision}`),
      previous: { output: seen.interactions, concernCount: seen.concernCount, changes, applied: [], byHand: { components: seen.model.components } },
    }, NOBODY);
    const six = await analyseCharacteristics(input, analysis, { components }, five.output, {
      ...common, artefactDir: scratch.dir(`6-characteristics/rev-${revision}`),
      previous: { components: seen.model.components, output: seen.characteristics, openProposalIds: stored.openIssueIds, byHand: true },
    }, NOBODY);
    // A decision of an earlier pass does not hold for what the edits took back.
    const settled = judgedAgain(stillSettled(followCycles(decided.settled, seen.model, model), result.reopened), five.judgedIds);
    // Once for each scenario, until somebody walks through it.
    const said = new Set(seen.interactions.scenarios.filter((s) => s.judgedBeforeEdit).map((s) => s.id));
    const findings = [...result.findings, ...five.output.scenarios.flatMap((s, i) => {
      const open = five.judgedIds.includes(s.id);
      return open || (s.judgedBeforeEdit === true && !said.has(s.id)) ? [notWalked(s, i, open)] : [];
    })];
    const { artefacts, rows } = await finished(run, scratch, stored, {
      seen: { ...seen, model, mapping, interactions: five.output, concernCount: five.concernCount, characteristics: six.output },
      openIssueIds: collectIssues(analysis, model, mapping, five.output, six.output, settled).map((i) => i.id),
      decided: { ...decided, questions: decided.questions.map((q) => (q.componentIds === undefined ? q : { ...q, componentIds: [...new Set(q.componentIds.map(mergedInto(changes)))] })) },
      request: { kind: 'edits', base, actor, note, edits, answers: [], at: now.toISOString() },
      output: { model, mapping, issues: [], changes, openIssueIds: [], questions: [] },
      findings,
      outcomes: [
        { step: `9-review@rev${revision}`, ok: true, summary: `-> rev ${revision}, ${edits.length} edits by hand, ${components.length} comps`, findings },
        loopOutcome({ step: '5-interactions', revision, result: five }), loopOutcome({ step: '6-characteristics', revision, result: six }),
      ],
    }, deps.render);
    const before = (await run.summary()) ?? { case: run.caseName };
    await run.write(artefacts);
    await run.writeSummary(revisedSummary(before, rows));
    return { ok: true, revision, changes, findings };
  } finally {
    scratch.dispose();
  }
}

// ------------------------------------------------------------------ from a comment

/** Whether a comment on `base` can be carried out: throws RevisionRefused when not, before anything is started. */
export const checkComment = async (run: RunHandle, base: number): Promise<void> => void (await storedRevision(run, base));

/** Leaves a comment for the job, and marks the run as being changed: from here on whoever sees the job end puts the run back (store/run-end.ts). */
export async function leaveComment(run: RunHandle, { base, comment, actor }: CommentRequest & { actor: string | null }, now = new Date()): Promise<void> {
  const last = await run.json<LeftComment>(COMMENT);
  // One on an earlier revision has made this one, or the reviewer has gone on without it.
  const free = last !== null && last.answered !== true && last.base === base;
  const number = Number(/^SA(\d+)$/.exec(last?.id ?? '')?.[1] ?? 0) + (free ? 0 : 1);
  const at = now.toISOString();
  await run.writeJson(COMMENT, { id: `SA${number}`, base, actor, note: comment, at } satisfies LeftComment);
  await run.writeSummary(revisingSummary((await run.summary()) ?? { case: run.caseName, status: 'done', rows: [] }, base + 1, at));
}

/** Keeps what a comment that came to nothing asked and answered, out of the way of the revision the next one makes. */
export async function setAside(run: RunHandle, scratch: Scratch): Promise<void> {
  const comment = await run.json<LeftComment>(COMMENT);
  const folder = `9-review/comments/${(comment?.at ?? new Date().toISOString()).replace(/[:.]/g, '-')}/`;
  const artefacts = collectArtefacts(scratch.root, folder);
  if (artefacts.length > 0) await run.write([...artefacts, { path: `${folder}comment.json`, kind: 'json', value: comment }]);
  rmSync(scratch.root, { recursive: true, force: true });
}

/**
 * The job of a comment: makes the revision and returns 0, or says why there is none, puts the run back and returns 1. One that
 * could not begin, and a crash, are for the caller to close (cli/run-case.ts, server/jobs.ts). `onStoring`: called when the revision
 * is complete and is about to be stored, which a stop must not cut in two; it throws when somebody has stopped the job already.
 */
export async function carryOut(run: RunHandle, scratch: Scratch, { useCache, onStoring }: { useCache: boolean; onStoring?: () => void }, deps: ReviseDeps = {}): Promise<number> {
  const summary = await run.summary();
  const comment = await run.json<LeftComment>(COMMENT);
  if (summary?.status !== 'running' || summary.phase !== 'revise' || comment === null) {
    console.error(`Run ${run.caseName}/${run.runId} has no comment waiting to be carried out: send one from the review screen.`);
    return 1;
  }
  // Nothing is recorded before it can begin: whoever started this process then knows that no model was asked (server/jobs.ts), and closes the run.
  let reasoningEffort;
  try {
    reasoningEffort = loadConfigFromProcess().reasoningEffort ?? DEFAULT_REASONING_EFFORT;
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }
  const { id, base, actor, note, at } = comment;
  const stored = await storedRevision(run, base);
  const read = readComment(comment, stored);
  // Every call is given what the comment says as an answer. When no revision comes of it, nothing of this is stored.
  const told = afterSaying(stored, read.answers);

  const { before } = summary.revising as { before: Summary };
  const rows = rowsOf(summary);
  // The number of this process says to a server that starts while it works that the job goes on.
  const say = () => run.writeSummary({ ...summary, pid: process.pid, rows });
  const giveUp = async (why: string) => {
    console.error(why);
    await setAside(run, scratch);
    await closeRun(run, { status: 'failed', error: why });
    return 1;
  };
  await say();
  const { answered, assumedAnswers, unanswered } = told.answers;
  console.log(`comment ${id} on revision ${base}: ${note}`);
  const result = await refineOnComment(told.input, told.analysis, { ...told.seen, openIssueIds: told.openIssueIds }, told.decided, read, {
    runDir: scratch.root, answered, assumed: assumedAnswers, unanswered, reasoningEffort, useCache,
    onRun: async (stepRun) => {
      const outcome = loopOutcome(stepRun);
      rows.push(rowOf(outcome));
      console.log(`  ${outcome.step}: ${outcome.summary}`);
      for (const f of outcome.findings) console.log(`    [${f.severity}] ${f.ruleId} ${f.path}: ${f.message}`);
      await say();
    },
  }, deps.steps);
  if (!result.made) {
    if (result.answered) await run.writeJson(COMMENT, { ...comment, answered: true } satisfies LeftComment);
    return giveUp(result.why);
  }

  let whole;
  try {
    whole = await finished(run, scratch, told, {
      seen: result.seen, openIssueIds: result.openIssueIds, decided: result.decided,
      request: { kind: 'comment', base, actor, note, edits: [], answers: read.answers, at }, output: result.pass.output, findings: result.pass.findings, outcomes: [],
    }, deps.render);
  } catch (error) {
    if (error instanceof RevisionNotDrawn) return giveUp(error.message);
    throw error;
  }
  onStoring?.();
  // The rows first: a job that is killed between the two writes that follow has made the revision, and its rows are then complete (store/run-end.ts).
  rows.splice(0, rows.length, ...whole.rows);
  await say();
  await run.write(whole.artefacts);
  rmSync(scratch.root, { recursive: true, force: true });
  await run.writeSummary(revisedSummary(before, whole.rows));
  console.log(`revision ${base + 1} of ${run.caseName}/${run.runId} stored; open issues: ${result.openIssueIds.join(', ') || '-'}`);
  return 0;
}

// ------------------------------------------------------------------ what the run detail says of its revisions

export interface RevisionInfo {
  revision: number;
  madeBy: 'pipeline' | 'reviewer';
  /** How the reviewer made it; null for one of the pipeline. */
  kind: RevisionRequest['kind'] | null;
  actor: string | null;
  note: string | null;
  at: string | null;
  /** What changed since the revision before; empty for revision 0. */
  changes: ChangeRecord[];
  /** The folder of the output.json that holds its model and mapping; null for revision 0 (steps 3-5). */
  source: string | null;
  hasDiagram: boolean;
}

/** Every revision of the run's model, from 0 to the current one; none when it has no model. */
export async function revisionsOf(run: RunHandle): Promise<RevisionInfo[]> {
  const current = await currentRevision(run);
  if (current === null) return [];
  return Promise.all(Array.from({ length: current + 1 }, async (_, revision): Promise<RevisionInfo> => {
    const source = await revisionSource(run, revision);
    const byReviewer = source === reviewerFolder(revision);
    const [output, request, hasDiagram] = await Promise.all([
      source === null ? null : run.json<Partial<RestructureOutput>>(`${source}/output.json`), byReviewer ? run.json<RevisionRequest>(`${source}/request.json`) : null, run.has(drawingPath(revision, current)),
    ]);
    return {
      revision, madeBy: byReviewer ? 'reviewer' : 'pipeline', kind: request?.kind ?? null, actor: request?.actor ?? null, note: request?.note ?? null, at: request?.at ?? null,
      changes: output?.changes ?? [], source, hasDiagram,
    };
  }));
}
