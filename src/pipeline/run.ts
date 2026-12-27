import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { AnsweredClarification, ClarificationRecord } from '../contracts/clarification.js';
import type { SystemInput } from '../contracts/input.js';
import { writeArtefact } from '../core/artefacts.js';
import { loadConfigFromProcess, type ReasoningEffort } from '../llm/config.js';
import { validateInput } from '../steps/0-input/step.js';
import { clarify } from '../steps/1-clarify/step.js';
import { analyseWorkflows } from '../steps/2-workflows/step.js';
import { identifyComponents } from '../steps/3-components/step.js';
import { mapRequirements } from '../steps/4-mapping/step.js';
import type { Displayed } from '../steps/8-render/rules.js';
import { renderModel } from '../steps/8-render/step.js';
import type { RunHandle } from '../store/run-store.js';
import type { Scratch } from '../store/scratch.js';
import { resolveAnswers } from './answers.js';
import { openQuestions } from './open-questions.js';
import { RunProgress, type Phase } from './progress.js';
import { refine, type StepRun } from './refine.js';
import { toComponentModel } from './to-model.js';

// One run of a case: steps 0-8 chained on live outputs. Every step reads what the previous step
// produced in this run, not the gold fixture. This file is the order of the steps; nothing else is.
//
// Phases. `all`: steps 0-8. `clarify`: steps 0-1 only, so the Solution Architect can answer step 1's questions
// (the UI does this). `build`: steps 0 and 2-8 in the same run, with those answers.
// What a phase cannot start without (the case, the answers, step 1's output for `build`, the LLM settings) is read before
// anything of the run is stored: a run that is refused leaves nothing behind (readStart).
// Answers for steps 2-7: the Solution Architect's (the file of `answersFile`, else the run's own answers.json
// written by the UI, else cases/<case>/answers.json), and apart from them, for every step 1
// question the Solution Architect left unanswered and that component modelling needs, its recommended option as
// an assumption (answers.ts). Step 1 always runs without answers.
// Steps 5-7 loop (refine.ts): at most MAX_PASSES restructure passes, each followed by steps 5-6 on the
// new revision. Step 8 draws the latest revision.
//
// Artefacts. A step writes into its scratch directory; after every step the scratch is stored in
// the run (store/scratch.ts) under <step>/... (steps 5-7: <step>/rev-<n>/, n = the revision the
// step looked at). model.json, diagram.puml and diagram.svg sit at the top of the run.

/** What steps 1-7 use when LLM_REASONING_EFFORT is not set. */
const DEFAULT_REASONING_EFFORT = 'low' as const;

export interface RunCaseOptions {
  caseName: string;
  phase: Phase;
  /** Replay cached LLM responses; every call is new without it. */
  useCache: boolean;
  /** A file of Solution Architect answers that wins over the run's and the case's. */
  answersFile?: string;
  /** The repository root, where cases/ is. */
  root: URL;
}

/** Runs the phase and returns the process exit code: 0 when every step that ran was ok. One that cannot start says why in one line and stores nothing. */
export async function runCase(options: RunCaseOptions, run: RunHandle, scratch: Scratch): Promise<number> {
  let start: Start;
  try {
    start = await readStart(options, run);
  } catch (error) {
    if (!(error instanceof CannotStart)) throw error;
    console.error(error.message);
    return 1;
  }
  const { raw, given, reasoningEffort } = start;
  const { caseName, phase, useCache } = options;
  const common = { reasoningEffort, useCache };
  const progress = new RunProgress(run, scratch, { caseName, phase, useCache, reasoningEffort });

  // The build phase keeps the step 1 row the clarify phase wrote in this run.
  const earlier = phase === 'build' ? await run.summary() : null;
  const carried = Array.isArray(earlier?.rows) ? (earlier!.rows as RunProgress['rows']).filter((r) => r.step === '1-clarify') : [];
  await progress.start();

  // Step 0
  const step0 = validateInput(raw);
  writeArtefact(scratch.dir('0-input'), 'input.json', raw);
  writeArtefact(scratch.dir('0-input'), 'output.json', step0.input ?? null);
  writeArtefact(scratch.dir('0-input'), 'findings.json', step0.findings);
  await progress.add({ step: '0-input', ok: step0.ok, summary: step0.input ? `${step0.input.functional_requirements.length} FR` : '-', findings: step0.findings });
  for (const row of carried) await progress.addRow(row);
  if (!step0.ok || !step0.input) return progress.finish(1);
  const input = step0.input;
  const fromBa = given?.answers ?? [];

  // Step 1: what the platform would ask the Solution Architect before any answer. The build phase reuses the
  // clarify phase's step 1 in the same run instead of asking again. Its issues are kept so that
  // what stays unanswered reaches the model.
  let issues = start.asked;
  if (phase !== 'build') {
    const step1 = await clarify(input, { artefactDir: scratch.dir('1-clarify'), ...common });
    issues = step1.issues;
    const questions = step1.issues.filter((i) => i.question !== null);
    await progress.add({ step: '1-clarify', ok: step1.ok, summary: `${step1.issues.length} issues, ${questions.length} questions`, findings: step1.findings, llm: { calls: step1.attempts, usage: step1.usage, latencyMs: step1.latencyMs } });
    for (const i of step1.issues) console.log(`  ${i.id} [${i.kind}/${i.neededBy}] ${i.requirementIds.join(',') || '-'}: ${i.question ?? `(not asked) ${i.summary}`}`);
    if (!step1.ok) return progress.finish(1);
    if (phase === 'clarify') return progress.finish(0);
  }
  // A question the Solution Architect left unanswered goes on with its recommended option, as an assumption.
  const { answered, assumedAnswers, assumed, unanswered } = resolveAnswers(issues, fromBa);
  const answers = { answered, assumed: assumedAnswers };
  const later = issues.filter((i) => assumed.has(i.id) && i.neededBy === 'later').map((i) => i.id);
  const assumedIds = [...assumed.keys()].filter((id) => !later.includes(id));
  console.log(
    `  answers given to steps 2-7: ${answered.length} from the Solution Architect (${given?.from ?? 'none'}), ${assumedAnswers.length} assumed from the recommended option (${assumedIds.join(', ') || '-'}); assumed but needed only later, not given: ${later.join(', ') || '-'}`,
  );

  // Step 2
  const step2 = await analyseWorkflows(input, { artefactDir: scratch.dir('2-workflows'), ...answers, ...common });
  const a = step2.output;
  await progress.add({ step: '2-workflows', ok: step2.ok, summary: `${a.operations.length} ops, ${a.workflows.length} wf, ${a.data.length} data, ${a.rules.length} rules`, findings: step2.findings, llm: step2 });
  if (!step2.ok || a.operations.length === 0) return progress.finish(1);

  // Step 3
  const step3 = await identifyComponents(input, a, { artefactDir: scratch.dir('3-components'), ...answers, ...common });
  const comps = step3.output.components;
  await progress.add({ step: '3-components', ok: step3.ok, summary: `${comps.length} comps, ${comps.reduce((n, c) => n + c.responsibilities.length, 0)} resp`, findings: step3.findings, llm: step3 });
  if (!step3.ok || comps.length === 0) return progress.finish(1);

  // Step 4
  const step4 = await mapRequirements(input, a, step3.output, { artefactDir: scratch.dir('4-mapping'), ...answers, ...common });
  const c = step4.output.coverage;
  await progress.add({ step: '4-mapping', ok: step4.ok, summary: `${c.mapped}/${c.targets} mapped, AC ${c.criterionCovered}/${c.criterionTargets} covered, ${c.unmapped} unmapped`, findings: step4.findings, llm: step4 });
  if (!step4.ok) return progress.finish(1);

  // Steps 5-7 and the loop back from 7 to 5-6.
  const loop = await refine(input, a, comps, step4.output, {
    runDir: scratch.root,
    ...answers,
    unanswered,
    ...common,
    onRun: (stepRun) => progress.add({ step: `${stepRun.step}@rev${stepRun.revision}`, ok: stepRun.result.ok, summary: loopSummary(stepRun), findings: stepRun.result.findings, llm: stepRun.result }),
  });
  await progress.endLoop({ stopped: loop.stopped, revision: loop.model.revision, openIssueIds: loop.openIssueIds });
  console.log(`  loop stopped: ${loop.stopped} at revision ${loop.model.revision}; open issues: ${loop.openIssueIds.join(', ') || '-'}`);
  for (const q of loop.questions) console.log(`  question for the Solution Architect (${q.issueId}): ${q.question}`);

  // Step 8: no LLM.
  const model = toComponentModel(loop.model);
  const open = openQuestions(issues, fromBa, model, loop.questions, assumed, loop.characteristics);
  console.log(`  open questions for the Solution Architect: ${open.map((q) => (q.assumedAnswer === null ? q.id : `${q.id} (assumed)`)).join(', ') || '-'}`);
  writeArtefact(scratch.root, 'model.json', { revision: loop.model.revision, stopped: loop.stopped, openIssueIds: loop.openIssueIds, questions: loop.questions, openQuestions: open, ...model });
  const step8 = await draw(input, model, { revision: loop.model.revision, openQuestions: open.length }, scratch);
  await progress.add({ step: '8-render', ok: step8.ok, summary: drawnSummary(step8.displayed, model.relationships.length), findings: step8.findings });

  const total = progress.totals();
  console.log(`total: ${total.calls} calls, ${Math.round(total.ms / 1000)} s of LLM time, ${total.tokens} tokens`);
  // A blocked loop still draws its latest revision, but the run is not a success.
  return progress.finish(step8.ok && loop.stopped !== 'blocked' ? 0 : 1);
}

/** Why a phase cannot start, in one line for the person who asked for it. */
class CannotStart extends Error {
  constructor(message: string) {
    // A JSON parser quotes the text around the fault, line breaks included.
    super(message.replace(/\s+/g, ' '));
  }
}

/** What a phase needs before its first step. */
interface Start {
  /** cases/<case>/input.json as it is; step 0 judges it. */
  raw: unknown;
  /** The Solution Architect's answers for steps 2-7 and where they came from; null when there are none anywhere. */
  given: { from: string; answers: AnsweredClarification[] } | null;
  /** Build phase: the issues of step 1 that the clarify phase stored in this run. Empty otherwise: step 1 is about to run. */
  asked: ClarificationRecord[];
  reasoningEffort: ReasoningEffort;
}

async function readStart({ caseName, phase, answersFile, root }: RunCaseOptions, run: RunHandle): Promise<Start> {
  const why = (error: unknown) => (error as Error).message;
  const readJson = (file: string | URL, name: string): unknown => {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      throw new CannotStart(existsSync(file) ? `${name} cannot be read: ${why(error)}` : `${name} does not exist.`);
    }
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new CannotStart(`${name} is not valid JSON: ${why(error)}`);
    }
  };
  const fit = <T>(schema: z.ZodType<T>, value: unknown, name: string, what: string): T => {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    const { path, message } = parsed.error.issues[0]!;
    throw new CannotStart(`${name} does not hold ${what}: ${path.length === 0 ? '' : `${path.join('/')}: `}${message}`);
  };
  const answersOf = (value: unknown, from: string) => ({ from, ...fit(z.object({ answers: AnsweredClarification.array() }), value, from, 'answers') });

  const input = `cases/${caseName}/input.json`;
  if (!existsSync(new URL(input, root))) throw new CannotStart(`There is no case "${caseName}": ${input} does not exist.`);
  const raw = readJson(new URL(input, root), input);

  const caseAnswers = `cases/${caseName}/answers.json`;
  let given: Start['given'] = null;
  if (answersFile !== undefined) given = answersOf(readJson(answersFile, answersFile), answersFile);
  else if (await run.has('answers.json')) given = answersOf(await run.json('answers.json'), "the run's answers.json");
  else if (existsSync(new URL(caseAnswers, root))) given = answersOf(readJson(new URL(caseAnswers, root), caseAnswers), caseAnswers);

  let asked: ClarificationRecord[] = [];
  if (phase === 'build') {
    const output = await run.json('1-clarify/output.json');
    // A step 1 that failed stores an empty list, and its row says so.
    const rows = (await run.summary())?.rows;
    const failed = Array.isArray(rows) && rows.some((r) => r.step === '1-clarify' && r.ok === false);
    if (output === null || failed) throw new CannotStart(`Run ${caseName}/${run.runId} has no finished step 1, so the build would leave out its questions: run it with --phase clarify first.`);
    asked = fit(z.object({ issues: ClarificationRecord.array() }), output, `1-clarify/output.json of run ${caseName}/${run.runId}`, 'the issues of step 1').issues;
  }

  try {
    return { raw, given, asked, reasoningEffort: loadConfigFromProcess().reasoningEffort ?? DEFAULT_REASONING_EFFORT };
  } catch (error) {
    throw new CannotStart(why(error));
  }
}

/** What a step of the loop did, for its row in the progress table. */
function loopSummary(stepRun: StepRun): string {
  if (stepRun.step === '5-interactions') {
    const o = stepRun.result.output;
    return `${o.relationships.length} rel, ${o.scenarios.length} scenarios, ${o.concerns.length} concerns`;
  }
  if (stepRun.step === '6-characteristics') {
    const o = stepRun.result.output;
    return `${o.characteristics.length} needs, ${o.proposals.length} proposals`;
  }
  const o = stepRun.result.output;
  return `-> rev ${o.model.revision}, ${o.changes.length} changes, ${o.issues.length - o.openIssueIds.length}/${o.issues.length} issues answered, ${o.model.components.length} comps`;
}

/**
 * What step 8 drew, for its row in the progress table. A dependency on a component most others need is folded: it is in the
 * model and in the diagram's table, without a line of its own.
 */
export function drawnSummary({ componentIds, relationshipIds, foldedRelationshipIds }: Displayed, relationships: number): string {
  const lines = relationshipIds.length === relationships ? `${relationships} rel drawn` : `${relationshipIds.length} of ${relationships} rel drawn`;
  return `${componentIds.length} comps, ${lines}${foldedRelationshipIds.length === 0 ? '' : `, ${foldedRelationshipIds.length} folded`}`;
}

/** Step 8 on the final model: its input and findings under 8-render/, the diagram at the top of the run. */
async function draw(input: SystemInput, model: ReturnType<typeof toComponentModel>, shown: { revision: number; openQuestions: number }, scratch: Scratch) {
  writeArtefact(scratch.dir('8-render'), 'input.json', model);
  const step8 = await renderModel(model, { title: input.title, ...shown });
  writeArtefact(scratch.dir('8-render'), 'findings.json', step8.findings);
  if (step8.puml !== undefined) writeFileSync(join(scratch.root, 'diagram.puml'), step8.puml);
  if (step8.svg !== undefined) writeFileSync(join(scratch.root, 'diagram.svg'), step8.svg);
  return step8;
}
