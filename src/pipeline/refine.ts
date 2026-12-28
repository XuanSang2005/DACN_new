import { join } from 'node:path';
import type { AnsweredClarification } from '../contracts/clarification.js';
import type { CharacteristicRecord, CharacteristicsOutput } from '../contracts/characteristics.js';
import type { ComponentCandidate } from '../contracts/components.js';
import type { SystemInput } from '../contracts/input.js';
import type { MappingOutput } from '../contracts/mapping.js';
import type { BaQuestion, ChangeKind, RestructuredModel, SettledIssue } from '../contracts/restructure.js';
import type { WorkflowAnalysis } from '../contracts/workflows.js';
import type { ReasoningEffort } from '../llm/config.js';
import { analyseInteractions, type InteractionsOptions, type InteractionsResult } from '../steps/5-interactions/step.js';
import { analyseCharacteristics, type CharacteristicsResult, type PreviousCharacteristics } from '../steps/6-characteristics/step.js';
import { collectIssues, restructure, type RestructureResult } from '../steps/7-restructure/step.js';
import { type AskedQuestion, questionKey } from './answers.js';

/**
 * Restructure passes before the model is left pending review with its open issues. More passes alone do not end the loop
 * (ADR 0015): what lets it end is that a recheck judges only what the pass before it touched (ADR 0018).
 */
export const MAX_PASSES = 3;

/**
 * Why the loop stopped (report 4.3.5): no issue left; every issue left was
 * declined or turned into a Solution Architect question (settled), by the last pass or an
 * earlier one; step 7 changed nothing and left issues open (no progress); the pass limit
 * was reached; or a step had a blocking finding. no_issues and settled leave no open
 * issue; settled may leave questions for the Solution Architect.
 */
export type StopReason = 'no_issues' | 'settled' | 'no_progress' | 'limit' | 'blocked';

export type StepRun =
  | { step: '5-interactions'; revision: number; result: InteractionsResult }
  | { step: '6-characteristics'; revision: number; result: CharacteristicsResult }
  | { step: '7-restructure'; revision: number; result: RestructureResult };

export interface RefineResult {
  stopped: StopReason;
  /** The latest model: revision 0 is steps 3 and 5, each pass that changed something adds 1. */
  model: RestructuredModel;
  /** The mapping of `model`. */
  mapping: MappingOutput;
  /** Ids of the issues the latest pass left open: record ids of that revision's steps 4-6, and CY<n> for the dependency cycles of `model`. */
  openIssueIds: string[];
  /** Questions for the Solution Architect that the passes raised instead of changing the model, in order. */
  questions: BaQuestion[];
  /** The characteristics of the last step 6 run: some still ask the Solution Architect for a goal or a condition. */
  characteristics: CharacteristicRecord[];
  /** Every step run, in order. */
  runs: StepRun[];
}

export interface RefineOptions {
  /** The Solution Architect's own answers. */
  answered: readonly AnsweredClarification[];
  /** Answers assumed for questions the Solution Architect has not answered (answers.ts); kept apart from the Solution Architect's. */
  assumed?: readonly AnsweredClarification[];
  /** Questions of step 1 the steps get no answer to (answers.ts), so that step 6 does not ask them again. */
  unanswered?: readonly AskedQuestion[];
  /** Run directory; step N on revision R writes to `<runDir>/<step>/rev-<R>/`. */
  runDir: string;
  reasoningEffort?: ReasoningEffort;
  useCache?: boolean;
  maxPasses?: number;
  /** Called after every step of the loop, before the next one starts (progress for the CLI and the UI). */
  onRun?: (run: StepRun) => void | Promise<void>;
}

/** The changes that take their first subject out of the model. */
const TAKES_OUT: readonly ChangeKind[] = ['merge_responsibility', 'remove_component', 'drop_relationship'];

/**
 * The questions raised so far with those of one more pass. The same text is one question for the Solution Architect, whether two
 * issues of a pass need it or a later pass asks it again on purpose; it is then about everything those issues are about.
 */
export function addQuestions(questions: readonly BaQuestion[], asked: readonly BaQuestion[]): BaQuestion[] {
  const both = (a: readonly string[] = [], b: readonly string[] = []) => [...new Set([...a, ...b])];
  const byText = new Map(questions.map((q) => [questionKey(q.question), q]));
  for (const q of asked) {
    const key = questionKey(q.question);
    const same = byText.get(key);
    byText.set(key, same === undefined ? q : { ...same, componentIds: both(same.componentIds, q.componentIds), requirementIds: both(same.requirementIds, q.requirementIds) });
  }
  return [...byText.values()];
}

/** Test seam only. */
export interface RefineSteps {
  analyseInteractions: typeof analyseInteractions;
  analyseCharacteristics: typeof analyseCharacteristics;
  restructure: typeof restructure;
  collectIssues: typeof collectIssues;
}

/**
 * Steps 5-7 and the loop back from 7 to 5-6 (report 4.3.4-4.3.5, Figure 4.3).
 * Steps 5-6 look at revision 0; while they leave issues, or the model has a
 * dependency cycle no pass settled, step 7 runs one pass and, when it changed
 * the model, steps 5-6 recheck the new revision. Step 5 keeps the relationships
 * and judges the mode of those the pass added, which step 7 cannot give
 * (ADR 0005); it judges again only the scenarios and concerns the pass touched
 * and carries the others over (ADR 0018). Step 6 keeps its characteristics and
 * asks for proposals again only when an operation moved (ADR 0012). So the ids
 * of all these survive across revisions. Step 4 does not run again: step 7 maps
 * again what it touched. At most `maxPasses` restructure passes.
 */
export async function refine(
  input: SystemInput,
  analysis: WorkflowAnalysis,
  components: readonly ComponentCandidate[],
  mapping: MappingOutput,
  options: RefineOptions,
  steps: Partial<RefineSteps> = {},
): Promise<RefineResult> {
  const s: RefineSteps = { analyseInteractions, analyseCharacteristics, restructure, collectIssues, ...steps };
  const maxPasses = options.maxPasses ?? MAX_PASSES;
  const common = {
    answered: options.answered,
    assumed: options.assumed ?? [],
    ...(options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort }),
    ...(options.useCache === undefined ? {} : { useCache: options.useCache }),
  };
  const dir = (step: string, revision: number) => join(options.runDir, step, `rev-${revision}`);
  const runs: StepRun[] = [];
  const record = async (run: StepRun) => {
    runs.push(run);
    await options.onRun?.(run);
  };

  let revision = 0;
  let current: ComponentCandidate[] = [...components];
  let currentMapping = mapping;
  // What the recheck of step 5 starts from; nothing on the first analysis.
  let recheck5: Pick<InteractionsOptions, 'relationships' | 'addedRelationshipIds' | 'previous'> = {};
  let previous6: PreviousCharacteristics | undefined;
  // Decisions that carry over: a later pass sees what earlier passes declined or asked the Solution Architect about.
  let settled: SettledIssue[] = [];
  // What earlier passes changed, in plain words: a later pass must not undo it.
  const earlier: string[] = [];
  // The ids they took out of the model: a later pass must not give one to another record, or what is carried over by id would point at it.
  const retired: string[] = [];
  let questions: BaQuestion[] = [];
  let characteristics: CharacteristicRecord[] = [];
  for (let pass = 0; ; pass++) {
    const r5 = await s.analyseInteractions(input, analysis, { components: current }, currentMapping, {
      ...common,
      artefactDir: dir('5-interactions', revision),
      ...(settled.length === 0 ? {} : { settled: [...settled] }),
      ...recheck5,
    });
    await record({ step: '5-interactions', revision, result: r5 });
    // A decision holds until the record is judged again: if it is still open then, it is raised again.
    settled = settled.map((d) => (r5.judgedIds.includes(d.issueId) ? { ...d, judgedAgain: true } : d));
    const model: RestructuredModel = { revision, components: current, relationships: r5.output.relationships };
    const done = (stopped: StopReason, openIssueIds: string[]): RefineResult => ({ stopped, model, mapping: currentMapping, openIssueIds, questions, characteristics, runs });
    const issuesWith = (step6: CharacteristicsOutput) => s.collectIssues(analysis, model, currentMapping, r5.output, step6, settled);
    if (!r5.ok) {
      // Step 6 has not looked at this revision: its open proposals are those the last pass left.
      const proposals = previous6?.output.proposals.filter((p) => previous6!.openProposalIds.includes(p.id)) ?? [];
      return done('blocked', issuesWith({ characteristics: [], proposals }).map((i) => i.id));
    }

    const r6 = await s.analyseCharacteristics(input, analysis, { components: current }, r5.output, {
      ...common,
      ...(options.unanswered === undefined || options.unanswered.length === 0 ? {} : { unanswered: options.unanswered }),
      ...(settled.length === 0 ? {} : { settled: [...settled] }),
      ...(previous6 === undefined ? {} : { previous: previous6 }),
      artefactDir: dir('6-characteristics', revision),
    });
    await record({ step: '6-characteristics', revision, result: r6 });
    characteristics = r6.output.characteristics;
    const issues = issuesWith(r6.output);
    if (!r6.ok) return done('blocked', issues.map((i) => i.id));
    // What an earlier pass settled is not raised again, but it is still there, a declined concern or cycle: that is not "no issue left".
    if (issues.length === 0) return done(s.collectIssues(analysis, model, currentMapping, r5.output, r6.output).length === 0 ? 'no_issues' : 'settled', []);
    if (pass >= maxPasses) return done('limit', issues.map((i) => i.id));

    const r7 = await s.restructure(input, analysis, model, currentMapping, r5.output, r6.output, { ...common, settled: [...settled], earlier: [...earlier], retired: [...retired], artefactDir: dir('7-restructure', revision) });
    await record({ step: '7-restructure', revision, result: r7 });
    if (!r7.ok) return done('blocked', issues.map((i) => i.id));
    for (const c of r7.output.changes) {
      if (c.kind !== 'decline' && c.kind !== 'ask_ba') continue;
      const issue = issues.find((i) => i.id === c.subjectIds[0]);
      const question = r7.output.questions.find((q) => q.issueId === c.subjectIds[0])?.question ?? null;
      if (issue) settled.push({ issueId: issue.id, source: issue.source, issueText: issue.text, decision: c.kind, reason: c.reason, question });
    }
    earlier.push(...r7.applied);
    retired.push(...r7.output.changes.filter((c) => TAKES_OUT.includes(c.kind)).map((c) => c.subjectIds[0]!));
    questions = addQuestions(questions, r7.output.questions);
    if (!r7.changed) return done(r7.output.openIssueIds.length === 0 ? 'settled' : 'no_progress', r7.output.openIssueIds);

    const open = new Set(r7.output.openIssueIds);
    previous6 = { components: current, output: r6.output, openProposalIds: r6.output.proposals.map((p) => p.id).filter((id) => open.has(id)) };
    const { relationships } = r7.output.model;
    // One added to a component that the same pass emptied is gone again.
    const left = new Set(relationships.map((r) => r.id));
    const added = r7.output.changes.filter((c) => c.kind === 'add_relationship').map((c) => c.subjectIds[0]!).filter((id) => left.has(id));
    recheck5 = {
      relationships,
      ...(added.length === 0 ? {} : { addedRelationshipIds: added }),
      previous: { output: r5.output, concernCount: r5.concernCount, changes: r7.output.changes, applied: r7.applied },
    };
    revision = r7.output.model.revision;
    current = r7.output.model.components;
    currentMapping = r7.output.mapping;
  }
}
