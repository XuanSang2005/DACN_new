import type { Context, MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { MAX_REVIEW_ITERATIONS } from '../pipeline/llm-review.js';
import { FactReviewRequest, PlacementRequest } from '../pipeline/deployment-run.js';
import { MAX_FEEDBACK_CHARS, RoundReview } from '../pipeline/quantum-run.js';
import { IntegrationDecisionBody, IntegrationResolutionBody } from '../pipeline/integration-run.js';
import { RevisionCommentBody, RevisionEditsBody } from '../pipeline/revise.js';

// Shapes and limits of the request bodies the API accepts. A body that does not fit is answered
// with 400 (or 413 when too large) and the field it fails on, before a route reads or writes anything.

/** Largest JSON body for any /api route (a new case's input is the largest legitimate one). */
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_COMMENT_CHARS = 4000;
export const MAX_ANSWER_CHARS = 4000;
export const MAX_ANSWERS = 300;

const revision = z.number().int().min(0).max(1000);

export const LlmReviewRequest = z.strictObject({
  revision,
  maxIterations: z.number().int().min(1).max(MAX_REVIEW_ITERATIONS).optional(),
});

/** Stage 4.5: the round review (pipeline/quantum-proposal.ts); ids are checked against the round by the pipeline. */
export const QuantumRoundRequest = RoundReview;
/** Stage 4.5: the LLM calls take nothing from the body. */
export const QuantumCallRequest = z.strictObject({});
const QuantumGroups = z.array(z.array(z.string().min(1).max(120)).max(500)).min(1).max(500);
export const QuantumGuardRequest = z.strictObject({ groups: QuantumGroups, baseOption: z.enum(['A', 'B', 'C']).nullable().optional() });
export const QuantumSelectionRequest = z.strictObject({
  groups: QuantumGroups,
  actor: z.string().trim().min(1).max(100),
  rationale: z.string().trim().min(1).max(1000),
});
export const QuantumNextRoundRequest = z.strictObject({ feedback: z.string().trim().min(1).max(MAX_FEEDBACK_CHARS) });

/**
 * Stage 4.6: quanta by hand (component ids), or none to take the confirmed stage 4.5 selection; and the architect's reason
 * to rank the distributed styles although there is one quantum (ADR 0021).
 */
export const StyleRequest = z.strictObject({
  groups: z.array(z.array(z.string().max(80)).min(1).max(60)).min(1).max(60).optional(),
  distributed: z.strictObject({ reason: z.string().trim().min(1).max(1000) }).optional(),
});

/** Only the size limits; the shape of each answer and of the decision is checked by step 12, which reports findings. */
export const StyleAnswersLimits = z.object({ answers: z.array(z.unknown()).max(MAX_ANSWERS) });
export const StyleDecisionLimits = z.object({
  comment: z.unknown().optional().refine((v) => typeof v !== 'string' || v.length <= MAX_COMMENT_CHARS, `comment is longer than ${MAX_COMMENT_CHARS} characters`),
});

/** Stage 4.7: computing takes nothing from the body; a resolution and a decision are checked whole (ids against the result by the pipeline). */
export const IntegrationComputeRequest = z.strictObject({});
export const IntegrationResolutionRequest = IntegrationResolutionBody.extend({ comment: z.string().max(MAX_COMMENT_CHARS).default('') });
export const IntegrationDecisionRequest = IntegrationDecisionBody.extend({ comment: z.string().max(MAX_COMMENT_CHARS).default('') });

/** Stage 4.8: the facts call takes nothing from the body; placement edits and fact reviews have their contract shapes. */
export const DeploymentComputeRequest = z.strictObject({});
export const DeploymentPlacementRequest = PlacementRequest;
export const DeploymentFactRequest = FactReviewRequest;
export const DeploymentDecisionRequest = z.strictObject({
  decision: z.enum(['HUMAN_APPROVED', 'HUMAN_REJECTED']),
  comment: z.string().max(MAX_COMMENT_CHARS).default(''),
});

/** The reviewer changes the model: a list of edits, or a comment. Whether an edit fits the model is for step 9 to say, with a finding. */
export const RevisionEditsRequest = RevisionEditsBody;
export const RevisionCommentRequest = RevisionCommentBody;

/** Only the size limits; the shape of a review is checked by step 9, which records refused submissions. */
export const ReviewLimits = z.object({
  comment: z.unknown().refine((v) => typeof v !== 'string' || v.length <= MAX_COMMENT_CHARS, `comment is longer than ${MAX_COMMENT_CHARS} characters`),
});

/** Only the size limits; blank or unknown answers are dropped by the route as before. */
export const AnswersLimits = z.object({
  answers: z.unknown().refine((v) => !Array.isArray(v) || v.length <= MAX_ANSWERS, `at most ${MAX_ANSWERS} answers`)
    .refine((v) => !Array.isArray(v) || v.every((a) => typeof a?.answer !== 'string' || a.answer.length <= MAX_ANSWER_CHARS),
      `an answer is longer than ${MAX_ANSWER_CHARS} characters`),
});

/** The parsed body, or a 400 response naming the first field that fails. */
export async function parseBody<T extends z.ZodType>(c: Context, schema: T): Promise<{ ok: true; data: z.infer<T> } | { ok: false; response: Response }> {
  const raw = await c.req.json().catch(() => undefined);
  const parsed = schema.safeParse(raw ?? {});
  if (parsed.success) return { ok: true, data: parsed.data };
  const issue = parsed.error.issues[0];
  const field = issue?.path.join('.') || undefined;
  return { ok: false, response: c.json({ error: `Invalid request${field ? ` (${field})` : ''}: ${issue?.message ?? 'bad body'}`, field }, 400) };
}

/**
 * Refuses bodies above `maxBytes`. A declared Content-Length is trusted (the HTTP server stops
 * reading at it). Without one (chunked), the body is read chunk by chunk and the request is
 * refused as soon as the count passes the limit, so no more than `maxBytes` is ever held in
 * memory. This runs before sign-in is checked, so it must stay bounded for anonymous callers.
 */
export function bodySizeGuard(maxBytes = MAX_BODY_BYTES): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD' || c.req.method === 'OPTIONS') return next();
    const tooLarge = () => c.json({ error: `Request body is larger than ${maxBytes} bytes.` }, 413);
    const length = c.req.header('content-length');
    if (length !== undefined && c.req.header('transfer-encoding') === undefined) {
      const declared = Number(length);
      return Number.isFinite(declared) && declared <= maxBytes ? next() : tooLarge();
    }
    const body = c.req.raw.body;
    if (!body) return next();
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        return tooLarge();
      }
      chunks.push(value);
    }
    const buffer = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.byteLength; }
    // The stream is consumed; later handlers read the counted copy.
    c.req.raw = new Request(c.req.raw, { body: buffer });
    return next();
  };
}

/** One in-flight model call per key, plus a minimum gap between starts per user. */
export class InFlight {
  private readonly running = new Set<string>();
  private readonly lastStart = new Map<string, number>();
  constructor(private readonly minGapMs: number, private readonly maxConcurrent: number, private readonly now: () => number = Date.now) {}

  /** True while any call is in flight. */
  get busy(): boolean {
    return this.running.size > 0;
  }

  /** null when the job may start (and is now counted); otherwise why not. */
  begin(key: string, user: string, what = 'model review'): { status: 409 | 429; error: string } | null {
    if (this.running.has(key)) return { status: 409, error: `A ${what} of this run is already in progress.` };
    if (this.running.size >= this.maxConcurrent) return { status: 409, error: 'The model is busy with another call. Try again when it has finished.' };
    const last = this.lastStart.get(user);
    if (last !== undefined && this.now() - last < this.minGapMs) {
      return { status: 429, error: `Wait ${Math.ceil((this.minGapMs - (this.now() - last)) / 1000)} s before starting another model call.` };
    }
    this.running.add(key);
    this.lastStart.set(user, this.now());
    return null;
  }

  end(key: string) {
    this.running.delete(key);
  }
}
