import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AnsweredClarification, ClarificationRecord } from '../contracts/clarification.js';
import type { SystemInput } from '../contracts/input.js';
import { writeArtefact } from '../core/artefacts.js';
import { validateInput } from '../steps/0-input/step.js';
import { clarify } from '../steps/1-clarify/step.js';
import { analyseWorkflows } from '../steps/2-workflows/step.js';
import { identifyComponents } from '../steps/3-components/step.js';
import { mapRequirements } from '../steps/4-mapping/step.js';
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
// Answers for steps 2-7: the Solution Architect's (the file of `answersFile`, else the run's own answers.json
// written by the UI, else cases/<case>/answers.json), and apart from them, for every step 1
// question the Solution Architect left unanswered and that component modelling needs, its recommended option as
// an assumption (answers.ts). Step 1 always runs without answers.
// Steps 5-7 loop (refine.ts): at most 2 restructure passes, each followed by steps 5-6 on the new
// revision. Step 8 draws the latest revision.
//
// Artefacts. A step writes into its scratch directory; after every step the scratch is stored in
// the run (store/scratch.ts) under <step>/... (steps 5-7: <step>/rev-<n>/, n = the revision the
// step looked at). model.json, diagram.puml and diagram.svg sit at the top of the run.

const REASONING_EFFORT = 'low' as const;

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

/** Runs the phase and returns the process exit code: 0 when every step that ran was ok. */
export async function runCase(options: RunCaseOptions, run: RunHandle, scratch: Scratch): Promise<number> {
  const { caseName, phase, useCache } = options;
  const caseFile = (name: string) => fileURLToPath(new URL(`cases/${caseName}/${name}`, options.root));
  const common = { reasoningEffort: REASONING_EFFORT, useCache };
  const progress = new RunProgress(run, scratch, { caseName, phase, useCache, reasoningEffort: REASONING_EFFORT });

  // The build phase keeps the step 1 row the clarify phase wrote in this run.
  const earlier = phase === 'build' ? await run.summary() : null;
  const carried = Array.isArray(earlier?.rows) ? (earlier!.rows as RunProgress['rows']).filter((r) => r.step === '1-clarify') : [];
  await progress.start();

  // Step 0
  const raw: unknown = JSON.parse(readFileSync(caseFile('input.json'), 'utf8'));
  const step0 = validateInput(raw);
  writeArtefact(scratch.dir('0-input'), 'input.json', raw);
  writeArtefact(scratch.dir('0-input'), 'output.json', step0.input ?? null);
  writeArtefact(scratch.dir('0-input'), 'findings.json', step0.findings);
  await progress.add({ step: '0-input', ok: step0.ok, summary: step0.input ? `${step0.input.functional_requirements.length} FR` : '-', findings: step0.findings });
  for (const row of carried) await progress.addRow(row);
  if (!step0.ok || !step0.input) return progress.finish(1);
  const input = step0.input;

  const given = await readAnswers(options, run, caseFile('answers.json'));
  const fromBa = given ? AnsweredClarification.array().parse(given.answers) : [];

  // Step 1: what the platform would ask the Solution Architect before any answer. The build phase reuses the
  // clarify phase's step 1 in the same run instead of asking again. Its issues are kept so that
  // what stays unanswered reaches the model.
  let issues: ClarificationRecord[] = [];
  if (phase !== 'build') {
    const step1 = await clarify(input, { artefactDir: scratch.dir('1-clarify'), ...common });
    issues = step1.issues;
    const questions = step1.issues.filter((i) => i.question !== null);
    await progress.add({ step: '1-clarify', ok: step1.ok, summary: `${step1.issues.length} issues, ${questions.length} questions`, findings: step1.findings, llm: { calls: step1.attempts, usage: step1.usage, latencyMs: step1.latencyMs } });
    for (const i of step1.issues) console.log(`  ${i.id} [${i.kind}/${i.neededBy}] ${i.requirementIds.join(',') || '-'}: ${i.question ?? `(not asked) ${i.summary}`}`);
    if (!step1.ok) return progress.finish(1);
    if (phase === 'clarify') return progress.finish(0);
  } else {
    const asked = await run.json('1-clarify/output.json');
    if (asked) issues = ClarificationRecord.array().parse(asked.issues);
  }
  // A question the Solution Architect left unanswered goes on with its recommended option, as an assumption.
  const { answered, assumedAnswers, assumed } = resolveAnswers(issues, fromBa);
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
    ...common,
    onRun: (stepRun) => progress.add({ step: `${stepRun.step}@rev${stepRun.revision}`, ok: stepRun.result.ok, summary: loopSummary(stepRun), findings: stepRun.result.findings, llm: stepRun.result }),
  });
  await progress.endLoop({ stopped: loop.stopped, revision: loop.model.revision, openIssueIds: loop.openIssueIds });
  console.log(`  loop stopped: ${loop.stopped} at revision ${loop.model.revision}; open issues: ${loop.openIssueIds.join(', ') || '-'}`);
  for (const q of loop.questions) console.log(`  question for the Solution Architect (${q.issueId}): ${q.question}`);

  // Step 8: no LLM.
  const model = toComponentModel(loop.model);
  const open = openQuestions(issues, fromBa, model, loop.questions, assumed);
  console.log(`  open questions for the Solution Architect: ${open.map((q) => (q.assumedAnswer === null ? q.id : `${q.id} (assumed)`)).join(', ') || '-'}`);
  writeArtefact(scratch.root, 'model.json', { revision: loop.model.revision, stopped: loop.stopped, openIssueIds: loop.openIssueIds, questions: loop.questions, openQuestions: open, ...model });
  const step8 = await draw(input, model, open.length, scratch);
  await progress.add({ step: '8-render', ok: step8.ok, summary: `${step8.displayed.componentIds.length} comps, ${step8.displayed.relationshipIds.length} rel drawn`, findings: step8.findings });

  const total = progress.totals();
  console.log(`total: ${total.calls} calls, ${Math.round(total.ms / 1000)} s of LLM time, ${total.tokens} tokens`);
  // A blocked loop still draws its latest revision, but the run is not a success.
  return progress.finish(step8.ok && loop.stopped !== 'blocked' ? 0 : 1);
}

/** The Solution Architect's answers for steps 2-7 and where they came from; null when there are none anywhere. */
async function readAnswers(options: RunCaseOptions, run: RunHandle, caseAnswers: string): Promise<{ from: string; answers: unknown } | null> {
  const fromFile = (file: string) => ({ from: file, answers: JSON.parse(readFileSync(file, 'utf8')).answers as unknown });
  if (options.answersFile !== undefined) return fromFile(options.answersFile);
  if (await run.has('answers.json')) return { from: "the run's answers.json", answers: (await run.json('answers.json'))?.answers };
  return existsSync(caseAnswers) ? fromFile(caseAnswers) : null;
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

/** Step 8 on the final model: its input and findings under 8-render/, the diagram at the top of the run. */
async function draw(input: SystemInput, model: ReturnType<typeof toComponentModel>, openQuestionCount: number, scratch: Scratch) {
  writeArtefact(scratch.dir('8-render'), 'input.json', model);
  const step8 = await renderModel(model, { title: input.title, openQuestions: openQuestionCount });
  writeArtefact(scratch.dir('8-render'), 'findings.json', step8.findings);
  if (step8.puml !== undefined) writeFileSync(join(scratch.root, 'diagram.puml'), step8.puml);
  if (step8.svg !== undefined) writeFileSync(join(scratch.root, 'diagram.svg'), step8.svg);
  return step8;
}
