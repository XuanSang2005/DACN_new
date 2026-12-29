import type { Finding } from './run';

// Stage 4.6, architecture style selection (src/steps/12-style/contract.ts, src/pipeline/style-run.ts), as
// GET/POST /api/cases/:case/runs/:run/style return it. Only the fields the screen reads are mirrored.

export const STYLES = [
  'layered', 'modular_monolith', 'pipeline', 'microkernel', 'service_based',
  'event_driven', 'space_based', 'orchestration_soa', 'microservices',
] as const;
export type Style = (typeof STYLES)[number];

export const REVIEW_ANSWERS = ['fits_naturally', 'extra_effort', 'risky', 'should_not'] as const;
export type ReviewAnswerValue = (typeof REVIEW_ANSWERS)[number];
export const REASON_CODES = ['AGREE', 'RC1', 'RC2', 'RC3', 'RC4', 'RC5', 'RC6'] as const;
export type ReasonCode = (typeof REASON_CODES)[number];
export const CONFIDENCES = ['guess', 'fairly_sure', 'very_sure'] as const;
export type Confidence = (typeof CONFIDENCES)[number];
export const SCOPES = ['project', 'shared'] as const;
export type AnswerScope = (typeof SCOPES)[number];

/** The architect's answer on one review card (L2-V); the server checks it and reports findings. */
export interface ReviewAnswer {
  l1: Style;
  quantumId: string;
  /** The L2 style the card proposed when it was answered. */
  l2: Style;
  answer: ReviewAnswerValue;
  reasons: { code: ReasonCode; text: string }[];
  confidence: Confidence;
  scope: AnswerScope;
  alternative: Style | null;
  explanation: string;
}

export interface L1Row { style: Style; rank: number; uL1: number; n: number; flags: string[] }
export interface L2Candidate { style: Style; fit: number; c: number; final: number; cOverridden: boolean }

export interface QuantumChoice {
  quantumId: string;
  /** Null when no L2 style is admissible (STEP12-NO-L2). */
  best: L2Candidate | null;
  /** The architect picked this style on a review card. */
  forced: boolean;
  flags: string[];
}

export interface Bundle { id: string; rank: number; l1: Style; uL1: number; q: number | null; b: number; quanta: QuantumChoice[]; flags: string[] }

export interface ReviewCard {
  id: string;
  l1: Style;
  quantumId: string;
  proposed: Style;
  characteristics: { name: string; weight: number }[];
  checks: { id: string; via: string; question: string; status: string; answer: string }[];
  conflicts: number;
  sourceSupport: boolean;
  whatIf: { answer: ReviewAnswerValue; value: number; chosen: Style; tie: boolean }[];
  alternatives: { style: Style; final: number; fit: number; c: number }[];
  moreAlternatives: number;
  required: boolean;
  answered: boolean;
}

export interface StyleRecommendation {
  /**
   * NOT_ENOUGH_EVIDENCE: the styles are ranked, but sources rate the first one on too little of what matters to recommend
   * it. INCOMPATIBLE: nothing is ranked.
   */
  state: 'RECOMMENDED' | 'NOT_ENOUGH_EVIDENCE' | 'INCOMPATIBLE';
  system: { id: string; name: string };
  assumptions: string[];
  /** Quanta with no characteristic a source rates: they get no style, so no bundle lists them. */
  insufficientQuanta: string[];
  /** `notConsidered`: the system styles left out because there is one quantum; absent when none is, and before 2026-12-29. */
  s1: { notConsidered?: { reason: 'ONE_QUANTUM'; styles: Style[] } };
  l1: L1Row[];
  top3: Style[];
  bundles: Bundle[];
  cards: ReviewCard[];
  /** Only with NOT_ENOUGH_EVIDENCE: the first style, the share of the weight sources rate it on, the share needed, and the qualities nothing rates it on. */
  evidence?: { style: Style; ratedShare: number; minShare: number; unrated: string[] };
}

export interface DecisionRecord {
  id: string;
  /** HUMAN_NO_STYLE: the architect went on without a style. */
  decision: 'HUMAN_APPROVED' | 'HUMAN_REJECTED' | 'HUMAN_NO_STYLE';
  l1: Style | null;
  comment: string | null;
  recommendationHash: string;
  decidedAt: string;
  /** Made on the result as it is now, and that result is not outdated: only then stage 4.7 takes an approval. */
  current: boolean;
}

export interface StyleProfileInfo { groupsFrom: 'stage_4_5' | 'given'; groups: string[][]; notes: string[]; computedAt: string }

export interface StyleStatus {
  revision: number | null;
  /** The revision has a Human Review "accept" (stage 4.4). */
  accepted: boolean;
  profile: StyleProfileInfo | null;
  /** `distributed`: why the distributed styles were ranked with one quantum. */
  input: { quanta?: { id: string; label?: string }[]; distributed?: { reason: string } } | null;
  answers: ReviewAnswer[];
  recommendation: StyleRecommendation | null;
  /** Why the result does not rest on what stage 4.5 confirms now; null when it does, or when nothing is confirmed there yet. */
  outdated: string | null;
  findings: Finding[];
  decisions: DecisionRecord[];
}

/** What a computation is given: quanta by hand, else stage 4.5's selection; and why distributed styles are ranked with one quantum. */
export interface StyleComputeRequest { groups?: string[][]; distributed?: { reason: string } }
export interface StyleDecisionRequest { decision: DecisionRecord['decision']; l1: Style | null; comment: string }
export interface StyleDecisionResult { ok: boolean; record: DecisionRecord | null; findings: Finding[]; status: StyleStatus }
