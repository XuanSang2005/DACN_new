import { join } from 'node:path';
import type { AnsweredClarification } from '../contracts/clarification.js';
import type { CharacteristicRecord, CharacteristicsOutput } from '../contracts/characteristics.js';
import type { ComponentCandidate } from '../contracts/components.js';
import type { SystemInput } from '../contracts/input.js';
import type { MappingOutput } from '../contracts/mapping.js';
import type { Finding } from '../contracts/finding.js';
import type { InteractionsOutput } from '../contracts/interactions.js';
import type { BaQuestion, ChangeKind, IssueRecord, RestructuredModel, RestructureOutput, SettledIssue } from '../contracts/restructure.js';
import type { WorkflowAnalysis } from '../contracts/workflows.js';
import type { ReasoningEffort } from '../llm/config.js';
import { analyseInteractions, type InteractionsOptions, type InteractionsResult } from '../steps/5-interactions/step.js';
import { analyseCharacteristics, type CharacteristicsResult, type PreviousCharacteristics } from '../steps/6-characteristics/step.js';
import { collectIssues, restructure, type RestructureResult } from '../steps/7-restructure/step.js';
import { type AskedQuestion, questionKey } from './answers.js';
import { reviewerFolder } from './revision-artefacts.js';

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
  | { step: '7-restructure'; revision: number; result: RestructureResult }
  /** The pass of step 7 on a comment of the reviewer; `revision` is the one it makes. */
  | { step: '9-review'; revision: number; result: RestructureResult };

/** What the passes so far decided, for the passes after them. */
export interface Decided {
  /** A later pass sees what earlier passes declined or asked the Solution Architect about. */
  settled: SettledIssue[];
  /** What earlier passes changed, in plain words: a later pass must not undo it. */
  earlier: string[];
  /** The ids they took out of the model: a later pass must not give one to another record, or what is carried over by id would point at it. */
  retired: string[];
  /** Questions for the Solution Architect that the passes raised instead of changing the model, in order. */
  questions: BaQuestion[];
}

/** A revision with what steps 5-6 said about it. */
export interface Seen {
  model: RestructuredModel;
  mapping: MappingOutput;
  interactions: InteractionsOutput;
  /** Concern ids given out so far (InteractionsResult). */
  concernCount: number;
  characteristics: CharacteristicsOutput;
  /** The components as step 6 last saw them: it proposes boundaries again when an operation has moved since. */
  proposedOn: readonly ComponentCandidate[];
  /** What the reviewer has changed by hand since a model last judged this one, in plain words (ADR 0023). */
  editedSince: readonly string[];
}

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

/** The changes that take their first subject out of the model; the last two are the reviewer's. */
const TAKES_OUT: readonly ChangeKind[] = ['merge_responsibility', 'remove_component', 'drop_relationship', 'merge_component', 'remove_responsibility'];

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

/** `decided` with one more pass: the issues it was given, what came out, and what it changed in plain words. */
export function decidedAfter(decided: Decided, issues: readonly IssueRecord[], { changes, questions }: Pick<RestructureOutput, 'changes' | 'questions'>, applied: readonly string[]): Decided {
  const settled = changes.flatMap((c): SettledIssue[] => {
    if (c.kind !== 'decline' && c.kind !== 'ask_ba') return [];
    const issue = issues.find((i) => i.id === c.subjectIds[0]);
    const question = questions.find((q) => q.issueId === c.subjectIds[0])?.question ?? null;
    // A comment of the reviewer that made a revision was carried out but for a part, which `reason` names. Called declined, it would
    // tell the recheck and the next pass to leave alone all that it asks for.
    return issue && issue.source !== 'reviewer' ? [{ issueId: issue.id, source: issue.source, issueText: issue.text, decision: c.kind, reason: c.reason, question }] : [];
  });
  return {
    settled: [...decided.settled, ...settled],
    earlier: [...decided.earlier, ...applied],
    retired: [...decided.retired, ...changes.filter((c) => TAKES_OUT.includes(c.kind)).map((c) => c.subjectIds[0]!)],
    questions: addQuestions(decided.questions, questions),
  };
}

/** A decision holds until the record is judged again: if it is still open then, it is raised again. */
export const judgedAgain = (settled: readonly SettledIssue[], ids: readonly string[]): SettledIssue[] => settled.map((d) => (ids.includes(d.issueId) ? { ...d, judgedAgain: true } : d));

/** Test seam only. */
export interface RefineSteps {
  analyseInteractions: typeof analyseInteractions;
  analyseCharacteristics: typeof analyseCharacteristics;
  restructure: typeof restructure;
  collectIssues: typeof collectIssues;
}

/** What the recheck of a new revision starts from; nothing on the first analysis. */
interface Recheck {
  five?: Pick<InteractionsOptions, 'relationships' | 'addedRelationshipIds' | 'previous'>;
  six?: PreviousCharacteristics;
}

/**
 * `open`: the issues nobody has answered, also those the pass was not given. `named`: records to judge again as if the
 * changes of the pass claimed to answer them.
 */
function recheckAfter(seen: Seen, { output, applied }: RestructureResult, open: readonly string[], named: readonly string[] = []): Recheck {
  const { relationships } = output.model;
  // One added to a component that the same pass emptied is gone again.
  const left = new Set(relationships.map((r) => r.id));
  const added = output.changes.filter((c) => c.kind === 'add_relationship').map((c) => c.subjectIds[0]!).filter((id) => left.has(id));
  const changes = named.length === 0 ? output.changes : output.changes.map((c) => ({ ...c, issueIds: [...c.issueIds, ...named] }));
  return {
    five: {
      relationships,
      ...(added.length === 0 ? {} : { addedRelationshipIds: added }),
      previous: { output: seen.interactions, concernCount: seen.concernCount, changes, applied: [...seen.editedSince, ...applied] },
    },
    six: { components: seen.proposedOn, output: seen.characteristics, openProposalIds: seen.characteristics.proposals.map((p) => p.id).filter((id) => open.includes(id)) },
  };
}

interface Looked {
  seen: Seen;
  /** With the decisions that ended because step 5 judged the record again. */
  decided: Decided;
  /** What is open, without what earlier passes settled. */
  issues: IssueRecord[];
  /** Step 5 or step 6 had a blocking finding. */
  blocked: boolean;
}

/** The two halves of the loop: steps 5-6 on a revision, and one pass of step 7 on what they said. */
function halves(input: SystemInput, analysis: WorkflowAnalysis, options: RefineOptions, steps: Partial<RefineSteps>) {
  const s: RefineSteps = { analyseInteractions, analyseCharacteristics, restructure, collectIssues, ...steps };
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

  async function look(at: { revision: number; components: ComponentCandidate[]; mapping: MappingOutput }, decided: Decided, { five = {}, six }: Recheck): Promise<Looked> {
    const { revision, components, mapping } = at;
    const r5 = await s.analyseInteractions(input, analysis, { components }, mapping, {
      ...common,
      artefactDir: dir('5-interactions', revision),
      ...(decided.settled.length === 0 ? {} : { settled: [...decided.settled] }),
      ...five,
    });
    await record({ step: '5-interactions', revision, result: r5 });
    const settled = judgedAgain(decided.settled, r5.judgedIds);
    const model: RestructuredModel = { revision, components, relationships: r5.output.relationships };
    const looked = (characteristics: CharacteristicsOutput, step6: CharacteristicsOutput, blocked: boolean): Looked => ({
      seen: { model, mapping, interactions: r5.output, concernCount: r5.concernCount, characteristics, proposedOn: components, editedSince: [] },
      decided: { ...decided, settled }, issues: s.collectIssues(analysis, model, mapping, r5.output, step6, settled), blocked,
    });
    if (!r5.ok) {
      // Step 6 has not looked at this revision: its open proposals are those the last pass left.
      const proposals = six?.output.proposals.filter((p) => six.openProposalIds.includes(p.id)) ?? [];
      return looked(six?.output ?? { characteristics: [], proposals: [] }, { characteristics: [], proposals }, true);
    }

    const r6 = await s.analyseCharacteristics(input, analysis, { components }, r5.output, {
      ...common,
      ...(options.unanswered === undefined || options.unanswered.length === 0 ? {} : { unanswered: options.unanswered }),
      ...(settled.length === 0 ? {} : { settled: [...settled] }),
      ...(six === undefined ? {} : { previous: six }),
      artefactDir: dir('6-characteristics', revision),
    });
    await record({ step: '6-characteristics', revision, result: r6 });
    return looked(r6.output, r6.output, !r6.ok);
  }

  /** `named`: given on a comment of the reviewer, what it names. Then `issues` is all the pass is given, and it goes to the folder of the revision it makes. */
  async function pass({ model, mapping, interactions, characteristics }: Seen, issues: readonly IssueRecord[], decided: Decided, named?: readonly string[]): Promise<{ result: RestructureResult; decided: Decided }> {
    const { settled, earlier, retired } = decided;
    const next = model.revision + 1;
    const result = await s.restructure(input, analysis, model, mapping, interactions, characteristics, {
      ...common, settled: [...settled], earlier: [...earlier], retired: [...retired],
      ...(named !== undefined ? { issues, named, artefactDir: join(options.runDir, reviewerFolder(next)) } : { artefactDir: dir('7-restructure', model.revision) }),
    });
    await record(named !== undefined ? { step: '9-review', revision: next, result } : { step: '7-restructure', revision: model.revision, result });
    return { result, decided: result.ok ? decidedAfter(decided, issues, result.output, result.applied) : decided };
  }

  return { s, runs, look, pass };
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
  const { s, runs, look, pass } = halves(input, analysis, options, steps);
  const maxPasses = options.maxPasses ?? MAX_PASSES;
  let at = { revision: 0, components: [...components], mapping };
  let decided: Decided = { settled: [], earlier: [], retired: [], questions: [] };
  let recheck: Recheck = {};
  for (let n = 0; ; n++) {
    const looked = await look(at, decided, recheck);
    const { model, mapping, interactions, characteristics } = looked.seen;
    const done = (stopped: StopReason, openIssueIds: string[], { questions } = looked.decided): RefineResult => ({ stopped, model, mapping, openIssueIds, questions, characteristics: characteristics.characteristics, runs });
    const open = looked.issues.map((i) => i.id);
    if (looked.blocked) return done('blocked', open);
    // What an earlier pass settled is not raised again, but it is still there, a declined concern or cycle: that is not "no issue left".
    if (open.length === 0) return done(s.collectIssues(analysis, model, mapping, interactions, characteristics).length === 0 ? 'no_issues' : 'settled', []);
    if (n >= maxPasses) return done('limit', open);

    const passed = await pass(looked.seen, looked.issues, looked.decided);
    const { result } = passed;
    if (!result.ok) return done('blocked', open);
    const { openIssueIds } = result.output;
    if (!result.changed) return done(openIssueIds.length === 0 ? 'settled' : 'no_progress', openIssueIds, passed.decided);
    decided = passed.decided;
    recheck = recheckAfter(looked.seen, result, openIssueIds);
    at = { ...result.output.model, mapping: result.output.mapping };
  }
}

// ------------------------------------------------------------------ a comment of the reviewer (ADR 0023)

/** What came of a comment; `runs`: every step run, in order. */
export type Commented = { runs: StepRun[] } & (
  | { made: true; seen: Seen; openIssueIds: string[]; decided: Decided; pass: RestructureResult }
  /** `why`: in words for the reviewer. `answered`: by what the model said, not because it did not answer; the same call would say the same again. */
  | { made: false; why: string; answered: boolean }
);

/** A step that had a blocking finding: the provider gave no answer, or one that nobody can read. */
function noAnswer(step: number, findings: readonly Finding[]): { made: false; why: string; answered: boolean } {
  const blocking = findings.find((f) => f.severity === 'blocking');
  return { made: false, why: `Step ${step} got no usable answer: ${blocking?.message ?? 'it did not say why.'}`, answered: blocking !== undefined && !blocking.ruleId.startsWith('LLM-') };
}

/** Why a pass on a comment that changed nothing did not: what the model said, or what was wrong with its answer. */
function notCarriedOut({ output: { changes, questions }, findings }: RestructureResult): string {
  const said = changes.flatMap((c) => (c.kind === 'decline' ? [`The comment was not carried out: ${c.reason}`]
    : c.kind === 'ask_ba' ? [`The comment cannot be carried out before this is answered: ${questions.find((q) => q.issueId === c.subjectIds[0])?.question ?? ''} (${c.reason})`] : []));
  if (said.length > 0) return [...new Set(said)].join(' ');
  const dropped = findings.find((f) => f.path.startsWith('/') && f.path !== '/declined');
  return `The answer to the comment changed nothing${dropped === undefined ? '.' : `: ${dropped.message}`}`;
}

/**
 * One pass of step 7 on a comment of the reviewer, on the revision they looked at, and the recheck of what it touched, as in the
 * loop. No further pass: what is open then is for the reviewer. A comment that changes nothing, or a step without an answer,
 * makes no revision.
 */
export async function refineOnComment(
  input: SystemInput,
  analysis: WorkflowAnalysis,
  start: Seen & { openIssueIds: readonly string[] },
  decided: Decided,
  /** `names`: the records the comment speaks of. The mappings and scenarios among them are judged again, and the concerns. */
  comment: { issue: IssueRecord; names: readonly string[] },
  options: RefineOptions,
  steps: Partial<RefineSteps> = {},
): Promise<Commented> {
  const { runs, look, pass } = halves(input, analysis, options, steps);
  const { result, decided: after } = await pass(start, [comment.issue], decided, comment.names);
  if (!result.ok) return { runs, ...noAnswer(7, result.findings) };
  if (!result.changed) return { runs, made: false, why: notCarriedOut(result), answered: true };
  const looked = await look({ ...result.output.model, mapping: result.output.mapping }, after, recheckAfter(start, result, start.openIssueIds, comment.names));
  if (looked.blocked) {
    const last = runs.at(-1)!;
    return { runs, ...noAnswer(last.step === '6-characteristics' ? 6 : 5, last.result.findings) };
  }
  return { runs, made: true, seen: looked.seen, openIssueIds: looked.issues.map((i) => i.id), decided: looked.decided, pass: result };
}
