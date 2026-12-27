import { z } from 'zod';
import { Finding } from '../../contracts/finding.js';

// Stage 4.5, quantum identification (ADR 0006). A port of the Quantum Studio core (Python,
// `quantum_tradeoff.py`, `quantum_count.py`, `studio_conflicts.py`): the solver sees only a
// QuantumProblem built by the pipeline from the accepted revision. Field names follow Studio's
// records in camelCase.

/** ISO/IEC 25010:2023 product quality characteristics (Studio `studio_quality.py`). */
export const ISO25010 = z.enum([
  'Functional suitability', 'Performance efficiency', 'Compatibility', 'Interaction capability',
  'Reliability', 'Security', 'Maintainability', 'Flexibility', 'Safety',
]);
export type ISO25010 = z.infer<typeof ISO25010>;

export const EdgeMode = z.enum(['SYNC', 'ASYNC', 'UNKNOWN']);
export type EdgeMode = z.infer<typeof EdgeMode>;

export const StorePolicy = z.enum(['KEEP_SHARED', 'SPLITTABLE']);
export type StorePolicy = z.infer<typeof StorePolicy>;

export const QuantumComponent = z.object({ id: z.string().min(1), name: z.string() });
export type QuantumComponent = z.infer<typeof QuantumComponent>;

/** A dependency. SYNC costs when cut, ASYNC costs when kept inside one quantum, UNKNOWN costs nothing. */
export const QuantumEdge = z.object({
  /** Shown in guard warnings and cited by the count LLM (Studio: `E<n>`, 1-based). */
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  mode: EdgeMode,
  weight: z.number().int().min(0).default(1),
  /** Hard co-location of both ends; only meaningful for SYNC. */
  localTransaction: z.boolean().default(false),
  basis: z.string().default(''),
});
export type QuantumEdge = z.infer<typeof QuantumEdge>;

/** A data store. KEEP_SHARED with two or more members is a hard co-location; otherwise a split costs `weight × (quanta − 1)`. */
export const QuantumStore = z.object({
  id: z.string().min(1),
  name: z.string(),
  members: z.array(z.string()).min(1),
  policy: StorePolicy,
  weight: z.number().int().min(0).default(1),
  basis: z.string().default(''),
});
export type QuantumStore = z.infer<typeof QuantumStore>;

export const KeepApart = z.object({ left: z.string().min(1), right: z.string().min(1), basis: z.string().default('') });
export type KeepApart = z.infer<typeof KeepApart>;

export const QuantumProblem = z.object({
  components: z.array(QuantumComponent).min(1),
  edges: z.array(QuantumEdge).default([]),
  stores: z.array(QuantumStore).default([]),
  keepApart: z.array(KeepApart).default([]),
  /**
   * The characteristic profile: component id → labels. ADR 0006 uses `"<ISO> · <characteristic id>"`; Studio uses
   * `"<ISO> · <requirement id>"` and manual labels. Two labels are the same characteristic when the part before
   * `" · "` is: spread and mix, the characteristic sets and the count signals all drop the suffix (Studio's spread and
   * mix compare whole labels, ADR 0019).
   */
  labels: z.record(z.string(), z.array(z.string())).default({}),
});
export type QuantumProblem = z.infer<typeof QuantumProblem>;
export type QuantumProblemInput = z.input<typeof QuantumProblem>;

/** Weights of the five axes; one weight is shared by spread and mix (Studio `Preferences`). */
export const Preferences = z.object({
  sync: z.number().int().min(0).max(10).default(3),
  data: z.number().int().min(0).max(10).default(6),
  asyncSeam: z.number().int().min(0).max(10).default(1),
  characteristics: z.number().int().min(0).max(10).default(2),
});
export type Preferences = z.infer<typeof Preferences>;
export const DEFAULT_PREFERENCES: Preferences = { sync: 3, data: 6, asyncSeam: 1, characteristics: 2 };

export const Ranking = z.enum(['WEIGHTED', 'SYNC_FIRST', 'CHARACTERISTIC_FIRST']);
export type Ranking = z.infer<typeof Ranking>;

export const HardConstraintKind = z.enum(['KEEP_APART', 'LOCAL_TRANSACTION', 'KEEP_SHARED']);
export const HardConstraint = z.object({
  kind: HardConstraintKind,
  /** Index into keepApart, edges or stores. */
  index: z.number().int(),
  components: z.array(z.string()),
  basis: z.string(),
});
export type HardConstraint = z.infer<typeof HardConstraint>;

/** (sync_cross, data_split, async_shared, characteristic_spread, characteristic_mix). */
export const Vector = z.tuple([z.number().int(), z.number().int(), z.number().int(), z.number().int(), z.number().int()]);
export type Vector = z.infer<typeof Vector>;

/** One contribution to a cost axis (Studio `CostDriver`). `quanta` are 1-based group numbers in `groups` order. */
export const CostDriver = z.object({
  axis: z.number().int().min(0).max(4),
  subject: z.string(),
  components: z.array(z.string()),
  quanta: z.array(z.number().int()),
  units: z.number().int(),
});
export type CostDriver = z.infer<typeof CostDriver>;

/**
 * A scored partition. Ids: `P###` = 1-based index in the restricted-growth enumeration of all partitions
 * (≤ 8 components, as Studio); `X-<16 hex>` above 8 components (see `candidateId` in costs.ts);
 * `LLM-<nn>` for an LLM proposal. Groups: enumeration order up to 8 components, string-sorted above.
 */
export const Candidate = z.object({
  id: z.string(),
  groups: z.array(z.array(z.string())),
  vector: Vector,
  score: z.number().int(),
  k: z.number().int(),
  drivers: z.array(CostDriver),
});
export type Candidate = z.infer<typeof Candidate>;

/** Score interval when every UNKNOWN edge may be SYNC or ASYNC (Studio `score_bounds`). */
export const ScoreBounds = z.object({
  lower: z.number().int(),
  upper: z.number().int(),
  unresolvedEdges: z.number().int(),
  conditionalEdges: z.number().int(),
});
export type ScoreBounds = z.infer<typeof ScoreBounds>;

const RuleRef = z.object({ kind: HardConstraintKind, index: z.number().int(), components: z.array(z.string()) });

/** INFEASIBLE explanation: a KEEP_APART pair and the shortest chain of co-location rules between its ends. */
export const ConflictWitness = z.object({
  separation: RuleRef,
  path: z.array(z.object({ from: z.string(), to: z.string(), rule: RuleRef })),
});
export type ConflictWitness = z.infer<typeof ConflictWitness>;

export const SearchStatus = z.object({
  /** EXHAUSTIVE: ≤ 8 components, every partition. EXHAUSTIVE_BLOCKS: every partition of the must-link blocks. BOUNDED_SEARCH: above 11 blocks. */
  backend: z.enum(['EXHAUSTIVE', 'EXHAUSTIVE_BLOCKS', 'BOUNDED_SEARCH']),
  status: z.enum(['OPTIMAL', 'FEASIBLE', 'INFEASIBLE']),
  completeFeasibleSet: z.boolean(),
  frontierScope: z.enum(['GLOBAL', 'FOUND_POOL']),
  optimalityProven: z.boolean(),
  infeasibilityProof: z.string().optional(),
  /** Number of must-link blocks the search placed (= components up to 8). */
  blocks: z.number().int(),
  /** Search nodes visited (bounded search). */
  nodes: z.number().int().optional(),
  /** The node or time budget stopped the search before it finished. */
  budgetExhausted: z.boolean().optional(),
  /** EXHAUSTIVE_BLOCKS: some frontier vectors had more tied partitions than are listed. */
  frontierTiesCapped: z.boolean().optional(),
  elapsedMs: z.number().optional(),
});
export type SearchStatus = z.infer<typeof SearchStatus>;

export const Analysis = z.object({
  /** Partitions visited: all partitions up to 8 components (Studio), feasible block partitions above; null for the bounded search. */
  enumerated: z.number().int().nullable(),
  /** Feasible partitions found in total (may exceed `feasible.length` above 8 components). */
  feasibleCount: z.number().int().nullable(),
  /** Up to 8 components: every feasible partition in enumeration order. Above: the kept pool (frontier members, best per k, top 5, seeds). */
  feasible: z.array(Candidate),
  frontier: z.array(Candidate),
  ranked: z.array(Candidate),
  search: SearchStatus,
  conflicts: z.array(ConflictWitness),
  findings: z.array(Finding),
});
export type Analysis = z.infer<typeof Analysis>;

export const BestStatus = z.enum(['EXHAUSTIVE_OPTIMAL', 'SEARCH_OPTIMAL', 'SEARCH_FEASIBLE', 'NOT_FOUND_IN_BUDGET', 'INFEASIBLE']);
export type BestStatus = z.infer<typeof BestStatus>;
export interface BestWithCount { candidate: Candidate | null; status: BestStatus }

// ---------------------------------------------------------------- quantum count (Studio `quantum_count.py`)

/** Chapter 4 rules the count LLM cites (ids and texts verbatim from Studio `SLIDE_RULES`). */
export const SLIDE_RULES = [
  { id: 'S69-DEFINITION', slide: 69, text: 'An architecture quantum is an independently deployable artifact with high functional cohesion and synchronous dynamic coupling. Components that call each other synchronously belong to the same quantum.' },
  { id: 'S69-SCOPE', slide: 69, text: 'The quantum defines the scope of architecture characteristics. If the system can manage with a single quantum (one set of architecture characteristics), a monolith offers many advantages.' },
  { id: 'S69-DIFFERING', slide: 69, text: 'Differing architecture characteristics for components require a distributed architecture (more than one quantum) to accommodate them.' },
  { id: 'S72-OWN-DATA', slide: 72, text: 'A part with its own users, its own user interface and its own data store, and no synchronous coupling to the rest (Operations Reporting in Sysops Squad), is a separate quantum.' },
  { id: 'S73-SHARED-DB', slide: 73, text: 'Components that share one database stay in one quantum; a further split needs each quantum to own its data.' },
  { id: 'S75-ASYNC-SPLIT', slide: 75, text: 'Asynchronous communication plus separated data stores (kept consistent by a sync process) allows splitting into more quanta; a synchronous call across the boundary does not.' },
  { id: 'S40-GRANULARITY', slide: 40, text: 'Too fine-grained (too many quanta) leads to too much communication between them; too coarse-grained leads to high internal coupling, hurting deployability and testability. No single correct answer; all options have trade-offs.' },
  { id: 'S17-LEAST-WORST', slide: 17, text: 'Everything is a trade-off: aim for the least worst architecture, not the best.' },
  { id: 'S19-KEEP-SIMPLE', slide: 19, text: 'Keep the list of driving characteristics short and the design simple; supporting too many characteristics adds complexity.' },
] as const;
export const SlideRuleId = z.enum(SLIDE_RULES.map((r) => r.id) as [typeof SLIDE_RULES[number]['id'], ...typeof SLIDE_RULES[number]['id'][]]);
export type SlideRuleId = z.infer<typeof SlideRuleId>;

export const CountSignals = z.object({
  syncClusters: z.array(z.array(z.string())),
  maxQuantaWithoutCuttingSync: z.number().int(),
  maxQuantaIfUnknownEdgesAreSync: z.number().int(),
  clusterCharacteristics: z.array(z.array(z.string())),
  componentsByCharacteristicSet: z.array(z.object({ characteristics: z.array(z.string()), components: z.array(z.string()) })),
  distinctComponentCharacteristicSets: z.number().int(),
  dataStoreCount: z.number().int(),
  storesSpanningClusters: z.array(z.string()),
  keepApartPairs: z.number().int(),
  minQuanta: z.number().int(),
  edges: z.object({ SYNC: z.number().int(), ASYNC: z.number().int(), UNKNOWN: z.number().int() }),
});
export type CountSignals = z.infer<typeof CountSignals>;

export const CountCriterion = z.object({ ruleId: SlideRuleId, assessment: z.string(), evidenceIds: z.array(z.string()) });
export type CountCriterion = z.infer<typeof CountCriterion>;

/** A SYNC cluster joining components with different characteristic sets; `links` lists first the links whose two ends differ. */
export const CharacteristicConflict = z.object({
  components: z.array(z.string()),
  sets: z.array(z.object({ characteristics: z.array(z.string()), components: z.array(z.string()) })),
  links: z.array(z.string()),
  directLinks: z.number().int(),
});
export type CharacteristicConflict = z.infer<typeof CharacteristicConflict>;

/** Characteristics first (S69-SCOPE, S69-DIFFERING): quanta the sets need, how many SYNC lets be kept apart, and the conflicts. */
export const CharacteristicFacts = z.object({
  quantaNeeded: z.number().int(),
  quantaReachable: z.number().int(),
  conflicts: z.array(CharacteristicConflict),
});
export type CharacteristicFacts = z.infer<typeof CharacteristicFacts>;

/** The LLM's own characteristics-first reading (null fields: not given or not readable). */
export const CharacteristicAnalysis = z.object({
  characteristicSetsNeeded: z.number().int().nullable(),
  syncBlocksSplit: z.boolean().nullable(),
  explanation: z.string(),
  evidenceIds: z.array(z.string()),
});
export type CharacteristicAnalysis = z.infer<typeof CharacteristicAnalysis>;

/**
 * One count the LLM proposed (llmCount, criteria, rationale) with the guard's result (guardedCount, guardReason, checks)
 * and the characteristics-first raises (`raised`: the count misses the characteristic sets, or SYNC blocks them).
 */
export const CountProposal = z.object({
  llmCount: z.number().int(),
  guardedCount: z.number().int(),
  guardReason: z.string(),
  criteria: z.array(CountCriterion),
  rationale: z.string(),
  checks: z.array(z.string()),
  raised: z.array(z.string()).optional(),
});
export type CountProposal = z.infer<typeof CountProposal>;

/** `raised`: the conflicts between characteristics and SYNC, and where the LLM's analysis disagrees with the code. */
export const CountRecord = z.object({
  proposals: z.array(CountProposal),
  signals: CountSignals,
  characteristics: CharacteristicFacts.optional(),
  analysis: CharacteristicAnalysis.nullable().optional(),
  raised: z.array(z.string()).optional(),
});
export type CountRecord = z.infer<typeof CountRecord>;

export const AXIS_KEYS = ['syncCross', 'dataSplit', 'asyncShared', 'characteristicSpread', 'characteristicMix'] as const;
export const AxisVector = z.object({
  syncCross: z.number().int(), dataSplit: z.number().int(), asyncShared: z.number().int(),
  characteristicSpread: z.number().int(), characteristicMix: z.number().int(),
});
export type AxisVector = z.infer<typeof AxisVector>;

export const OptionLabel = z.enum(['A', 'B', 'C']);
export type OptionLabel = z.infer<typeof OptionLabel>;

export const CountOption = z.object({
  option: OptionLabel,
  k: z.number().int(),
  id: z.string(),
  /** Members string-sorted, groups sorted by first member. */
  groups: z.array(z.array(z.string())),
  groupNames: z.array(z.array(z.string())),
  score: z.number().int(),
  vector: AxisVector,
  status: BestStatus,
  /** Where the count comes from. What the LLM says of a count stays with its proposal: code picked these groups (ADR 0019). */
  sources: z.array(z.string()),
  /** The count passes the guard unchanged (ADR 0006: within both SYNC and cautious bounds and the KEEP_APART minimum). */
  guardOk: z.boolean(),
  /** The checks of the LLM proposal with this very count; none when the LLM did not propose it. */
  checks: z.array(z.string()),
  tradeoff: z.string(),
  /** The revised ranking's verdict on this partition (`guardOk` is about the count only); absent in options recorded before it. */
  acceptability: z.lazy(() => Acceptability).optional(),
});
export type CountOption = z.infer<typeof CountOption>;

export const GuardStatus = z.enum(['PASSED', 'PASSED_WITH_WARNINGS', 'BLOCKED']);
export type GuardStatus = z.infer<typeof GuardStatus>;

/** The guard on a (possibly edited) partition. score/vector/baseOption/modified/deltaVsBase are absent when the shape is blocked. */
export const GuardResult = z.object({
  groups: z.array(z.array(z.string())),
  k: z.number().int(),
  inputDigest: z.string(),
  checkedAt: z.string(),
  /** SHA-256 of the canonical JSON of {input: inputDigest, groups}. */
  digest: z.string(),
  status: GuardStatus,
  blocking: z.array(z.string()),
  warnings: z.array(z.string()),
  score: z.number().int().optional(),
  vector: AxisVector.optional(),
  /** Revised Pareto verdict of the checked partition (absent when the shape is blocked, or in older guards). */
  acceptability: z.lazy(() => Acceptability).optional(),
  baseOption: OptionLabel.nullable().optional(),
  modified: z.boolean().optional(),
  deltaVsBase: z.array(z.string()).optional(),
});
export type GuardResult = z.infer<typeof GuardResult>;

export const Selection = z.object({
  id: z.string(),
  option: OptionLabel.nullable(),
  modified: z.boolean(),
  groups: z.array(z.array(z.string())),
  k: z.number().int(),
  score: z.number().int(),
  vector: AxisVector,
  guardStatus: z.enum(['PASSED', 'PASSED_WITH_WARNINGS']),
  guardWarnings: z.array(z.string()),
  guardDigest: z.string(),
  inputDigest: z.string(),
  actor: z.string(),
  rationale: z.string(),
  recordedAt: z.string(),
  provenance: z.literal('HUMAN_DECISION'),
});
export type Selection = z.infer<typeof Selection>;

export type Recheck = null | { status: 'CURRENT'; guard: null } | { status: 'STALE'; guard: GuardResult };

// ---------------------------------------------------------------- step 6 pool (Studio `studio_hybrid.py`)

/** An LLM partition proposal after normalize and the checks of step.ts (`proposePartitions`); groups in component input order. */
export const LlmPartition = z.object({
  id: z.string(),
  groups: z.array(z.array(z.string())),
  title: z.string().nullable().default(null),
  rationale: z.string().nullable().default(null),
  tradeoff: z.string().nullable().default(null),
  /** Ids of components, edges, stores and requirements the proposal cites (unknown ids already dropped). */
  evidenceIds: z.array(z.string()).default([]),
});
export type LlmPartition = z.infer<typeof LlmPartition>;

export const Origin = z.object({
  origin: z.enum(['SOLVER', 'LLM', 'BOTH']),
  llmIds: z.array(z.string()),
  title: z.string().nullable().optional(),
  rationale: z.string().nullable().optional(),
  tradeoff: z.string().nullable().optional(),
});
export type Origin = z.infer<typeof Origin>;

/**
 * What makes a partition unacceptable or taxed (costs.ts `acceptability`). UNACCEPTABLE: SYNC_CUT (a SYNC dependency
 * crosses quanta, against S69-DEFINITION) and AVOIDABLE_MIX (one quantum holds SYNC clusters whose characteristic
 * sets differ, against S69-DIFFERING, although putting them apart cuts no SYNC and no further UNKNOWN dependency).
 * Taxed but acceptable: UNKNOWN_CUT (a dependency of unknown mode crosses quanta, taxed as if SYNC). Notes, already in
 * the score: FORCED_MIX (SYNC itself joins different sets: the conflict raised by the count), UNKNOWN_MIX (different
 * sets joined inside the quantum only by dependencies of unknown mode: the split would cut one, which the count guard
 * refuses, so the mix is not avoidable until the mode is known) and ASYNC_KEPT (an ASYNC seam between two SYNC
 * clusters kept inside one quantum).
 */
export const VIOLATION_KINDS = ['SYNC_CUT', 'AVOIDABLE_MIX', 'UNKNOWN_CUT', 'FORCED_MIX', 'UNKNOWN_MIX', 'ASYNC_KEPT'] as const;
export const Violation = z.object({
  kind: z.enum(VIOLATION_KINDS),
  unacceptable: z.boolean(),
  /** Edge id or characteristic sets concerned, readable. */
  subject: z.string(),
  components: z.array(z.string()),
  /** 1-based quantum numbers in the candidate's group order. */
  quanta: z.array(z.number().int()),
  units: z.number().int(),
  /** Added to the weighted score; 0 for notes already counted in the score. */
  tax: z.number().int(),
});
export type Violation = z.infer<typeof Violation>;

export const Acceptability = z.object({
  acceptable: z.boolean(),
  tax: z.number().int(),
  /** Weighted score + tax: the cost the revised ranking uses. */
  taxedScore: z.number().int(),
  violations: z.array(Violation),
});
export type Acceptability = z.infer<typeof Acceptability>;

/** One row of the top-N candidate list (Studio `options`, returned to DACN as `QuantumOption`). */
export const TopOption = z.object({
  rank: z.number().int(),
  id: z.string(),
  origin: z.enum(['SOLVER', 'LLM', 'BOTH']),
  pareto: z.boolean(),
  groups: z.array(z.array(z.string())),
  groupNames: z.array(z.array(z.string())),
  score: z.number().int(),
  vector: AxisVector,
  rationale: z.string().nullable(),
  tradeoff: z.string().nullable(),
  /** Revised ranking only (`optimalOptions`); Studio's `topOptions` leaves it out. */
  acceptability: Acceptability.optional(),
});
export type TopOption = z.infer<typeof TopOption>;

/**
 * Which labels the leader's number of quanta rests on (ADR 0017; solver.ts `labelSensitivity`). `checked`: the (component,
 * characteristic) pairs tried, each taken off alone. `changes`: the pairs without which the leader has another number of
 * quanta, `k`, lowest first; `labelIds` are the ids of the labels taken off (`"<characteristic> · <id>"`).
 */
export const LabelSensitivity = z.object({
  checked: z.number().int(),
  changes: z.array(z.object({
    componentId: z.string(), characteristic: z.string(), labelIds: z.array(z.string()), k: z.number().int(),
  })),
});
export type LabelSensitivity = z.infer<typeof LabelSensitivity>;

export interface Combined {
  analysis: Analysis;
  origins: Record<string, Origin>;
  summary: { solverCandidates: number; llmProposed: number; llmValid: number; agreements: string[]; llmOnly: string[]; llmAgreesWithLeader: boolean };
}

// ---------------------------------------------------------------- the two LLM calls (step.ts)

/** A requirement as the LLM calls see it: the components it is mapped to, or that it is on the system as a whole (step 4). */
export interface QuantumRequirement { id: string; kind: 'FR' | 'NFR' | 'CONSTRAINT'; text: string; componentIds: string[]; systemWide?: boolean }

/** Everything the two LLM calls of a round read. */
export interface QuantumContext {
  /** The problem after the round review. */
  problem: QuantumProblem;
  requirements: QuantumRequirement[];
  preferences: Preferences;
  ranking: Ranking;
  /** The reviewer's feedback on the previous round and that round's leading partition; null in round 1. */
  previousRound: { round: number; feedback: string; leaderGroups: string[][] } | null;
}

const enumOf = (values: readonly string[]) => z.enum([...new Set(values)] as [string, ...string[]]);

/** Ids an LLM answer may cite: components, edges (`E<n>`), stores, requirements; each once, in that order. */
export function evidenceIds(ctx: Pick<QuantumContext, 'problem' | 'requirements'>): string[] {
  const { problem } = ctx;
  return [...new Set([...problem.components.map((c) => c.id), ...problem.edges.map((e) => e.id), ...problem.stores.map((s) => s.id), ...ctx.requirements.map((r) => r.id)])];
}

/** Quantum labels offered to the partition call: Q1..Qn for n components. */
export const quantumLabels = (n: number): string[] => Array.from({ length: n }, (_, i) => `Q${i + 1}`);

/**
 * Schema of one partition call (Studio `STUDIO-QUANTUM-PARTITION@4` without nested arrays): a partition is a
 * list of SYNC cluster → quantum label assignments (cluster ids `S<n>`, costs.ts `syncClusters` order), so a
 * SYNC dependency cannot be cut; normalize.ts expands the clusters and rebuilds the groups. DACN deviation from
 * Studio @3, which assigned components (a 4B model cut SYNC in 3 of 4 live proposals). Studio's maxItems 1
 * is in the prompt only (the provider subset has no bounds).
 */
export function buildPartitionSchema(clusterIds: readonly string[], labels: readonly string[], evidence: readonly string[]) {
  return z.strictObject({
    candidates: z.array(z.strictObject({
      title: z.string(),
      rationale: z.string(),
      tradeoff: z.string(),
      assignments: z.array(z.strictObject({ clusterId: enumOf(clusterIds), quantum: enumOf(labels) })),
      evidenceIds: z.array(enumOf(evidence)),
    })),
  });
}

/**
 * Schema of the count call (Studio `QUANTUM-COUNT-CH4@3`: the characteristic analysis first, `syncBlocksSplit` as yes/no since
 * booleans are outside the provider subset). The count is an enum of strings "1".."n" (an
 * integer with bounds is outside the provider subset; a string enum is accepted by Kimi and Claude);
 * normalize.ts turns it back into a number.
 */
export function buildCountSchema(componentCount: number, evidence: readonly string[]) {
  return z.strictObject({
    characteristicAnalysis: z.strictObject({
      characteristicSetsNeeded: enumOf(Array.from({ length: componentCount }, (_, i) => String(i + 1))),
      syncBlocksSplit: z.enum(['yes', 'no']),
      explanation: z.string(),
      evidenceIds: z.array(enumOf(evidence)),
    }),
    proposals: z.array(z.strictObject({
      quantumCount: enumOf(Array.from({ length: componentCount }, (_, i) => String(i + 1))),
      criteria: z.array(z.strictObject({ ruleId: SlideRuleId, assessment: z.string(), evidenceIds: z.array(enumOf(evidence)) })),
      rationale: z.string(),
    })),
  });
}

// ---------------------------------------------------------------- the surfaces call (user interfaces and data stores)

/** What kind of user interface a part of the system offers. `unknown` is never offered to the LLM; normalize maps an odd value to it. */
export const InterfaceKind = z.enum(['web', 'mobile', 'admin', 'public_api', 'cli', 'device', 'other', 'unknown']);
export type InterfaceKind = z.infer<typeof InterfaceKind>;
const OFFERED_KINDS = InterfaceKind.options.filter((k) => k !== 'unknown');

/**
 * explicit: a requirement states this interface and the entry cites it; inferred: the LLM judged it likely from
 * the requirements. `unknown` is never offered to the LLM; normalize maps an odd value to it.
 */
export const SurfaceBasis = z.enum(['explicit', 'inferred', 'unknown']);
export type SurfaceBasis = z.infer<typeof SurfaceBasis>;
const OFFERED_BASES = SurfaceBasis.options.filter((b) => b !== 'unknown');
/** What the surfaces call answers for a store owner the listed facts do not show; normalize turns it into a null owner. */
export const UNKNOWN_OWNER = 'unknown';

/**
 * One user interface (web app, mobile app, admin console, public API, CLI, device). The LLM gives kind…evidenceIds;
 * code gives the id (`UI-<n>`) and the three derived fields: the characteristic labels of the components it calls
 * (what a split of this interface would touch), its SYNC calls, and whether it could be split off without cutting one
 * (`separable`: true with at least one call and none SYNC or UNKNOWN, false with a SYNC call, null when not known).
 */
export const UserInterface = z.object({
  id: z.string(),
  kind: InterfaceKind,
  name: z.string(),
  basis: SurfaceBasis,
  actors: z.array(z.string()),
  purpose: z.string(),
  /** What the users manage through it, one task or object per entry. */
  manages: z.array(z.string()),
  calls: z.array(z.object({ componentId: z.string(), mode: EdgeMode })),
  evidenceIds: z.array(z.string()),
  characteristics: z.array(z.string()),
  syncCalls: z.number().int(),
  separable: z.boolean().nullable(),
});
export type UserInterface = z.infer<typeof UserInterface>;

/**
 * What one data store manages. `ownerComponentId` is null when the owner is not known (the LLM answered `unknown`,
 * or named a component that is not in the input). Code adds `issues`: the owner is not a member, writers or readers
 * outside the store's members.
 */
export const StoreDuty = z.object({
  storeId: z.string(),
  name: z.string(),
  manages: z.string(),
  entities: z.array(z.string()),
  ownerComponentId: z.string().nullable(),
  writerIds: z.array(z.string()),
  readerIds: z.array(z.string()),
  evidenceIds: z.array(z.string()),
  issues: z.array(z.string()),
});
export type StoreDuty = z.infer<typeof StoreDuty>;

/** The surfaces answer after normalize and the checks; `undescribedStores` are stores the LLM left out. */
export const SurfacesRecord = z.object({
  interfaces: z.array(UserInterface),
  stores: z.array(StoreDuty),
  undescribedStores: z.array(z.string()),
});
export type SurfacesRecord = z.infer<typeof SurfacesRecord>;

/** The surfaces call reads the round context plus the actors of the input and each component's purpose. */
export interface SurfacesContext extends QuantumContext {
  actors: string[];
  /** Component id → its purpose (step 3); may be empty. */
  purposes: Record<string, string>;
}

/** Schema of the surfaces call: nested lists of flat objects, enums for every id; a store owner may be `unknown`. */
export function buildSurfacesSchema(componentIds: readonly string[], storeIds: readonly string[], actors: readonly string[], evidence: readonly string[]) {
  const actorList = actors.length ? z.array(enumOf(actors)) : z.array(z.string());
  return z.strictObject({
    interfaces: z.array(z.strictObject({
      kind: enumOf(OFFERED_KINDS),
      name: z.string(),
      basis: enumOf(OFFERED_BASES),
      actors: actorList,
      purpose: z.string(),
      manages: z.array(z.string()),
      calls: z.array(z.strictObject({ componentId: enumOf(componentIds), mode: z.enum(['SYNC', 'ASYNC']) })),
      evidenceIds: z.array(enumOf(evidence)),
    })),
    stores: z.array(z.strictObject({
      storeId: storeIds.length ? enumOf(storeIds) : z.string(),
      manages: z.string(),
      entities: z.array(z.string()),
      ownerComponentId: enumOf([...componentIds, UNKNOWN_OWNER]),
      writerIds: z.array(enumOf(componentIds)),
      readerIds: z.array(enumOf(componentIds)),
      evidenceIds: z.array(enumOf(evidence)),
    })),
  });
}
