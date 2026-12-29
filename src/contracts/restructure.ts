import { z } from 'zod';
import { ComponentCandidate } from './components.js';
import { InteractionRecord } from './interactions.js';
import { MappingOutput } from './mapping.js';

// Output of step 7 (restructure, report 4.3.5): one pass of changes applied by
// code to the component model, with the reasons, the issues they answer and the
// updated requirement mapping. A revision the reviewer makes (step 9, ADR 0023) has the
// same shape, whether by hand or from a comment. Shape only. Ids, the change log, the revision and
// the open issues are assigned by code; checks live in steps/7-restructure/rules.ts.

/** Non-empty and not whitespace-only. */
const Text = z.string().regex(/\S/, { error: 'must not be empty or whitespace-only' });

export const RestructuredModel = z.strictObject({
  /** 0 for the model of steps 3 and 5; each pass that changes something adds 1, and so does each revision of the reviewer. Earlier revisions are never overwritten. */
  revision: z.number().int().min(0),
  components: z.array(ComponentCandidate),
  relationships: z.array(InteractionRecord),
});
export type RestructuredModel = z.infer<typeof RestructuredModel>;

/** `cycle`: components of the model that depend on each other in a circle (ADR 0015). `reviewer`: a comment of the person who reviews the model (ADR 0023). */
export const IssueSource = z.enum(['concern', 'scenario', 'proposal', 'mapping', 'cycle', 'reviewer']);
export type IssueSource = z.infer<typeof IssueSource>;

/** Something an earlier step left open; its id is the id of the record it comes from (CN1, S3, P1, M4). A cycle has no record: code numbers it (CY1), as it does the comments of the reviewer (SA1). */
export const IssueRecord = z.strictObject({
  id: Text,
  source: IssueSource,
  text: Text,
});
export type IssueRecord = z.infer<typeof IssueRecord>;

export const ChangeKind = z.enum([
  'add_component',
  'move_operation',
  'move_responsibility',
  'merge_responsibility',
  'add_responsibility',
  'update_rationale',
  'remove_component',
  'add_relationship',
  'drop_relationship',
  'decline',
  /** The issue needs a business fact only the Solution Architect can give; it becomes a question, not a change. */
  'ask_ba',
  // Only the reviewer makes these: by hand (step 9), and those that edit a responsibility or a relationship also with a comment (step 7).
  'edit_component',
  'merge_component',
  'edit_responsibility',
  'remove_responsibility',
  'edit_relationship',
]);
export type ChangeKind = z.infer<typeof ChangeKind>;

export const ChangeRecord = z.strictObject({
  id: Text,
  kind: ChangeKind,
  /** The ids the change created or touched, the subject first. */
  subjectIds: z.array(z.string()),
  reason: Text,
  issueIds: z.array(z.string()),
});
export type ChangeRecord = z.infer<typeof ChangeRecord>;

/** A question for the Solution Architect that a pass raised instead of changing the model (report 4.3.5: missing business facts return to step 1). */
export const BaQuestion = z.strictObject({
  issueId: Text,
  /** The issue as the pass saw it; its record may be judged again on a later revision, so the text travels with the question. */
  issueText: Text,
  question: Text,
  /** What the issue was about, for the same reason: its components, and the requirements when its record cites some. Runs stored before 2026-12-27 have neither. */
  componentIds: z.array(z.string()).optional(),
  requirementIds: z.array(z.string()).optional(),
});
export type BaQuestion = z.infer<typeof BaQuestion>;

/** An issue an earlier pass declined or turned into a Solution Architect question; later passes must decide it the same way. */
export const SettledIssue = z.strictObject({
  /** Id and source as the deciding pass saw them; the ids of proposals and cycles do not stay the same across passes. */
  issueId: Text,
  source: IssueSource,
  issueText: Text,
  decision: z.enum(['decline', 'ask_ba']),
  reason: Text,
  question: Text.nullable(),
  /** Step 5 judged the concern or scenario again after this decision (ADR 0018): the decision still guides later passes, but no longer keeps the issue out. */
  judgedAgain: z.boolean().optional(),
});
export type SettledIssue = z.infer<typeof SettledIssue>;

export const RestructureOutput = z.strictObject({
  model: RestructuredModel,
  mapping: MappingOutput,
  issues: z.array(IssueRecord),
  /** In the order applied. */
  changes: z.array(ChangeRecord),
  /** Issues no applied change answers and none declines or asks the Solution Architect about. */
  openIssueIds: z.array(z.string()),
  /** Questions for the Solution Architect raised by this pass. */
  questions: z.array(BaQuestion),
});
export type RestructureOutput = z.infer<typeof RestructureOutput>;
