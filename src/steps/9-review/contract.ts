import { z } from 'zod';
import type { AnsweredClarification } from '../../contracts/clarification.js';
import { Basis, ComponentKind, RelationshipMode } from '../../contracts/model.js';

// Step 9 (report 4.3.6): the user accepts or rejects one reviewed package revision, or changes the
// model by hand, which makes the next revision (ADR 0023).
// v1 scope (CLAUDE.md "Phạm vi v1"): accept/reject the whole revision with a comment;
// conditional acceptance is cut. No LLM: the decision is the user's alone.

export const ReviewDecision = z.enum(['accept', 'reject']);
export type ReviewDecision = z.infer<typeof ReviewDecision>;

/** What the user submits. `comment` may be empty; a reject without one gets a warning. */
export const ReviewRequest = z.strictObject({
  revision: z.number().int().min(0),
  decision: ReviewDecision,
  comment: z.string(),
});
export type ReviewRequest = z.infer<typeof ReviewRequest>;

/** The package the user looked at: the revision step 8 drew, and what the loop left open. */
export const ReviewedPackage = z.strictObject({
  /** The revision drawn in diagram.svg. */
  revision: z.number().int().min(0),
  /** False when step 8 produced no SVG. */
  rendered: z.boolean(),
  /** Why the 5-7 loop stopped (pipeline/refine.ts StopReason), or `reviewer` for a revision the reviewer made. */
  stopped: z.string(),
  openIssueIds: z.array(z.string()),
});
export type ReviewedPackage = z.infer<typeof ReviewedPackage>;

/** One decision. Records are only ever appended; a later record for the same revision supersedes, never replaces. */
export const ReviewRecord = z.strictObject({
  /** Assigned by code: V1, V2, ... in order over the whole run. */
  id: z.string(),
  revision: z.number().int().min(0),
  decision: ReviewDecision,
  /** null when the user left it empty. */
  comment: z.string().nullable(),
  /** ISO 8601. */
  reviewedAt: z.string(),
  /** Copied from the package so the record says what was open when it was decided. */
  stopped: z.string(),
  openIssueIds: z.array(z.string()),
});
export type ReviewRecord = z.infer<typeof ReviewRecord>;

/** `9-review/reviews.json` of a run. */
export const ReviewLog = z.strictObject({ reviews: z.array(ReviewRecord) });
export type ReviewLog = z.infer<typeof ReviewLog>;

// ------------------------------------------------------------------ the reviewer changes the model (ADR 0023)

/** Longest note or comment, and longest text of a field of an edit. */
export const MAX_REVISION_TEXT = 4000;
export const MAX_EDITS = 200;

const said = (max: number) => z.string().trim().min(1).max(max);
/** The texts of the model stand in one line each, also in the diagram. */
const line = (max: number) => said(max).transform((text) => text.replace(/\s+/g, ' '));
const Id = said(120);
const Name = line(200);
const Words = line(MAX_REVISION_TEXT);
const Sources = z.array(Id).max(500);
/** `unknown` says that nobody has confirmed it, so the reviewer never gives it to a record they add. */
const Given = Basis.exclude(['unknown']);

/** An `edit_*` gives at least one field; the others are null, which leaves them as they are. */
const giving = <T extends z.ZodType>(edit: T) =>
  edit.refine((value) => Object.entries(value as object).some(([field, v]) => field !== 'op' && !field.endsWith('Id') && v !== null), { error: 'must change at least one field' });

/**
 * One change the reviewer makes by hand. A field that names a component takes the id of one of the revision, or the `key` of
 * one added earlier in the same list. The list is applied whole or not at all.
 */
export const ReviewerEdit = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('add_component'), key: z.string().regex(/^NEW\d{1,4}$/, { error: 'must be NEW1, NEW2, ...' }), name: Name, purpose: Words, kind: ComponentKind }),
  giving(z.strictObject({ op: z.literal('edit_component'), componentId: Id, name: Name.nullable(), purpose: Words.nullable() })),
  z.strictObject({ op: z.literal('merge_component'), componentId: Id, into: Id }),
  z.strictObject({ op: z.literal('remove_component'), componentId: Id }),
  z.strictObject({ op: z.literal('move_operation'), operationId: Id, to: Id }),
  z.strictObject({ op: z.literal('move_responsibility'), responsibilityId: Id, to: Id }),
  z.strictObject({ op: z.literal('add_responsibility'), componentId: Id, text: Words, sourceRequirementIds: Sources, basis: Given }),
  giving(z.strictObject({ op: z.literal('edit_responsibility'), responsibilityId: Id, text: Words.nullable(), sourceRequirementIds: Sources.nullable(), basis: Basis.nullable() })),
  z.strictObject({ op: z.literal('remove_responsibility'), responsibilityId: Id }),
  z.strictObject({ op: z.literal('add_relationship'), from: Id, to: Id, capability: Words, mode: RelationshipMode, sourceRequirementIds: Sources, basis: Given }),
  giving(z.strictObject({
    op: z.literal('edit_relationship'), relationshipId: Id, capability: Words.nullable(), mode: RelationshipMode.nullable(), sourceRequirementIds: Sources.nullable(), basis: Basis.nullable(),
  })),
  z.strictObject({ op: z.literal('drop_relationship'), relationshipId: Id }),
]);
export type ReviewerEdit = z.infer<typeof ReviewerEdit>;

/** The revision a change starts from: it has to be the current one, or the reviewer looked at another model. */
const base = z.number().int().min(0).max(1000);
/** What the reviewer sends for a revision by hand. */
export const EditsRequest = z.strictObject({ base, note: said(MAX_REVISION_TEXT), edits: z.array(ReviewerEdit).min(1).max(MAX_EDITS) });
export type EditsRequest = z.infer<typeof EditsRequest>;
/** What the reviewer sends for a revision step 7 makes from a comment. */
export const CommentRequest = z.strictObject({ base, comment: said(MAX_REVISION_TEXT) });
export type CommentRequest = z.infer<typeof CommentRequest>;

/** `9-review/revision-<n>/request.json`: what made revision n, who asked for it and why. */
export interface RevisionRequest {
  kind: 'edits' | 'comment';
  base: number;
  actor: string | null;
  /** The reviewer's note on the edits, or the comment. */
  note: string;
  /** Empty for a comment. */
  edits: ReviewerEdit[];
  /** What a comment says as the calls and stages after it are given it: its words, as the answer to each question it names, else to none (pipeline/comment.ts). Empty for edits. */
  answers: AnsweredClarification[];
  at: string;
}
