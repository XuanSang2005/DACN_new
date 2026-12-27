import type { Finding } from './run';

// Stage 4.5, quantum identification (src/steps/11-quantum/contract.ts, src/pipeline/quantum-proposal.ts,
// src/pipeline/quantum-run.ts), as GET/POST /api/cases/:case/runs/:run/quantum… return it. Only the fields
// the screens read are mirrored.

/** ISO/IEC 25010:2023 product quality characteristics. */
export const ISO25010 = [
  'Functional suitability', 'Performance efficiency', 'Compatibility', 'Interaction capability',
  'Reliability', 'Security', 'Maintainability', 'Flexibility', 'Safety',
] as const;
export type Iso25010 = (typeof ISO25010)[number];

export const EDGE_MODES = ['SYNC', 'ASYNC', 'UNKNOWN'] as const;
export type EdgeMode = (typeof EDGE_MODES)[number];
export type OptionLabel = 'A' | 'B' | 'C';

export interface QuantumComponent { id: string; name: string }

export interface ProposalEdge {
  id: string;
  source: string;
  target: string;
  capability: string;
  /** The relationship's mode in the DACN model (sync, async, unknown). */
  dacnMode: string;
  sourceRequirementIds: string[];
  basis: string;
  rationale: string | null;
  /** The mode the solver uses this round. */
  mode: EdgeMode;
}

export interface ProposalStore {
  id: string;
  name: string;
  members: string[];
  /** Step 2 policy: keep_shared, splittable or unknown. */
  dacnPolicy: string;
  policyReason: string | null;
  proposedPolicy: 'KEEP_SHARED' | 'SPLITTABLE';
  /** Confirmed by the reviewer as a hard KEEP_SHARED rule. */
  keepShared: boolean;
}

export interface ProposalLabel {
  characteristicId: string;
  quality: string;
  name: string;
  iso: Iso25010 | null;
  componentIds: string[];
  apply: boolean;
  /** Why it is suggested on a component that holds no operation of the need; null when it is not, absent in older rounds. */
  note?: string | null;
}

export interface KeepApartPair { left: string; right: string; basis: string }

/** `systemWide`: step 4 maps it to the system as a whole; absent otherwise, and in rounds recorded before 2026-12-27. */
export interface QuantumRequirement { id: string; kind: 'FR' | 'NFR' | 'CONSTRAINT'; text: string; componentIds: string[]; systemWide?: boolean }

/** The prefill of a round, and the reviewed state a recorded round keeps. */
export interface QuantumProposal {
  revision: number;
  components: QuantumComponent[];
  externalSystems: QuantumComponent[];
  edges: ProposalEdge[];
  stores: ProposalStore[];
  labels: ProposalLabel[];
  keepApart: KeepApartPair[];
  requirements: QuantumRequirement[];
  notes: string[];
}

/** POST .../quantum/rounds. */
export interface RoundReviewBody {
  modes?: Record<string, EdgeMode>;
  labels?: { characteristicId: string; iso: Iso25010 | null; componentIds: string[]; apply: boolean }[];
  keepShared?: Record<string, boolean>;
  keepApart?: KeepApartPair[];
  actor: string;
  rationale: string;
}

export interface AxisVector { syncCross: number; dataSplit: number; asyncShared: number; characteristicSpread: number; characteristicMix: number }

export type Origin = 'SOLVER' | 'LLM' | 'BOTH';

/** Why a partition is unacceptable or taxed (src/steps/11-quantum/contract.ts `Violation`). */
export type ViolationKind = 'SYNC_CUT' | 'AVOIDABLE_MIX' | 'UNKNOWN_CUT' | 'FORCED_MIX' | 'UNKNOWN_MIX' | 'ASYNC_KEPT';
export interface Violation { kind: ViolationKind; unacceptable: boolean; subject: string; components: string[]; quanta: number[]; units: number; tax: number }
export interface Acceptability { acceptable: boolean; tax: number; taxedScore: number; violations: Violation[] }

export interface TopOption {
  rank: number; id: string; origin: Origin; pareto: boolean;
  groups: string[][]; groupNames: string[][]; score: number; vector: AxisVector;
  rationale: string | null; tradeoff: string | null;
  /** Absent in rounds recorded before the revised Pareto. */
  acceptability?: Acceptability;
}

export interface LlmOrigin { id: string; origin: Origin; llmIds: string[]; title?: string | null; rationale?: string | null; tradeoff?: string | null }

export interface Leader { id: string; k: number; groups: string[][]; groupNames: string[][]; score: number; origin: Origin }

/**
 * Which labels the leader's number of quanta rests on (src/steps/11-quantum/contract.ts): the (component, characteristic)
 * pairs checked, and those without which the leader would have `k` quanta instead, lowest first.
 */
export interface LabelSensitivity {
  checked: number;
  changes: { componentId: string; characteristic: string; labelIds: string[]; k: number }[];
}

export interface CountCriterion { ruleId: string; assessment: string; evidenceIds: string[] }

/** `raised`: characteristics-first warnings on this count (absent in counts recorded before QUANTUM-COUNT-CH4@3). */
export interface CountProposal { llmCount: number; guardedCount: number; guardReason: string; criteria: CountCriterion[]; rationale: string; checks: string[]; raised?: string[] }

/** Characteristics first: quanta the sets need, how many SYNC lets be kept apart, and the SYNC clusters that join different sets. */
export interface CharacteristicFacts {
  quantaNeeded: number;
  quantaReachable: number;
  conflicts: { components: string[]; sets: { characteristics: string[]; components: string[] }[]; links: string[]; directLinks: number }[];
}

/** The LLM's own characteristics-first reading. */
export interface CharacteristicAnalysis { characteristicSetsNeeded: number | null; syncBlocksSplit: boolean | null; explanation: string; evidenceIds: string[] }

/** The count record; the characteristics-first fields are absent in counts recorded before QUANTUM-COUNT-CH4@3. */
export interface CountRecord { proposals: CountProposal[]; characteristics?: CharacteristicFacts; analysis?: CharacteristicAnalysis | null; raised?: string[] }

export interface CountOption {
  option: OptionLabel; k: number; id: string; groups: string[][]; groupNames: string[][]; score: number; vector: AxisVector;
  status: string; sources: string[]; guardOk: boolean; checks: string[]; tradeoff: string;
  /** The revised ranking's verdict on the partition (`guardOk` is about the count only); absent in counts recorded before it was added. */
  acceptability?: Acceptability;
}

export interface SearchStatus {
  backend: 'EXHAUSTIVE' | 'EXHAUSTIVE_BLOCKS' | 'BOUNDED_SEARCH';
  status: 'OPTIMAL' | 'FEASIBLE' | 'INFEASIBLE';
  completeFeasibleSet: boolean;
  optimalityProven: boolean;
  blocks: number;
  budgetExhausted?: boolean;
}

export interface GuardResult {
  groups: string[][];
  k: number;
  checkedAt: string;
  digest: string;
  status: 'PASSED' | 'PASSED_WITH_WARNINGS' | 'BLOCKED';
  blocking: string[];
  warnings: string[];
  score?: number;
  vector?: AxisVector;
  /** Whether the partition breaks a quantum rule; absent when its shape was blocked, and in older checks. */
  acceptability?: Acceptability;
  baseOption?: OptionLabel | null;
  modified?: boolean;
  deltaVsBase?: string[];
}

export interface QuantumSelection {
  id: string; option: OptionLabel | null; modified: boolean; groups: string[][]; k: number; score: number; vector: AxisVector;
  guardStatus: 'PASSED' | 'PASSED_WITH_WARNINGS'; guardWarnings: string[]; actor: string; rationale: string; recordedAt: string; round: number;
}

export type Recheck = null | { status: 'CURRENT'; guard: null } | { status: 'STALE'; guard: GuardResult };

export interface RoundView {
  round: number;
  startedAt: string | null;
  /** The feedback that started this round; null for round 1. */
  feedback: string | null;
  /** `ranking`: the characteristics as they ranked when the round was recorded; absent in rounds recorded before it was kept. */
  review: { review: RoundReviewBody; state: QuantumProposal; recordedAt: string; ranking?: RankedCharacteristic[] } | null;
  problem: { digest: string; findings: Finding[] } | null;
  analysis: {
    search: SearchStatus;
    enumerated: number | null;
    feasibleCount: number | null;
    frontierSize: number;
    conflicts: { text: string }[];
    findings: Finding[];
  } | null;
  /** `llm`: every kept LLM partition by candidate id (P### when the solver found it too, else LLM-nn), with its text. */
  options: {
    top: TopOption[]; leader: Leader | null; tiedWithLeader: number; llm: LlmOrigin[];
    /**
     * Unacceptable partitions Studio or the LLM offered (empty in older rounds). `scope` FOUND_POOL: only the partitions
     * the search kept were ranked, so the leader is the best found, not proven (absent in older rounds).
     */
    rejected: TopOption[]; acceptance: { acceptable: number; candidates: number; scope?: 'ALL' | 'FOUND_POOL' } | null;
    /** Null when it was not worked out: no leader, a leader that is only the best found, or an older round. */
    labelSensitivity: LabelSensitivity | null;
  } | null;
  partitions: { summary: { solverCandidates: number; llmProposed: number; llmValid: number; agreements: string[]; llmOnly: string[]; llmAgreesWithLeader: boolean }; findings: Finding[]; at: string } | null;
  count: { record: CountRecord; options: CountOption[]; leaderCount: number; findings: Finding[]; at: string } | null;
  /** User interfaces and store duties (third LLM call); null until asked. */
  surfaces: { record: SurfacesRecord; findings: Finding[]; at: string } | null;
  guard: GuardResult | null;
}

export interface QuantumStatus {
  revision: number | null;
  accepted: boolean;
  /** Why nothing can be done yet; null when the current round can go on. */
  reason: string | null;
  maxRounds: number;
  currentRound: number;
  proposal: QuantumProposal | null;
  /** Step 6 characteristics ranked from the requirements as of now, most important first (src/pipeline/characteristic-ranking.ts). */
  characteristicRanking: RankedCharacteristic[];
  rounds: RoundView[];
  selection: QuantumSelection | null;
  recheck: Recheck;
}

/** One quality kind of step 6, ranked by: BA priority, structural records, NFR/constraint sources, measurable sources, components. */
export interface RankedCharacteristic {
  rank: number; quality: string; iso: string | null; role: 'driving' | 'secondary' | 'beyond' | 'implicit';
  priority: 'must' | 'should' | 'could' | null; architectural: number; records: number; sources: string[];
  measurable: string[]; components: string[]; characteristicIds: string[]; names: string[]; tiedWithNext: boolean; flags: string[];
}

export type InterfaceKind = 'web' | 'mobile' | 'admin' | 'public_api' | 'cli' | 'device' | 'other' | 'unknown';

/**
 * One user interface (src/steps/11-quantum/contract.ts `UserInterface`); characteristics/syncCalls/separable are code-derived.
 * `separable` is null when not known: no call, or a call of UNKNOWN mode.
 */
export interface UserInterface {
  id: string; kind: InterfaceKind; name: string; basis: 'explicit' | 'inferred' | 'unknown'; actors: string[]; purpose: string; manages: string[];
  calls: { componentId: string; mode: 'SYNC' | 'ASYNC' | 'UNKNOWN' }[]; evidenceIds: string[];
  characteristics: string[]; syncCalls: number; separable: boolean | null;
}

/** What one data store manages; `ownerComponentId` is null when the owner is not known; `issues` are the code's checks against the model. */
export interface StoreDuty {
  storeId: string; name: string; manages: string; entities: string[]; ownerComponentId: string | null;
  writerIds: string[]; readerIds: string[]; evidenceIds: string[]; issues: string[];
}

export interface SurfacesRecord { interfaces: UserInterface[]; stores: StoreDuty[]; undescribedStores: string[] }

export interface GuardResponse { guard: GuardResult; findings: Finding[]; status: QuantumStatus }
