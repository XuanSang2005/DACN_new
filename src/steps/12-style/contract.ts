import { z } from 'zod';

// Stage 4.6, architecture style selection (style report v0.13, compatibility v3, Beta scale).
// Input: the stage 4.5 hand-off (report 4.5, Figure 4.5): quanta with their characteristic sets S_q and reviewed
// weights w_q,c, plus edges, stores and must-links. Stage 4.6 derives no weight of its own (no S0) and computes no
// structural fit: stage 4.5 already grouped the components on that structure.
// Output: the top 3 system styles (L1), one style per quantum (L2) for each, ranked as bundles,
// whether the evidence is enough to recommend one, L2-V review cards, and the architect's decision.
// No LLM: every number is computed from the datasets in knowledge/style-selection/. Numbered 12:
// artefacts 10-llm-review (4.4) and 11-quantum (4.5) belong to the stages before it.

export const STYLES = [
  'layered', 'modular_monolith', 'pipeline', 'microkernel', 'service_based',
  'event_driven', 'space_based', 'orchestration_soa', 'microservices',
] as const;
export const Style = z.enum(STYLES);
export type Style = z.infer<typeof Style>;

/** S1: styles that can hold more than one quantum (Richards & Ford 2020, number of quanta). */
export const DISTRIBUTED_L1: readonly Style[] = ['service_based', 'event_driven', 'space_based', 'microservices'];
/** S1: a quantum cannot itself be a microservices system. */
export const L2_STYLES: readonly Style[] = STYLES.filter((s) => s !== 'microservices');
/** S1 deployment-unit gate: the styles that deploy one quantum as several units. */
export const MULTI_UNIT_L2: readonly Style[] = ['service_based', 'event_driven', 'space_based', 'orchestration_soa'];

/** One characteristic c ∈ S_q of a quantum, as the stage 4.5 hand-off gives it (report 4.5 steps 6–7). */
export const CharacteristicInput = z.object({
  /** ISO 25010 sub-characteristic, a book row or a custom name; normalised to snake_case. */
  name: z.string().min(1),
  /** The reviewed weight w_q,c. Gate B requires Σ_c w_q,c = 1; a scope that does not sum to 1 is rescaled with a warning. */
  weight: z.number().positive(),
  /** Must-have: cannot be traded away by a weighted score (S2 veto). */
  mandatory: z.boolean().default(false),
});
export type CharacteristicInput = z.infer<typeof CharacteristicInput>;

/** Facts for practice guidelines and case similarity (`q.*` namespace), e.g. workflow_shape, team_scale, data_topology. */
const Facts = z.record(z.string(), z.unknown()).default({});

export const QuantumInput = z.object({
  id: z.string().min(1),
  label: z.string().default(''),
  characteristics: z.array(CharacteristicInput).default([]),
  profile: Facts,
  /** S1.2: only an APPROVED hard constraint removes L2 styles; UNDER_REVIEW only warns. */
  deploymentUnits: z.object({
    value: z.enum(['single', 'multiple', 'either', 'unknown']),
    status: z.enum(['APPROVED', 'UNDER_REVIEW']),
  }).optional(),
});
export type QuantumInput = z.infer<typeof QuantumInput>;

export const StyleInput = z.object({
  system: z.object({ id: z.string().min(1), name: z.string().default('') }),
  /** `q.*` facts at system scope. */
  profile: Facts,
  /** `org.*` facts [Architect: A5]: recorded, and read only by practice guidelines. */
  org: Facts,
  /** `system.*` facts (greenfield, current_style). */
  facts: Facts,
  quanta: z.array(QuantumInput).min(1),
  /** Runtime edges, for the structure flags. from = to is an edge inside one quantum; from ≠ to crosses quanta. */
  edges: z.array(z.object({ from: z.string(), to: z.string(), mode: z.enum(['SYNC', 'ASYNC', 'UNKNOWN']) })).default([]),
  /** Data stores and the quanta that use them. */
  stores: z.array(z.object({ id: z.string(), policy: z.enum(['KEEP_SHARED', 'SPLITTABLE', 'UNKNOWN']), quanta: z.array(z.string()).min(1) })).default([]),
  /** Local-transaction must-links: the quanta of their two ends (the same id twice when inside one quantum). */
  mustLinks: z.array(z.object({ id: z.string(), quanta: z.tuple([z.string(), z.string()]) })).default([]),
  gaps: z.array(z.object({
    id: z.string(),
    blocking: z.boolean(),
    quanta: z.array(z.string()).default([]),
    description: z.string().default(''),
  })).default([]),
  /**
   * The architect's reason to rank the distributed styles although the system has one quantum, which S1 leaves out by
   * default (ADR 0021). It becomes an assumption of the result. Read with one quantum only: several rank them anyway.
   */
  distributed: z.object({ reason: z.string().trim().min(1) }).optional(),
});
export type StyleInput = z.infer<typeof StyleInput>;

// L2-V review [Architect: A7], report 3.5.1.

export const REVIEW_ANSWERS = ['fits_naturally', 'extra_effort', 'risky', 'should_not'] as const;
export const ReviewAnswerValue = z.enum(REVIEW_ANSWERS);
export type ReviewAnswerValue = z.infer<typeof ReviewAnswerValue>;
export const REASON_CODES = ['AGREE', 'RC1', 'RC2', 'RC3', 'RC4', 'RC5', 'RC6'] as const;

export const ReviewAnswer = z.object({
  l1: Style,
  quantumId: z.string(),
  /** The L2 style the card proposed; the answer is about this pair. */
  l2: Style,
  answer: ReviewAnswerValue,
  reasons: z.array(z.object({ code: z.enum(REASON_CODES), text: z.string().default('') })).min(1),
  confidence: z.enum(['guess', 'fairly_sure', 'very_sure']),
  /** project: rerun L2 with the override now. shared: queue a proposal for the expert panel. */
  scope: z.enum(['project', 'shared']),
  /** A style the architect picks instead, when the answer changes the choice. */
  alternative: Style.nullable().default(null),
  explanation: z.string().default(''),
});
export type ReviewAnswer = z.infer<typeof ReviewAnswer>;
export const ReviewAnswers = z.object({ answers: z.array(ReviewAnswer) });

// Architect decision [Architect: A6].

export const DecisionRequest = z.object({
  /** HUMAN_NO_STYLE: the architect goes on without a style, the way forward when there is no bundle or too little evidence for one. */
  decision: z.enum(['HUMAN_APPROVED', 'HUMAN_REJECTED', 'HUMAN_NO_STYLE']),
  /** The L1 style of the chosen bundle; required for an approval. */
  l1: Style.nullable().default(null),
  comment: z.string().default(''),
});
export type DecisionRequest = z.infer<typeof DecisionRequest>;

export interface DecisionRecord {
  id: string;
  decision: DecisionRequest['decision'];
  l1: Style | null;
  comment: string | null;
  /** Hash of the recommendation the decision was made on. */
  recommendationHash: string;
  decidedAt: string;
}

// Output records.

/** handoff: w_q,c of one quantum as stage 4.5 gave it. quanta_mean: the system scope, the mean of the quanta's weights. */
export type WeightProvenance = 'handoff' | 'quanta_mean';

export interface WeightedCharacteristic {
  name: string;
  mandatory: boolean;
  weight: number;
}

export interface ScopeWeights {
  scope: 'system' | string;
  provenance: WeightProvenance;
  characteristics: WeightedCharacteristic[];
}

export interface Contribution {
  char: string;
  w: number;
  score: number;
  n: number;
  sources: string[];
}

export interface S2Row { style: Style; fit: number; vetoedBy: string | null; kept: boolean }

export interface L1Row {
  style: Style;
  rank: number;
  /** U_L1 = U_char on the system weights: no structural fit term. */
  uL1: number;
  n: number;
  flags: string[];
  contributions: Contribution[];
}

export interface L2Candidate { style: Style; fit: number; c: number; final: number; cOverridden: boolean }

export interface QuantumChoice {
  quantumId: string;
  /** Null when no L2 style is admissible (finding STEP12-NO-L2). */
  best: L2Candidate | null;
  runnerUp: L2Candidate | null;
  candidates: L2Candidate[];
  excluded: Style[];
  /** The architect picked this style on the review card instead of the computed best. */
  forced: boolean;
  flags: string[];
}

export interface Bundle {
  id: string;
  rank: number;
  l1: Style;
  uL1: number;
  /** Mean best Final over the evaluated quanta; null when no quantum could be evaluated (then B = U_L1). */
  q: number | null;
  b: number;
  coherence: number;
  distinctL2: number;
  quanta: QuantumChoice[];
  flags: string[];
}

export interface CardCheck { id: string; via: string; question: string; status: string; answer: string }

export interface ReviewCard {
  id: string;
  l1: Style;
  quantumId: string;
  proposed: Style;
  characteristics: { name: string; weight: number }[];
  checks: CardCheck[];
  conflicts: number;
  sourceSupport: boolean;
  /** What each answer would change: the style the quantum would get, and whether that leaves a tie. */
  whatIf: { answer: ReviewAnswerValue; value: number; chosen: Style; tie: boolean }[];
  alternatives: { style: Style; final: number; fit: number; c: number }[];
  moreAlternatives: number;
  excluded: Style[];
  /** E20: an answer would change the choice, or the pair has no source support. */
  required: boolean;
  answered: boolean;
}

// Style combinations per level (ADR 0011) ---------------------------------------------------------

/** 1 = the system, 2 = one quantum, 3+ = inside one deployment unit of the level above. */
export type LevelScope = 'system' | 'quantum' | 'unit';

export interface StyleCombination {
  /** 1 to E24 K_max styles, sorted by id. */
  styles: Style[];
  /** Σ_c w_c · aggregate over members of score(s, c). */
  fit: number;
  /** Intra-level fit: how well the members work together (1 for one style). */
  cohesion: number;
  /** Inter-level fit with the combination one level up (1 at level 1). */
  cross: number;
  final: number;
  /** For each characteristic, the member that serves it best and its score. */
  servedBy: { char: string; w: number; style: Style; score: number }[];
}

export interface LevelNode {
  level: number;
  scope: LevelScope;
  /** 'system', a quantum id, or `${quantumId}/unit`. */
  scopeId: string;
  /** Null when no combination is admissible here (finding STEP12-NO-COMBINATION). */
  chosen: StyleCombination | null;
  /** The next best admissible combinations, best first. */
  alternatives: StyleCombination[];
  /** Why the descent stops below this node; null when it has children. */
  stop: 'atomic' | 'max_depth' | 'no_combination' | null;
  children: LevelNode[];
}

export interface CombinationPlan {
  id: string;
  rank: number;
  /** B = μ·Final(level 1) + (1 − μ)·mean over quanta of the mean Final along the quantum's path. */
  b: number;
  root: LevelNode;
}

/** Why the first bundle is no recommendation: how much of what matters here sources rate its system style on (ADR 0021). */
export interface ThinEvidence {
  /** The system style of the first bundle. */
  style: Style;
  /** The share of the system weight on characteristics this style itself is rated on. A rating of another style does not count. */
  ratedShare: number;
  /** The share a recommendation needs (E25). */
  minShare: number;
  /** The characteristics nothing rates this style on: there it scores the neutral 0.5. */
  unrated: string[];
}

export interface StyleRecommendation {
  /**
   * NOT_ENOUGH_EVIDENCE: the styles are ranked, but sources rate the first one on too little of the weight to recommend
   * it (`evidence` says how little). INCOMPATIBLE: there is no ranking.
   */
  state: 'RECOMMENDED' | 'NOT_ENOUGH_EVIDENCE' | 'INCOMPATIBLE';
  system: { id: string; name: string };
  assumptions: string[];
  /** The weights each scope used: the quanta's from the hand-off, the system's derived from them. */
  weights: ScopeWeights[];
  insufficientQuanta: string[];
  s1: {
    l1Candidates: Style[];
    l2Excluded: Record<string, Style[]>;
    /** The system styles left out because one quantum is one unit to deploy (ADR 0021); absent when none is. */
    notConsidered?: { reason: 'ONE_QUANTUM'; styles: Style[] };
  };
  s2: { coverage: number; advisory: boolean; rows: S2Row[] };
  l1: L1Row[];
  top3: Style[];
  bundles: Bundle[];
  /** Plans of style combinations per level, from distributed down to atomic (ADR 0011). */
  combinations: CombinationPlan[];
  cards: ReviewCard[];
  /** Shared-scope review answers queued for the expert panel. */
  proposals: ReviewAnswer[];
  diagnostics: {
    sourceAgreement: Record<string, number | null>;
    weightSensitivity: number | null;
    /** Share of (π, μ) sweep settings that keep the bundle order. */
    bundleOrderStability: number | null;
    guidelinesNotEvaluated: number;
  };
  params: Record<string, number>;
  /** Only with NOT_ENOUGH_EVIDENCE. */
  evidence?: ThinEvidence;
}
