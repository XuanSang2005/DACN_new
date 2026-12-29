import { BEFORE_EDIT } from '../contracts/interactions.js';
import type { ComponentModel } from '../contracts/model.js';
import { cycleIssues } from '../steps/7-restructure/step.js';
import type { RunHandle } from '../store/run-store.js';
import { list, object, passesUpTo, revisionCharacteristics, revisionInteractions, revisionMapping, strings } from './revision-artefacts.js';

// What is open on the current revision, left by the restructure loop or by a revision of the reviewer, in words: model.json
// keeps the ids only, and the reviewer decides on them (step 9, stage 4.4). The records are those step 7 collects its issues from
// (steps/7-restructure/step.ts `collectIssues`): concerns, scenarios, split proposals, mappings and the dependency
// cycles, which have no record of their own: they are found again in the stored model, in the same order.
// And what a pass settled (settledIssues): the lists of later revisions go on holding those records (ADR 0018), and nothing
// in a record says so.

export interface OpenIssue {
  id: string;
  /** What sort of problem it is, in words; '' when the record is gone. */
  kind: string;
  text: string;
  /** The components it is about. */
  componentIds: string[];
}

const words = (value: unknown) => String(value ?? 'unknown').replace(/_/g, ' ');
const joined = (separator: string, ...parts: unknown[]) => parts.filter((p) => typeof p === 'string' && p !== '').join(separator);

/** The step 6 proposals of the revision; those of the one before when step 5 blocked the run, so that step 6 never saw this one. */
async function proposalsOf(run: RunHandle, revision: number): Promise<Record<string, any>[]> {
  const { proposals } = await revisionCharacteristics(run, revision);
  return list(proposals === undefined && revision > 0 ? (await revisionCharacteristics(run, revision - 1)).proposals : proposals);
}

export async function openIssues(run: RunHandle): Promise<OpenIssue[]> {
  const model = object(await run.json('model.json'));
  const ids = strings(model.openIssueIds);
  if (ids.length === 0 || typeof model.revision !== 'number') return [];
  const [interactions, proposals, mapping] = await Promise.all([
    revisionInteractions(run, model.revision), proposalsOf(run, model.revision), revisionMapping(run, model.revision),
  ]);
  const found = new Map<string, OpenIssue>();
  const add = (r: Record<string, any>, kind: string, text: string, componentIds: string[]) => {
    const older = r.judgedBeforeEdit === true && !text.includes(BEFORE_EDIT);
    found.set(String(r.id), { id: String(r.id), kind, text: older ? `${/[.!?…"]$/.test(text) ? text : `${text}.`} ${BEFORE_EDIT}` : text, componentIds });
  };
  for (const c of list(interactions.concerns)) add(c, words(c.kind), joined(' ', c.description), strings(c.componentIds));
  for (const s of list(interactions.scenarios)) add(s, `scenario ${words(s.status)}`, joined(': ', s.name, s.uncovered), strings(s.componentIds));
  for (const p of proposals) add(p, 'split proposed', joined(' ', p.reason, p.benefit), strings([p.componentId, p.targetComponentId]));
  for (const m of list(mapping.mappings)) {
    const target = object(m.target);
    const name = `${target.requirementId}${typeof target.criterionIndex === 'number' ? ` AC${target.criterionIndex + 1}` : ''}`;
    add(m, `requirement ${words(m.status)}`, joined(': ', name, m.uncovered), strings(m.componentIds));
  }
  const stored = { components: list(model.components), relationships: list(model.relationships) } as ComponentModel;
  // Shorter than what step 7 reads: the screen names the components below the text, and nine of them with every dependency fill it.
  for (const { issue, componentIds, relationshipIds } of cycleIssues(stored)) add(issue, 'dependency cycle', `${componentIds.length} components depend on each other in a cycle: ${relationshipIds.join(', ')}.`, componentIds);
  return ids.map((id) => found.get(id) ?? { id, kind: '', text: '', componentIds: [] });
}

/** What a pass decided instead of changing the model. */
export interface IssueDecision {
  decision: 'declined' | 'asked';
  reason: string;
  /** What the Solution Architect was asked; null when the issue was declined. */
  question: string | null;
}

/**
 * The decisions the passes took, by the id of the issue, without the issues that are open again. A later pass has the last
 * word. An issue that was settled and has gone since may still be listed: it is for the caller to look at the record.
 */
export async function settledIssues(run: RunHandle): Promise<Map<string, IssueDecision>> {
  const model = object(await run.json('model.json'));
  const decisions = new Map<string, IssueDecision>();
  if (typeof model.revision !== 'number') return decisions;
  for (const { output: { changes, questions } } of await passesUpTo(run, model.revision)) {
    for (const { kind, subjectIds, reason } of list(changes)) {
      if (kind !== 'decline' && kind !== 'ask_ba') continue;
      const [id] = strings(subjectIds);
      const question = kind === 'decline' ? undefined : list(questions).find((q) => q.issueId === id)?.question;
      if (id !== undefined) decisions.set(id, { decision: kind === 'decline' ? 'declined' : 'asked', reason: String(reason ?? ''), question: typeof question === 'string' ? question : null });
    }
  }
  for (const id of strings(model.openIssueIds)) decisions.delete(id);
  return decisions;
}
