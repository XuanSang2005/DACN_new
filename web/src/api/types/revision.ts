import type { Basis, Change, RelationshipMode } from '../records';
import type { Finding, Job } from './run';

// The revisions of a run's component model: those the pipeline made, and those the Solution Architect made from the drawn
// one, by hand (a list of edits) or with a comment that the platform carries out.

export interface Revision {
  revision: number;
  madeBy: 'pipeline' | 'reviewer';
  /** How a person made it; null for one of the pipeline. */
  kind: 'edits' | 'comment' | null;
  actor: string | null;
  /** Why it was changed by hand, or the comment. */
  note: string | null;
  at: string | null;
  changes: Change[];
  /** Folder of the output.json with its model and mapping ('9-review/revision-3', '7-restructure/rev-1'); null for revision 0, which steps 3 to 5 made. */
  source: string | null;
  hasDiagram: boolean;
}

/** The last comment that did not end in a revision; the model stayed as it was. */
export interface RevisionFailed { revision: number; error: string; at: string }

/**
 * One change by hand. `to`, `into`, `from` and `componentId` name a component of the revision, or the `key` of one added
 * earlier in the same list. A null field is left as it is. The server applies the list as a whole or not at all.
 */
export type ReviewerEdit =
  | { op: 'add_component'; key: string; name: string; purpose: string; kind: 'component' | 'external_system' }
  | { op: 'edit_component'; componentId: string; name: string | null; purpose: string | null }
  | { op: 'merge_component'; componentId: string; into: string }
  | { op: 'remove_component'; componentId: string }
  | { op: 'move_operation'; operationId: string; to: string }
  | { op: 'move_responsibility'; responsibilityId: string; to: string }
  | { op: 'add_responsibility'; componentId: string; text: string; sourceRequirementIds: string[]; basis: 'explicit' | 'inferred' }
  | { op: 'edit_responsibility'; responsibilityId: string; text: string | null; sourceRequirementIds: string[] | null; basis: Basis | null }
  | { op: 'remove_responsibility'; responsibilityId: string }
  | { op: 'add_relationship'; from: string; to: string; capability: string; mode: RelationshipMode; sourceRequirementIds: string[]; basis: 'explicit' | 'inferred' }
  | { op: 'edit_relationship'; relationshipId: string; capability: string | null; mode: RelationshipMode | null; sourceRequirementIds: string[] | null; basis: Basis | null }
  | { op: 'drop_relationship'; relationshipId: string };

export interface EditsBody {
  /** The revision the edits were made on; refused when the run has moved on. */
  base: number;
  note: string;
  edits: ReviewerEdit[];
}

/** The new revision, or (422) what does not fit: then `revision` is absent and each finding's path names its edit, `/edits/<index>/<field>`. */
export interface EditsResult { revision?: number; changes?: Change[]; error?: string; findings: Finding[] }

export interface CommentResult { revision: number; job: Job }
