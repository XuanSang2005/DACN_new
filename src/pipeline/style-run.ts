import type { Finding } from '../contracts/finding.js';
import type { DecisionRecord, StyleRecommendation } from '../steps/12-style/contract.js';
import { type Knowledge, loadKnowledge } from '../steps/12-style/knowledge.js';
import { decide, recommendationHash, recommendStyles } from '../steps/12-style/step.js';
import type { RunHandle } from '../store/run-store.js';
import { confirmedQuantum, QuantumRefused, type StoredSelection } from './quantum-run.js';
import { currentRevision, isAccepted } from './revision-artefacts.js';
import { styleProfile, StyleProfileRefused } from './style-profile.js';

// Stage 4.6 on a run, for the UI: compute the style recommendation of the model's revision, take the
// architect's answers on the review cards (L2-V), and record the architect's decision. Code only, no LLM.
// Artefacts under 12-style/rev-<n>/: profile.json (where the quanta came from, what was left out), input.json,
// review.json, output.json, findings.json, decisions.json (append-only) and recommendations/<hash>.json, the
// recommendation each decision was made on. A new profile starts with no answers; decisions are kept, and one
// counts only while the result is still the one it was made on and rests on the quanta, and the reviewed problem
// behind them, that 4.5 confirms now.

export { StyleProfileRefused };

export interface StyleProfileInfo {
  groupsFrom: 'stage_4_5' | 'given';
  groups: string[][];
  /** The digest of the reviewed 4.5 problem the profile was built from; absent by hand and in results of before 2026-12-27. */
  inputDigest?: string;
  notes: string[];
  computedAt: string;
}

export interface StyleStatus {
  /** The model's revision; null when the run has no model yet. */
  revision: number | null;
  /** Whether that revision has a Human Review "accept" (stage 4.4); 4.6 runs only on an accepted revision. */
  accepted: boolean;
  profile: StyleProfileInfo | null;
  input: Record<string, unknown> | null;
  answers: unknown[];
  recommendation: StyleRecommendation | null;
  /** Why the result does not rest on what stage 4.5 confirms now; null when it does, or when nothing is confirmed there yet. */
  outdated: string | null;
  findings: Finding[];
  /** `current`: made on the result as it is now, and that result is not outdated. Stage 4.7 takes only such an approval. */
  decisions: (DecisionRecord & { current: boolean })[];
}

const dirOf = (revision: number) => `12-style/rev-${revision}`;

/** The accepted revision 4.6 works on, or a refusal that says what is missing. */
async function acceptedRevision(run: RunHandle): Promise<number> {
  const revision = await currentRevision(run);
  if (revision === null) throw new StyleProfileRefused('The run has no component model; finish the pipeline first.');
  if (!(await isAccepted(run, revision))) throw new StyleProfileRefused(`Revision ${revision} has no Human Review "accept"; accept it in stage 4.4 first.`);
  return revision;
}

/**
 * Compares what the result was computed for with what stage 4.5 confirms now: the quanta, and the reviewed problem they
 * were confirmed on, whose modes, stores and labels the profile was built from.
 */
async function outdatedBy(run: RunHandle, revision: number, profile: StyleProfileInfo): Promise<string | null> {
  let selection: StoredSelection;
  try {
    selection = (await confirmedQuantum(run, revision)).selection;
  } catch (error) {
    if (!(error instanceof QuantumRefused)) throw error;
    return profile.groupsFrom === 'stage_4_5' ? error.message : null;
  }
  if (profile.groupsFrom !== 'stage_4_5') return 'This result is for quanta grouped by hand; stage 4.7 takes the quanta confirmed in 4.5.';
  const { groups, inputDigest, round } = selection;
  if (JSON.stringify(profile.groups) === JSON.stringify(groups)) {
    // A result stored without the digest has only its quanta to compare.
    if (profile.inputDigest === undefined || profile.inputDigest === inputDigest) return null;
    return `Stage 4.5 confirmed the same quanta again in round ${round}, on a problem whose modes, stores, labels or keep-apart pairs changed since this result was computed.`;
  }
  const quanta = (n: number) => (n === 1 ? '1 quantum' : `${n} quanta`);
  return groups.length === profile.groups.length ? 'Stage 4.5 now confirms other quanta than the ones this result was computed for.'
    : `Stage 4.5 now confirms ${quanta(groups.length)}; this result was computed for ${profile.groups.length}.`;
}

export async function styleStatus(run: RunHandle): Promise<StyleStatus> {
  const revision = await currentRevision(run);
  if (revision === null) return { revision, accepted: false, profile: null, input: null, answers: [], recommendation: null, outdated: null, findings: [], decisions: [] };
  const dir = dirOf(revision);
  const [accepted, profile, input, review, recommendation, findings, decisions] = await Promise.all([
    isAccepted(run, revision), run.json<StyleProfileInfo>(`${dir}/profile.json`), run.json<Record<string, unknown>>(`${dir}/input.json`),
    run.json<{ answers?: unknown[] }>(`${dir}/review.json`), run.json<StyleRecommendation | null>(`${dir}/output.json`),
    run.json<Finding[]>(`${dir}/findings.json`), run.json<DecisionRecord[]>(`${dir}/decisions.json`),
  ]);
  const outdated = profile && recommendation ? await outdatedBy(run, revision, profile) : null;
  const hash = recommendation ? recommendationHash(recommendation) : null;
  return {
    revision, accepted, profile: profile ?? null, input: input ?? null, answers: review?.answers ?? [],
    recommendation: recommendation ?? null, outdated, findings: findings ?? [],
    decisions: (decisions ?? []).map((d) => ({ ...d, current: outdated === null && d.recommendationHash === hash })),
  };
}

async function writeResult(run: RunHandle, revision: number, input: unknown, review: { answers: unknown[] }, k: Knowledge) {
  const result = recommendStyles(input, k, review);
  const dir = dirOf(revision);
  await run.writeJson(`${dir}/review.json`, review);
  await run.writeJson(`${dir}/output.json`, result.recommendation);
  await run.writeJson(`${dir}/findings.json`, result.findings);
  return result;
}

/** What a computation is given. Each one starts anew: what an earlier one was given does not carry over. */
export interface StyleComputeRequest {
  /** Quanta by hand (component ids); without them the confirmed stage 4.5 selection. */
  groups?: string[][];
  /** Why the distributed styles are ranked although there is one quantum (ADR 0021). */
  distributed?: { reason: string };
}

/** A new profile and its recommendation, with no answers yet. */
export async function computeStyle(run: RunHandle, { groups, distributed }: StyleComputeRequest = {}, now = new Date(), k = loadKnowledge()): Promise<StyleStatus> {
  const revision = await acceptedRevision(run);
  const { input: profile, ...from } = await styleProfile(run, groups);
  const input = distributed ? { ...profile, distributed } : profile;
  const info: StyleProfileInfo = { ...from, computedAt: now.toISOString() };
  await run.writeJson(`${dirOf(revision)}/profile.json`, info);
  await run.writeJson(`${dirOf(revision)}/input.json`, input);
  await writeResult(run, revision, input, { answers: [] }, k);
  return styleStatus(run);
}

/** The architect's answers on the review cards; the recommendation is computed again with them. */
export async function answerStyleCards(run: RunHandle, answers: unknown[], k = loadKnowledge()): Promise<StyleStatus> {
  const revision = await acceptedRevision(run);
  const input = await run.json(`${dirOf(revision)}/input.json`);
  if (!input) throw new StyleProfileRefused('Compute the style recommendation first.');
  await writeResult(run, revision, input, { answers }, k);
  return styleStatus(run);
}

export interface StyleDecisionResult { ok: boolean; record: DecisionRecord | null; findings: Finding[]; status: StyleStatus }

/** Records the architect's decision on the current recommendation; a refused one is not written, and an outdated result cannot be decided. */
export async function decideStyle(run: RunHandle, request: unknown, now = new Date()): Promise<StyleDecisionResult> {
  const revision = await acceptedRevision(run);
  const dir = dirOf(revision);
  const { recommendation, outdated } = await styleStatus(run);
  if (!recommendation) throw new StyleProfileRefused('Compute the style recommendation first.');
  if (outdated) throw new StyleProfileRefused(`${outdated} Compute it again with the 4.5 selection before deciding.`);
  const earlier = (await run.json<DecisionRecord[]>(`${dir}/decisions.json`)) ?? [];
  const result = decide(recommendation, earlier, request, now);
  if (result.ok && result.record) {
    const [input, review] = await Promise.all([run.json(`${dir}/input.json`), run.json(`${dir}/review.json`)]);
    await run.writeJson(`${dir}/recommendations/${result.record.recommendationHash}.json`, { input, review, recommendation });
    await run.writeJson(`${dir}/decisions.json`, result.decisions);
  }
  return { ok: result.ok, record: result.record, findings: result.findings, status: await styleStatus(run) };
}
