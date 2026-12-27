import { mkdirSync } from 'node:fs';
import type { Finding } from '../contracts/finding.js';
import {
  type Analysis, type ConflictWitness, type CountOption, type CountRecord, DEFAULT_PREFERENCES, type GuardResult, type LabelSensitivity,
  type OptionLabel, type Origin, type QuantumProblem, type Ranking, type Recheck, type SearchStatus, type Selection, type TopOption,
} from '../steps/11-quantum/contract.js';
import { makeCandidate } from '../steps/11-quantum/costs.js';
import { signals, threeOptions } from '../steps/11-quantum/count.js';
import { confirmSelection, guardFindings, problemDigest, recheck, verifyPartition } from '../steps/11-quantum/guard.js';
import { normalizeProblem } from '../steps/11-quantum/normalize.js';
import { RULES } from '../steps/11-quantum/rules.js';
import {
  analyze, combine, describeConflict, labelFindings, labelSensitivity, optimalOptions, type OptimalOptions, revisedBestByCount,
} from '../steps/11-quantum/solver.js';
import { proposeCounts, proposePartitions, proposeSurfaces, type QuantumContext, type SurfacesRecord } from '../steps/11-quantum/step.js';
import type { RunHandle } from '../store/run-store.js';
import { Scratch } from '../store/scratch.js';
import {
  applyReview, buildProposal, placedCharacteristics, problemOf, QuantumBadRequest, QuantumRefused, type QuantumProposal, RoundReview,
} from './quantum-proposal.js';
import { rankCharacteristics, type RankedCharacteristic, rankingRecords } from './characteristic-ranking.js';
import { SystemInput } from '../contracts/input.js';
import { currentRevision, isAccepted, list, revisionComponents } from './revision-artefacts.js';

// Stage 4.5 on a run (ADR 0006): rounds of review → problem → solver, the two optional LLM calls
// (partitions, quantum count), the guard on the reviewer's partition, the confirmed selection and its
// recheck. Works only on the model's current revision when its latest Human Review is "accept".
// Artefacts under 11-quantum/rev-<n>/: proposal.json, rounds.json, round-<r>/{review,problem,analysis,
// options,guard}.json, round-<r>/partitions/… and round-<r>/count/… (the LLM calls' own artefacts),
// selection.json. A recorded round is never rewritten; a change is a new round.

export { QuantumBadRequest, QuantumRefused, RoundReview };

export const MAX_ROUNDS = 5;
export const MAX_FEEDBACK_CHARS = 1500;
const PREFS = DEFAULT_PREFERENCES;
const RANKING: Ranking = 'SYNC_FIRST';

/** The provider gave no usable answer; nothing was recorded and the call may be tried again (HTTP 502). */
export class QuantumLlmFailed extends Error {
  constructor(message: string, readonly findings: Finding[]) {
    super(message);
  }
}

export interface QuantumDeps { proposePartitions: typeof proposePartitions; proposeCounts: typeof proposeCounts; proposeSurfaces: typeof proposeSurfaces }
const DEFAULT_DEPS: QuantumDeps = { proposePartitions, proposeCounts, proposeSurfaces };

export interface LlmRunOptions { useCache?: boolean; deps?: Partial<QuantumDeps> }

interface RoundEntry { round: number; startedAt: string; feedback: string | null }
/** `ranking`: the characteristics as they ranked then, so that a recorded round shows what its reviewer saw; absent in rounds recorded before 2026-12-27. */
interface ReviewFile { review: RoundReview; state: QuantumProposal; recordedAt: string; ranking?: RankedCharacteristic[] }
interface ProblemFile { problem: QuantumProblem; digest: string; findings: Finding[] }
export interface Leader { id: string; k: number; groups: string[][]; groupNames: string[][]; score: number; origin: TopOption['origin'] }
/** How many candidates are acceptable, and whether that holds over every partition or only the pool the search kept (`scope` absent in older rounds). */
export interface Acceptance { acceptable: number; candidates: number; scope?: OptimalOptions['scope'] }
interface OptionsFile {
  top: TopOption[];
  leader: Leader | null;
  /** Candidates tied with `leader` on the five axes and the tax (rounds recorded before the revised ranking: Studio's tie count). */
  tiedWithLeader: number;
  /** Revised Pareto: unacceptable partitions Studio or the LLM offered, and how many candidates are acceptable (absent in older rounds). */
  rejected?: TopOption[];
  acceptance?: Acceptance;
  /**
   * Which labels the leader's count rests on (ADR 0017): of the leader the search gave when the round was recorded, never
   * computed again (absent in older rounds). It still holds after LLM partitions join: there is a value only when every
   * partition that can lead was ranked (scope ALL), so a newcomer can at most tie with the leader, at the same count. With
   * FOUND_POOL a newcomer can change the count, and the value is null.
   */
  labelSensitivity?: LabelSensitivity | null;
  origins: Record<string, Origin>;
  partitions: { summary: ReturnType<typeof combine>['summary']; findings: Finding[]; usage: unknown[]; at: string } | null;
  count: { record: CountRecord; options: CountOption[]; leaderCount: number; findings: Finding[]; usage: unknown[]; at: string } | null;
  /** The user interfaces and what each store manages (third LLM call); absent in rounds recorded before it existed. */
  surfaces?: { record: SurfacesRecord; findings: Finding[]; usage: unknown[]; at: string } | null;
}
export type StoredSelection = Selection & { round: number };

const dirOf = (revision: number) => `11-quantum/rev-${revision}`;
const roundDir = (revision: number, round: number) => `${dirOf(revision)}/round-${round}`;

// ------------------------------------------------------------------ reading

async function acceptedRevision(run: RunHandle): Promise<number> {
  const revision = await currentRevision(run);
  if (revision === null) throw new QuantumRefused('The run has no component model; finish the pipeline first.');
  if (!(await isAccepted(run, revision))) throw new QuantumRefused(`Revision ${revision} has no Human Review "accept"; accept it in stage 4.4 first.`);
  return revision;
}

async function roundsOf(run: RunHandle, revision: number): Promise<RoundEntry[]> {
  const file = await run.json<{ rounds?: RoundEntry[] }>(`${dirOf(revision)}/rounds.json`);
  return file?.rounds?.length ? file.rounds : [{ round: 1, startedAt: '', feedback: null }];
}

interface RoundFiles {
  review: ReviewFile | null;
  problem: ProblemFile | null;
  analysis: Analysis | null;
  options: OptionsFile | null;
  guard: GuardResult | null;
}

async function roundFiles(run: RunHandle, revision: number, round: number): Promise<RoundFiles> {
  const dir = roundDir(revision, round);
  const [review, problem, analysis, options, guard] = await Promise.all([
    run.json<ReviewFile>(`${dir}/review.json`), run.json<ProblemFile>(`${dir}/problem.json`), run.json<Analysis>(`${dir}/analysis.json`),
    run.json<OptionsFile>(`${dir}/options.json`), run.json<GuardResult>(`${dir}/guard.json`),
  ]);
  return { review, problem, analysis, options, guard };
}

/** The prefill of `round`: the DACN proposal for round 1, the previous round's reviewed state after. */
async function prefillOf(run: RunHandle, revision: number, round: number): Promise<QuantumProposal> {
  if (round === 1) return (await run.json<QuantumProposal>(`${dirOf(revision)}/proposal.json`)) ?? buildProposal(run, revision);
  const previous = await run.json<ReviewFile>(`${roundDir(revision, round - 1)}/review.json`);
  if (!previous) throw new QuantumRefused(`Round ${round - 1} has no review.`);
  return previous.state;
}

/** The characteristics of step 6 ranked from the requirements; nothing when the run has no valid input. */
async function rankingOf(run: RunHandle, revision: number): Promise<RankedCharacteristic[]> {
  const input = SystemInput.safeParse(await run.json('0-input/output.json'));
  return input.success ? rankCharacteristics(input.data, rankingRecords(await placedCharacteristics(run, revision, input.data))) : [];
}

interface Current { revision: number; rounds: RoundEntry[]; round: number; files: RoundFiles }

async function current(run: RunHandle): Promise<Current> {
  const revision = await acceptedRevision(run);
  const rounds = await roundsOf(run, revision);
  const round = rounds.at(-1)!.round;
  return { revision, rounds, round, files: await roundFiles(run, revision, round) };
}

/** The current round with its problem, or a refusal when the round has not been recorded yet. */
async function computed(run: RunHandle): Promise<Current & { problem: QuantumProblem; analysis: Analysis; options: OptionsFile }> {
  const c = await current(run);
  const { problem, analysis, options } = c.files;
  if (!problem || !analysis || !options) throw new QuantumRefused(`Round ${c.round} has not been recorded yet; submit its review first.`);
  return { ...c, problem: problem.problem, analysis, options };
}

const namesOf = (problem: QuantumProblem): Record<string, string> => Object.fromEntries(problem.components.map((c) => [c.id, c.name]));

function leaderOf(top: TopOption[]): Leader | null {
  const lead = top[0];
  return lead ? { id: lead.id, k: lead.groups.length, groups: lead.groups, groupNames: lead.groupNames, score: lead.score, origin: lead.origin } : null;
}

/** Revised Pareto options (acceptable first, taxed), the leader with its ties, and the rejected partitions. */
function ranked(problem: QuantumProblem, analysis: Analysis, origins: Record<string, Origin>) {
  const o = optimalOptions(problem, analysis, PREFS, RANKING, namesOf(problem), origins);
  return {
    top: o.top, leader: leaderOf(o.top), tiedWithLeader: o.tiedWithLeader, rejected: o.rejected,
    acceptance: { acceptable: o.acceptableCount, candidates: o.candidateCount, scope: o.scope } satisfies Acceptance,
  };
}

/** Feasible candidates keep their drivers only on the frontier: the full list can hold thousands of partitions. */
function stripped(analysis: Analysis): Analysis {
  const frontier = new Set(analysis.frontier.map((c) => c.id));
  return { ...analysis, feasible: analysis.feasible.map((c) => (frontier.has(c.id) ? c : { ...c, drivers: [] })) };
}

async function contextOf(run: RunHandle, c: Current & { problem: QuantumProblem }): Promise<QuantumContext> {
  const state = c.files.review!.state;
  let previousRound: QuantumContext['previousRound'] = null;
  if (c.round > 1) {
    const before = await run.json<OptionsFile>(`${roundDir(c.revision, c.round - 1)}/options.json`);
    previousRound = { round: c.round - 1, feedback: c.rounds.at(-1)!.feedback ?? '', leaderGroups: before?.leader?.groups ?? [] };
  }
  return { problem: c.problem, requirements: state.requirements, preferences: PREFS, ranking: RANKING, previousRound };
}

/** Runs one LLM call of the step with its artefacts in a scratch directory, then stores them under `path`. */
async function withScratch<T>(run: RunHandle, path: string, call: (artefactDir: string) => Promise<T>): Promise<T> {
  const scratch = new Scratch(run);
  const dir = scratch.dir(path);
  mkdirSync(dir, { recursive: true });
  try {
    return await call(dir);
  } finally {
    await scratch.flush().catch((error) => console.error(error));
    scratch.dispose();
  }
}

/** A call that returned nothing and a blocking transport finding: the provider failed. */
function providerFailure(findings: Finding[], empty: boolean): QuantumLlmFailed | null {
  const blocking = findings.find((f) => f.severity === 'blocking' && f.ruleId.startsWith('LLM-'));
  return empty && blocking ? new QuantumLlmFailed(`The model gave no usable answer: ${blocking.message}`, findings) : null;
}

// ------------------------------------------------------------------ the reviewer's actions

/** Records the current round's review: the reviewed problem, the solver's analysis and its top options. */
export async function recordRound(run: RunHandle, review: RoundReview, now = new Date()): Promise<QuantumStatus> {
  const c = await current(run);
  if (c.files.review) throw new QuantumRefused(`Round ${c.round} is already recorded; start a new round to change it.`);
  const prefill = await prefillOf(run, c.revision, c.round);
  const state = applyReview(prefill, review);
  const { problem, findings } = normalizeProblem(problemOf(state));
  const analysis = analyze(problem, PREFS, RANKING);
  const lead = ranked(problem, analysis, {});
  const ranking = await rankingOf(run, c.revision);
  const sensitivity = labelSensitivity(problem, { top: lead.top, scope: lead.acceptance.scope }, PREFS, RANKING);
  const options: OptionsFile = { ...lead, labelSensitivity: sensitivity, origins: {}, partitions: null, count: null };
  const findingsOnCount = lead.leader ? labelFindings(problem, lead.leader.k, sensitivity) : [];
  const dir = roundDir(c.revision, c.round);
  await run.write([
    ...(c.round === 1 ? [{ path: `${dirOf(c.revision)}/proposal.json`, kind: 'json' as const, value: prefill }] : []),
    ...(c.round === 1 && !c.rounds[0]!.startedAt
      ? [{ path: `${dirOf(c.revision)}/rounds.json`, kind: 'json' as const, value: { rounds: [{ round: 1, startedAt: now.toISOString(), feedback: null }] } }]
      : []),
    { path: `${dir}/review.json`, kind: 'json', value: { review, state, recordedAt: now.toISOString(), ranking } satisfies ReviewFile },
    { path: `${dir}/problem.json`, kind: 'json', value: { problem, digest: problemDigest(problem), findings } satisfies ProblemFile },
    { path: `${dir}/analysis.json`, kind: 'json', value: { ...stripped(analysis), findings: [...analysis.findings, ...findingsOnCount] } satisfies Analysis },
    { path: `${dir}/options.json`, kind: 'json', value: options },
  ]);
  return quantumStatus(run, now);
}

/** One LLM call proposing partitions (once per round); the proposals join the solver's candidates. */
export async function runPartitions(run: RunHandle, options: LlmRunOptions = {}, now = new Date()): Promise<QuantumStatus> {
  const c = await computed(run);
  if (c.options.partitions) throw new QuantumRefused(`The partitions of round ${c.round} were already proposed.`);
  if (c.analysis.search.status === 'INFEASIBLE') throw new QuantumRefused(`No partition satisfies the hard rules of round ${c.round}; start a new round and change them.`);
  const deps = { ...DEFAULT_DEPS, ...options.deps };
  const ctx = await contextOf(run, c);
  const result = await withScratch(run, `${roundDir(c.revision, c.round)}/partitions`, (artefactDir) =>
    deps.proposePartitions(ctx, { artefactDir, useCache: options.useCache ?? true }));
  const failed = providerFailure(result.findings, result.proposals.length === 0);
  if (failed) throw failed;
  const combined = combine(c.problem, PREFS, RANKING, c.analysis, result.proposals);
  const revised = ranked(c.problem, combined.analysis, combined.origins);
  const next: OptionsFile = {
    ...c.options, ...revised, origins: combined.origins,
    partitions: {
      // `combine` compares with Studio's leader; the reviewer's leader is the revised one.
      summary: { ...combined.summary, llmAgreesWithLeader: revised.leader?.origin === 'BOTH' }, usage: result.usage, at: now.toISOString(),
      findings: [...result.findings, ...combined.analysis.findings.filter((f) => f.ruleId === RULES.PARTITION_DROPPED)],
    },
  };
  await run.writeJson(`${roundDir(c.revision, c.round)}/options.json`, next);
  return quantumStatus(run, now);
}

/** One LLM call proposing quantum counts (once per round); the guard caps them and code builds options A/B/C. */
export async function runCount(run: RunHandle, options: LlmRunOptions = {}, now = new Date()): Promise<QuantumStatus> {
  const c = await computed(run);
  if (c.options.count) throw new QuantumRefused(`The quantum count of round ${c.round} was already proposed.`);
  const leaderCount = c.options.leader?.k;
  if (!leaderCount) throw new QuantumRefused(`No partition satisfies the hard rules of round ${c.round}; start a new round and change them.`);
  const deps = { ...DEFAULT_DEPS, ...options.deps };
  const ctx = { ...await contextOf(run, c), leaderCount };
  const result = await withScratch(run, `${roundDir(c.revision, c.round)}/count`, (artefactDir) =>
    deps.proposeCounts(ctx, { artefactDir, useCache: options.useCache ?? true }));
  const failed = providerFailure(result.findings, !result.record?.proposals.length);
  if (failed) throw failed;
  const record = result.record ?? { proposals: [], signals: signals(c.problem) };
  // The candidates the leader was chosen from: the stored analysis is the search's, without the partitions only the LLM found.
  const llmOnly = [...c.options.top, ...c.options.rejected ?? []].filter((o) => o.origin === 'LLM').map((o) => makeCandidate(c.problem, o.id, o.groups, PREFS));
  const best = revisedBestByCount(c.problem, { feasible: [...c.analysis.feasible, ...llmOnly], feasibleCount: c.analysis.feasibleCount }, PREFS, RANKING);
  const countOptions = threeOptions(c.problem, record, PREFS, namesOf(c.problem), RANKING, leaderCount, { leaderGroups: c.options.leader?.groups, best });
  const next: OptionsFile = {
    ...c.options, count: { record, options: countOptions, leaderCount, findings: result.findings, usage: result.usage, at: now.toISOString() },
  };
  await run.writeJson(`${roundDir(c.revision, c.round)}/options.json`, next);
  return quantumStatus(run, now);
}

/**
 * One LLM call listing the user interfaces (web, mobile, admin, public API…) with what each manages and calls, and
 * what each data store manages (once per round). Information for the reviewer: it changes no cost and no candidate.
 */
export async function runSurfaces(run: RunHandle, options: LlmRunOptions = {}, now = new Date()): Promise<QuantumStatus> {
  const c = await computed(run);
  if (c.options.surfaces) throw new QuantumRefused(`The interfaces and stores of round ${c.round} were already described.`);
  const deps = { ...DEFAULT_DEPS, ...options.deps };
  const input = SystemInput.safeParse(await run.json('0-input/output.json'));
  const purposes = Object.fromEntries(list(await revisionComponents(run, c.revision)).map((x) => [String(x.id), typeof x.purpose === 'string' ? x.purpose : '']));
  const ctx = { ...await contextOf(run, c), actors: input.success ? input.data.actors : [], purposes };
  const result = await withScratch(run, `${roundDir(c.revision, c.round)}/surfaces`, (artefactDir) =>
    deps.proposeSurfaces(ctx, { artefactDir, useCache: options.useCache ?? true }));
  const failed = providerFailure(result.findings, result.record === null);
  if (failed) throw failed;
  if (!result.record) throw new QuantumLlmFailed('The model gave no usable answer.', result.findings);
  const next: OptionsFile = { ...c.options, surfaces: { record: result.record, findings: result.findings, usage: result.usage, at: now.toISOString() } };
  await run.writeJson(`${roundDir(c.revision, c.round)}/options.json`, next);
  return quantumStatus(run, now);
}

/** The guard on the reviewer's partition (possibly an edited option A/B/C); the latest one of the round is kept. */
export async function checkPartition(
  run: RunHandle, request: { groups: string[][]; baseOption?: OptionLabel | null }, now = new Date(),
): Promise<{ guard: GuardResult; findings: Finding[]; status: QuantumStatus }> {
  const c = await computed(run);
  const countOptions = c.options.count?.options ?? [];
  const base = request.baseOption ?? null;
  if (base && !countOptions.some((o) => o.option === base)) throw new QuantumBadRequest(`Option ${base} does not exist in round ${c.round}.`);
  const guard = verifyPartition(c.problem, request.groups, PREFS, countOptions, base, now);
  await run.writeJson(`${roundDir(c.revision, c.round)}/guard.json`, guard);
  return { guard, findings: guardFindings(guard), status: await quantumStatus(run, now) };
}

/** Confirms the partition the guard last checked in the current round, with who decided and why. */
export async function confirmPartition(
  run: RunHandle, request: { groups: string[][]; actor: string; rationale: string }, now = new Date(),
): Promise<QuantumStatus> {
  const c = await computed(run);
  const result = confirmSelection(c.problem, c.files.guard, request.groups, request, now);
  if (!result.ok) throw new QuantumRefused(result.error);
  await run.writeJson(`${dirOf(c.revision)}/selection.json`, { ...result.selection, round: c.round } satisfies StoredSelection);
  return quantumStatus(run, now);
}

/** Starts round r + 1 from round r's review, with the reviewer's feedback. */
export async function startNextRound(run: RunHandle, feedback: string, now = new Date()): Promise<QuantumStatus> {
  const c = await current(run);
  const text = feedback.trim();
  if (!text) throw new QuantumBadRequest('Say what the next round should change.');
  if (text.length > MAX_FEEDBACK_CHARS) throw new QuantumBadRequest(`The feedback is longer than ${MAX_FEEDBACK_CHARS} characters.`);
  if (!c.files.review) throw new QuantumRefused(`Round ${c.round} has not been recorded yet; submit its review first.`);
  if (c.round >= MAX_ROUNDS) throw new QuantumRefused(`Stage 4.5 allows at most ${MAX_ROUNDS} rounds.`);
  const rounds = c.rounds[0]!.startedAt ? c.rounds : [{ ...c.rounds[0]!, startedAt: c.files.review.recordedAt }];
  await run.writeJson(`${dirOf(c.revision)}/rounds.json`, { rounds: [...rounds, { round: c.round + 1, startedAt: now.toISOString(), feedback: text }] });
  return quantumStatus(run, now);
}

// ------------------------------------------------------------------ the selection, for stage 4.6

/** The latest recorded round's problem (the one a selection is rechecked against). */
async function latestProblem(run: RunHandle, revision: number, rounds: RoundEntry[]) {
  for (const { round } of [...rounds].reverse()) {
    const files = await roundFiles(run, revision, round);
    if (files.problem) return { round, files };
  }
  return null;
}

export interface ConfirmedQuantum {
  revision: number;
  selection: StoredSelection;
  /** The reviewed problem of the selection's round. */
  problem: QuantumProblem;
  /** The reviewed state of that round (step 2 data policies, labels, edges as reviewed). */
  state: QuantumProposal;
}

/** The confirmed selection of `revision` when it is still CURRENT; otherwise a refusal that says why. */
export async function confirmedQuantum(run: RunHandle, revision: number): Promise<ConfirmedQuantum> {
  const selection = await run.json<StoredSelection>(`${dirOf(revision)}/selection.json`);
  if (!selection) throw new QuantumRefused(`Stage 4.5 has no confirmed quantum selection for revision ${revision} yet; confirm one, or give the groups by hand.`);
  const latest = await latestProblem(run, revision, await roundsOf(run, revision));
  if (!latest?.files.problem) throw new QuantumRefused(`Stage 4.5 has no recorded round for revision ${revision}.`);
  const result = recheck(latest.files.problem.problem, selection, PREFS, latest.files.options?.count?.options ?? []);
  if (result?.status !== 'CURRENT') {
    throw new QuantumRefused(`The quantum selection of round ${selection.round} is STALE: round ${latest.round} changed the problem after it was confirmed. Confirm a partition again in stage 4.5.`);
  }
  const files = selection.round === latest.round ? latest.files : await roundFiles(run, revision, selection.round);
  if (!files.problem || !files.review) throw new QuantumRefused(`Round ${selection.round} of stage 4.5 is missing its review.`);
  return { revision, selection, problem: files.problem.problem, state: files.review.state };
}

// ------------------------------------------------------------------ status for the UI

export interface RoundView {
  round: number;
  startedAt: string | null;
  /** The feedback that started this round; null for round 1. */
  feedback: string | null;
  review: ReviewFile | null;
  problem: ProblemFile | null;
  analysis: {
    search: SearchStatus;
    enumerated: number | null;
    feasibleCount: number | null;
    frontierSize: number;
    conflicts: { witness: ConflictWitness; text: string }[];
    findings: Finding[];
  } | null;
  /**
   * Top options (solver, LLM or both), the leader, how many candidates tie with it on the five axes and the tax, and
   * every kept LLM partition by candidate id with its title and text (each is also in `top` or `rejected`).
   * `labelSensitivity`: which labels the leader's count rests on; null when not known, and in older rounds.
   */
  options: {
    top: TopOption[]; leader: Leader | null; tiedWithLeader: number; llm: (Origin & { id: string })[];
    rejected: TopOption[]; acceptance: Acceptance | null; labelSensitivity: LabelSensitivity | null;
  } | null;
  partitions: OptionsFile['partitions'];
  /** The count record and options A/B/C. */
  count: OptionsFile['count'];
  /** User interfaces and store duties described by the LLM; null until asked. */
  surfaces: NonNullable<OptionsFile['surfaces']> | null;
  guard: GuardResult | null;
}

export interface QuantumStatus {
  /** The model's revision; null when the run has no model yet. */
  revision: number | null;
  /** Whether that revision has a Human Review "accept"; 4.5 works only on an accepted revision. */
  accepted: boolean;
  /** Why nothing can be done yet; null when the current round can go on. */
  reason: string | null;
  maxRounds: number;
  currentRound: number;
  /** The prefill of the current round. */
  proposal: QuantumProposal | null;
  /** Step 6 characteristics ranked from the requirements (most important first), with the evidence of each rank, as of now. */
  characteristicRanking: RankedCharacteristic[];
  rounds: RoundView[];
  selection: StoredSelection | null;
  /** The selection against the latest recorded round: CURRENT, or STALE with the guard re-run. */
  recheck: Recheck;
}

function roundView(entry: RoundEntry, files: RoundFiles): RoundView {
  const a = files.analysis;
  return {
    round: entry.round, startedAt: entry.startedAt || files.review?.recordedAt || null, feedback: entry.feedback,
    review: files.review, problem: files.problem,
    analysis: a ? {
      search: a.search, enumerated: a.enumerated, feasibleCount: a.feasibleCount, frontierSize: a.frontier.length,
      conflicts: a.conflicts.map((w) => ({ witness: w, text: describeConflict(w) })), findings: a.findings,
    } : null,
    options: files.options ? {
      top: files.options.top, leader: files.options.leader, tiedWithLeader: files.options.tiedWithLeader,
      rejected: files.options.rejected ?? [], acceptance: files.options.acceptance ?? null, labelSensitivity: files.options.labelSensitivity ?? null,
      llm: Object.entries(files.options.origins).filter(([, o]) => o.origin !== 'SOLVER').map(([id, o]) => ({ id, ...o })),
    } : null,
    partitions: files.options?.partitions ?? null,
    count: files.options?.count ?? null,
    surfaces: files.options?.surfaces ?? null,
    guard: files.guard,
  };
}

const empty = (revision: number | null, accepted: boolean, reason: string): QuantumStatus =>
  ({ revision, accepted, reason, maxRounds: MAX_ROUNDS, currentRound: 1, proposal: null, characteristicRanking: [], rounds: [], selection: null, recheck: null });

export async function quantumStatus(run: RunHandle, now = new Date()): Promise<QuantumStatus> {
  const revision = await currentRevision(run);
  if (revision === null) return empty(null, false, 'The run has no component model; finish the pipeline first.');
  if (!(await isAccepted(run, revision))) return empty(revision, false, `Revision ${revision} has no Human Review "accept"; accept it in stage 4.4 first.`);
  const entries = await roundsOf(run, revision);
  const files = await Promise.all(entries.map((e) => roundFiles(run, revision, e.round)));
  const rounds = entries.map((e, i) => roundView(e, files[i]!));
  const currentRound = entries.at(-1)!.round;
  let proposal: QuantumProposal | null = null;
  let reason: string | null = null;
  try {
    proposal = await prefillOf(run, revision, currentRound);
  } catch (error) {
    if (!(error instanceof QuantumRefused)) throw error;
    reason = error.message;
  }
  const characteristicRanking = await rankingOf(run, revision);
  const selection = await run.json<StoredSelection>(`${dirOf(revision)}/selection.json`);
  const latest = [...files].reverse().find((f) => f.problem);
  const checked = selection && latest?.problem ? recheck(latest.problem.problem, selection, PREFS, latest.options?.count?.options ?? [], now) : null;
  return { revision, accepted: true, reason, maxRounds: MAX_ROUNDS, currentRound, proposal, characteristicRanking, rounds, selection: selection ?? null, recheck: checked };
}
