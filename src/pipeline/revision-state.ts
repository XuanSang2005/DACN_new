import { z } from 'zod';
import { CharacteristicsOutput } from '../contracts/characteristics.js';
import { AnsweredClarification, ClarificationRecord, OpenQuestion } from '../contracts/clarification.js';
import { ComponentCandidate } from '../contracts/components.js';
import { SystemInput } from '../contracts/input.js';
import { InteractionsOutput } from '../contracts/interactions.js';
import { MappingOutput } from '../contracts/mapping.js';
import { BaQuestion, ChangeRecord, IssueRecord, type RestructuredModel, type SettledIssue } from '../contracts/restructure.js';
import { WorkflowAnalysis } from '../contracts/workflows.js';
import { changeLines } from '../steps/7-restructure/prompt.js';
import { cycleIssues } from '../steps/7-restructure/step.js';
import type { RunHandle } from '../store/run-store.js';
import { answerTo, resolveAnswers, type ResolvedAnswers } from './answers.js';
import { type Decided, decidedAfter, judgedAgain, type Seen } from './refine.js';
import { list, object, passesUpTo, revisionCharacteristics, revisionComponents, revisionInteractions, revisionMapping, strings } from './revision-artefacts.js';

// The current revision of a finished run as a change of the reviewer finds it (ADR 0023): the model, what steps 4-6 said
// about it, and what the passes decided, which the loop had in memory only. That is read back from what every pass stored,
// so that a new pass undoes none of it and no id is given out twice.

/** The run cannot be changed in its present state (HTTP 409). */
export class RevisionRefused extends Error {}

export interface StoredRevision {
  input: SystemInput;
  analysis: WorkflowAnalysis;
  /** Step 1's issues, what the Solution Architect answered before the build, and what the comments that made a revision have said since. */
  issues: ClarificationRecord[];
  given: AnsweredClarification[];
  said: AnsweredClarification[];
  /** What the steps are given of both, and what is assumed instead. */
  answers: ResolvedAnswers;
  seen: Seen;
  openIssueIds: string[];
  openQuestions: OpenQuestion[];
  decided: Decided;
}

/** Refuses a change that starts from another revision than the current one: the reviewer looked at a model that is not there any more. */
async function checkBase(run: RunHandle, base: number): Promise<void> {
  const revision = (await run.json<{ revision?: unknown }>('model.json'))?.revision;
  if (typeof revision !== 'number') throw new RevisionRefused('The run has no component model to change.');
  if (revision !== base) throw new RevisionRefused(`Revision ${base} is not the current component model, revision ${revision} is. Look at that one first.`);
}

/** The value as the contract has it now; `calls` is what a step adds to its output. */
function read<T>(schema: z.ZodType<T>, value: unknown, path: string): T {
  const { calls: _, ...record } = object(value);
  const parsed = schema.safeParse(Array.isArray(value) ? value : record);
  if (parsed.success) return parsed.data;
  throw new RevisionRefused(`This run cannot be changed: ${path} is missing, or it was stored by a version that kept less. Start a new run with its answers instead.`);
}

/**
 * The decisions that still hold: one on an issue that is open on the current revision does not. A concern or a scenario was
 * judged again since, and a pass goes on reading what was decided; of a mapping only the words of its status tell.
 */
export const stillSettled = (settled: readonly SettledIssue[], open: readonly string[]): SettledIssue[] =>
  judgedAgain(settled.filter((d) => d.source !== 'mapping' || !open.includes(d.issueId)), open);

/**
 * A settled cycle is known by the names of its members (ADR 0015), which only the reviewer changes: one whose members are the
 * same components after the edits is still the one that was settled, by the words it has now.
 */
export function followCycles(settled: readonly SettledIssue[], before: RestructuredModel, after: RestructuredModel): SettledIssue[] {
  const [was, is] = [cycleIssues(before), cycleIssues(after)];
  return settled.map((d) => {
    const members = d.source === 'cycle' ? was.find((c) => d.issueText.startsWith(c.opening))?.componentIds.join(' ') : undefined;
    const now = members === undefined ? undefined : is.find((c) => c.componentIds.join(' ') === members);
    return now === undefined ? d : { ...d, issueText: now.issue.text };
  });
}

/** What was left to the Solution Architect is so no longer once they have answered: an issue that is still there is open again. */
const stillAsked = (settled: readonly SettledIssue[], said: readonly AnsweredClarification[]): SettledIssue[] =>
  settled.filter((d) => d.decision !== 'ask_ba' || d.question === null || answerTo(d.question, said) === null);

/** The same revision once the reviewer has said more in a comment. */
export const afterSaying = (stored: StoredRevision, more: readonly AnsweredClarification[]): StoredRevision => {
  const said = [...stored.said, ...more];
  return { ...stored, said, answers: resolveAnswers(stored.issues, stored.given, said), decided: { ...stored.decided, settled: stillAsked(stored.decided.settled, more) } };
};

/** What the reviewer changed by hand, for the passes after it: the note once, then each change in its own words. */
const byHand = (note: string, changes: readonly ChangeRecord[]) => [`the Solution Architect made the changes that follow by hand, saying: "${note}"`, ...changes.map((c) => c.reason)];

export async function storedRevision(run: RunHandle, base: number): Promise<StoredRevision> {
  await checkBase(run, base);
  const revisions = Array.from({ length: base + 1 }, (_, n) => n);
  const [model, input, clarify, given, workflows, mapping, components, said, needs, passes] = await Promise.all([
    run.json('model.json').then(object), run.json('0-input/output.json'), run.json('1-clarify/output.json').then(object), run.json('2-workflows/input.json').then(object),
    run.json('2-workflows/output.json'), revisionMapping(run, base), Promise.all(revisions.map((n) => revisionComponents(run, n))),
    Promise.all(revisions.map((n) => revisionInteractions(run, n))), Promise.all(revisions.map((n) => revisionCharacteristics(run, n))), passesUpTo(run, base),
  ]);
  const analysis = read(WorkflowAnalysis, workflows, '2-workflows/output.json');
  const interactions = read(InteractionsOutput, said[base], `5-interactions/rev-${base}/output.json`);
  // Step 6 has not looked at a revision step 5 blocked: what it said about the one before is what there is.
  const characteristics = [...needs].reverse().find((n) => Array.isArray(n.characteristics));
  const issues = read(ClarificationRecord.array(), clarify.issues, '1-clarify/output.json');
  const byHandOn = new Set(passes.filter((p) => p.request?.kind === 'edits').map((p) => p.on + 1));
  // Not one the reviewer made by hand, nor one step 5 blocked.
  const proposedOn = [...revisions].reverse().find((n) => !byHandOn.has(n) && Array.isArray(needs[n]!.characteristics)) ?? 0;

  let decided: Decided = { settled: [], earlier: [], retired: [], questions: [] };
  let editedSince: string[] = [];
  const comments: AnsweredClarification[] = [];
  for (const { on, source, output, request } of passes) {
    const changes = read(ChangeRecord.array(), output.changes, `${source}/output.json`);
    const at = (revision: number, of: unknown) => ({ revision, ...object(of) }) as RestructuredModel;
    const [before, after] = [at(on, { components: components[on], relationships: said[on]!.relationships ?? [] }), at(on + 1, output.model)];
    const applied = request?.kind === 'edits' ? byHand(request.note, changes) : changeLines(changes, before, after, analysis);
    const answers = request?.answers ?? [];
    comments.push(...answers);
    decided = decidedAfter({ ...decided, settled: stillAsked(decided.settled, answers) }, read(IssueRecord.array(), output.issues, `${source}/output.json`), { changes, questions: read(BaQuestion.array(), output.questions ?? [], `${source}/output.json`) }, applied);
    if (request?.kind === 'edits') decided = { ...decided, settled: followCycles(decided.settled, before, after) };
    editedSince = request?.kind === 'edits' ? [...editedSince, ...applied] : [];
  }
  const openIssueIds = strings(model.openIssueIds);
  const answered = read(AnsweredClarification.array(), given.answered, '2-workflows/input.json');
  return {
    input: read(SystemInput, input, '0-input/output.json'), analysis, issues, given: answered, said: comments, answers: resolveAnswers(issues, answered, comments),
    seen: {
      model: { revision: base, components: read(ComponentCandidate.array(), components[base], 'the components of the current revision'), relationships: interactions.relationships },
      mapping: read(MappingOutput, mapping, 'the mapping of the current revision'),
      interactions,
      // Every id that was given out is in the output of the revision that raised the concern.
      concernCount: Math.max(0, ...said.flatMap((s) => list(s.concerns)).map((c) => Number(/^CN(\d+)$/.exec(String(c.id))?.[1] ?? 0))),
      characteristics: read(CharacteristicsOutput, characteristics, `6-characteristics/rev-${base}/output.json`),
      proposedOn: read(ComponentCandidate.array(), components[proposedOn], `the components of revision ${proposedOn}`),
      editedSince,
    },
    openIssueIds,
    openQuestions: read(OpenQuestion.array(), model.openQuestions ?? [], 'model.json'),
    // The numbers of the questions (RQ1, ...) are their places in the list the model has.
    decided: { ...decided, settled: stillSettled(decided.settled, openIssueIds), questions: read(BaQuestion.array(), model.questions ?? [], 'model.json') },
  };
}
