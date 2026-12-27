import { z } from 'zod';

// Clarification issues: what a step found unclear in the Solution Architect input, and what
// the Solution Architect has already answered. Shape only; ids are assigned by code.

/** Non-empty and not whitespace-only. */
const Text = z.string().regex(/\S/, { error: 'must not be empty or whitespace-only' });

/** `unknown` is never offered to the LLM; normalize uses it for a value outside the list. */
export const ClarificationKind = z.enum(['business_gap', 'conflict', 'design_alternative', 'unknown']);
export type ClarificationKind = z.infer<typeof ClarificationKind>;

export const NeededBy = z.enum(['component_modelling', 'later', 'unknown']);
export type NeededBy = z.infer<typeof NeededBy>;

export const ClarificationStatus = z.enum(['open', 'answered']);
export type ClarificationStatus = z.infer<typeof ClarificationStatus>;

export const ClarificationRecord = z.strictObject({
  /** Assigned by code: I1, I2, ... in order. */
  id: Text,
  kind: ClarificationKind,
  /** May be empty when the issue is about the system as a whole. */
  requirementIds: z.array(z.string()),
  /** What is unclear, one sentence. */
  summary: Text,
  /** The analysis or design decision that depends on it. */
  affects: Text,
  /** null for design_alternative: recorded, not asked. */
  question: Text.nullable(),
  /**
   * Answers the Solution Architect can pick from, proposed with the question (step 1 asks for three). The Solution Architect may
   * always answer in their own words instead. Empty when nothing is asked, and on records made
   * before options existed.
   */
  options: z.array(Text).default([]),
  /**
   * Index into `options` of the answer the pipeline goes on with when the Solution Architect gives none. That
   * answer is an assumption, never a Solution Architect answer: the question stays open (OpenQuestion.assumedAnswer).
   * null: nothing is assumed.
   */
  recommended: z.number().int().min(0).nullable().default(null),
  neededBy: NeededBy,
  /** Step directory name, e.g. '1-clarify'. */
  raisedBy: Text,
  status: ClarificationStatus,
  answer: Text.nullable(),
});
export type ClarificationRecord = z.infer<typeof ClarificationRecord>;

/** One entry of cases/<case>/answers.json: a question the Solution Architect has already answered. */
export const AnsweredClarification = z.strictObject({
  question: Text,
  requirementIds: z.array(z.string()),
  answer: Text,
});
export type AnsweredClarification = z.infer<typeof AnsweredClarification>;

/**
 * The answers a step of 2-7 builds on: the Solution Architect's own, and apart from them the recommended options
 * the pipeline assumed for questions the Solution Architect has not answered (pipeline/answers.ts, docs/adr/0003).
 */
export interface StepAnswers {
  answered: readonly AnsweredClarification[];
  assumed?: readonly AnsweredClarification[];
}

/**
 * A question the Solution Architect has not answered when the model is drawn (model.json `openQuestions`),
 * with the records that may change once it is answered. Built by code (pipeline/).
 */
export const OpenQuestion = z.strictObject({
  /**
   * The step 1 issue id (I1, ...), RQ1, ... for a question step 7 raised, or the id of the step 6 characteristic that
   * asks it (CH1, ...). Runs stored before 2026-12-27 number those of step 7 Q1, ..., as the quanta of stages 4.5 to 4.8 are.
   */
  id: Text,
  requirementIds: z.array(z.string()),
  question: Text,
  /**
   * The recommended option the pipeline went on with because the Solution Architect gave no answer: an
   * assumption the Solution Architect has not confirmed. null when nothing was assumed.
   */
  assumedAnswer: Text.nullable().default(null),
  /**
   * Answers of the Solution Architect that match no question by text (written against an
   * earlier wording) but share a requirement with this one: they may already answer it. The
   * question is not closed on this; the Solution Architect or the reviewer decides.
   */
  possiblyAnswered: z.array(Text).default([]),
  neededBy: NeededBy,
  /** For step 1, the components with a responsibility resting on one of the requirements; else those the question is about. */
  componentIds: z.array(z.string()),
  /** For step 1 only; empty for the others. */
  responsibilityIds: z.array(z.string()),
  relationshipIds: z.array(z.string()),
});
export type OpenQuestion = z.infer<typeof OpenQuestion>;
