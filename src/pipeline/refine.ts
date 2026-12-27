import { join } from 'node:path';
import type { AnsweredClarification } from '../contracts/clarification.js';
import type { ComponentCandidate } from '../contracts/components.js';
import type { SystemInput } from '../contracts/input.js';
import type { InteractionRecord } from '../contracts/interactions.js';
import type { MappingOutput } from '../contracts/mapping.js';
import type { BaQuestion, RestructuredModel, SettledIssue } from '../contracts/restructure.js';
import type { WorkflowAnalysis } from '../contracts/workflows.js';
import type { ReasoningEffort } from '../llm/config.js';
import { analyseInteractions, type InteractionsResult } from '../steps/5-interactions/step.js';
import { analyseCharacteristics, type CharacteristicsResult } from '../steps/6-characteristics/step.js';
import { collectIssues, restructure, type RestructureResult } from '../steps/7-restructure/step.js';

/** Restructure passes before the model is left pending review with its open issues. */
export const MAX_PASSES = 2;

/**
 * Why the loop stopped (report 4.3.5): no issue left; every issue left was
 * declined or turned into a Solution Architect question (settled); step 7 changed nothing and
 * left issues open (no progress); the pass limit was reached; or a step had a
 * blocking finding. no_issues and settled leave no open issue; settled may
 * leave questions for the Solution Architect.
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
  /** Ids of the issues the latest pass left open (record ids of that revision's steps 4-6). */
  openIssueIds: string[];
  /** Questions for the Solution Architect that the passes raised instead of changing the model, in order. */
  questions: BaQuestion[];
  /** Every step run, in order. */
  runs: StepRun[];
}

export interface RefineOptions {
  /** The Solution Architect's own answers. */
  answered: readonly AnsweredClarification[];
  /** Answers assumed for questions the Solution Architect has not answered (answers.ts); kept apart from the Solution Architect's. */
  assumed?: readonly AnsweredClarification[];
  /** Run directory; step N on revision R writes to `<runDir>/<step>/rev-<R>/`. */
  runDir: string;
  reasoningEffort?: ReasoningEffort;
  useCache?: boolean;
  maxPasses?: number;
  /** Called after each step run, in order (progress for the CLI and the UI). */
  /** Called after every step of the loop, before the next one starts. */
  onRun?: (run: StepRun) => void | Promise<void>;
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
 * Steps 5-6 look at revision 0; while they leave issues, step 7 runs one pass
 * and, when it changed the model, steps 5-6 recheck the new revision. Step 5
 * rechecks the model's relationships instead of stating them again, so their
 * ids survive across revisions. Step 4 does not run again: step 7 maps again
 * what it touched. At most `maxPasses` restructure passes.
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
  let relationships: InteractionRecord[] | undefined;
  let currentMapping = mapping;
  // Decisions that carry over: a later pass sees what earlier passes declined or asked the Solution Architect about.
  const settled: SettledIssue[] = [];
  // What earlier passes changed, in plain words: a later pass must not undo it.
  const earlier: string[] = [];
  const questions: BaQuestion[] = [];
  for (let pass = 0; ; pass++) {
    const r5 = await s.analyseInteractions(input, analysis, { components: current }, currentMapping, {
      ...common,
      artefactDir: dir('5-interactions', revision),
      ...(settled.length === 0 ? {} : { settled: [...settled] }),
      ...(relationships === undefined ? {} : { relationships }),
    });
    await record({ step: '5-interactions', revision, result: r5 });
    const model: RestructuredModel = { revision, components: current, relationships: r5.output.relationships };
    const done = (stopped: StopReason, openIssueIds: string[]): RefineResult => ({ stopped, model, mapping: currentMapping, openIssueIds, questions, runs });
    if (!r5.ok) return done('blocked', []);

    const r6 = await s.analyseCharacteristics(input, analysis, { components: current }, r5.output, { ...common, ...(settled.length === 0 ? {} : { settled: [...settled] }), artefactDir: dir('6-characteristics', revision) });
    await record({ step: '6-characteristics', revision, result: r6 });
    if (!r6.ok) return done('blocked', []);

    const issues = s.collectIssues(model, currentMapping, r5.output, r6.output, settled);
    if (issues.length === 0) return done('no_issues', []);
    if (pass >= maxPasses) return done('limit', issues.map((i) => i.id));

    const r7 = await s.restructure(input, analysis, model, currentMapping, r5.output, r6.output, { ...common, settled: [...settled], earlier: [...earlier], artefactDir: dir('7-restructure', revision) });
    await record({ step: '7-restructure', revision, result: r7 });
    if (!r7.ok) return done('blocked', issues.map((i) => i.id));
    for (const c of r7.output.changes) {
      if (c.kind !== 'decline' && c.kind !== 'ask_ba') continue;
      const issue = issues.find((i) => i.id === c.subjectIds[0]);
      const question = r7.output.questions.find((q) => q.issueId === c.subjectIds[0])?.question ?? null;
      if (issue) settled.push({ issueId: issue.id, source: issue.source, issueText: issue.text, decision: c.kind, reason: c.reason, question });
    }
    earlier.push(...r7.applied);
    // A later pass asks a settled question again on purpose; the Solution Architect sees it once.
    const key = (q: BaQuestion) => q.question.trim().toLowerCase().replace(/\s+/g, ' ');
    for (const q of r7.output.questions) if (!questions.some((earlier) => key(earlier) === key(q))) questions.push(q);
    if (!r7.changed) return done(r7.output.openIssueIds.length === 0 ? 'settled' : 'no_progress', r7.output.openIssueIds);

    revision = r7.output.model.revision;
    current = r7.output.model.components;
    relationships = r7.output.model.relationships;
    currentMapping = r7.output.mapping;
  }
}
