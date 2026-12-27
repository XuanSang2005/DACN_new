import { z } from 'zod';
import type { Basis } from '../../contracts/model.js';

// Stage 4.7, system-wide architecture integration and validation (ADR 0007). Code only, no LLM.
// Input: plain data the pipeline assembles from a run (pipeline/integration-run.ts): the confirmed 4.5
// quanta with the reviewed problem (edges with mode, stores with policy, labels), the accepted model,
// the step 4/7 mapping, step 5 scenarios, every step 6 characteristic, the input's NFRs and constraints,
// open questions and the 4.6 decision if any. Output: integrated quanta, connectors between them,
// system obligations, scenario checks, ATAM-vocabulary check records and findings. Stage 4.8 reads
// `quanta` and `connectors` from 13-integration/rev-<n>/output.json: keep those field names.
// Numbered 13: 10-llm-review (4.4), 11-quantum (4.5) and 12-style (4.6) come before it.

export const STYLES = [
  'layered', 'modular_monolith', 'pipeline', 'microkernel', 'service_based',
  'event_driven', 'space_based', 'orchestration_soa', 'microservices',
] as const;
export const Style = z.enum(STYLES);
export type Style = z.infer<typeof Style>;

const Id = z.string().min(1);
const Ids = z.array(z.string()).default([]);

export const IntegrationInput = z.object({
  /** The accepted model revision the integration is about. */
  revision: z.number().int().min(0),
  /** The confirmed 4.5 selection (CURRENT when the pipeline assembled it). */
  selection: z.object({ id: Id, round: z.number().int(), groups: z.array(z.array(z.string())).min(1) }),
  components: z.array(z.object({ id: Id, name: z.string().default(''), kind: z.enum(['component', 'external_system']).catch('component') })).min(1),
  relationships: z.array(z.object({
    id: Id, from: Id, to: Id, capability: z.string().default(''),
    mode: z.enum(['sync', 'async', 'unknown']).catch('unknown'),
    sourceRequirementIds: Ids,
    basis: z.string().default('unknown'),
  })).default([]),
  /** The reviewed 4.5 edges of the selection's round; ids are relationship ids. */
  edges: z.array(z.object({ id: Id, source: Id, target: Id, mode: z.enum(['SYNC', 'ASYNC', 'UNKNOWN']).catch('UNKNOWN') })).default([]),
  /** The reviewed 4.5 stores: KEEP_SHARED when the reviewer confirmed it, SPLITTABLE for splittable step 2 data, else UNKNOWN. */
  stores: z.array(z.object({ id: Id, name: z.string().default(''), members: Ids, policy: z.enum(['KEEP_SHARED', 'SPLITTABLE', 'UNKNOWN']).catch('UNKNOWN') })).default([]),
  /** The reviewed 4.5 characteristic profile: component id → labels (`<ISO> · <characteristic id>`). */
  labels: z.record(z.string(), z.array(z.string())).default({}),
  mapping: z.array(z.object({ requirementId: Id, criterionIndex: z.number().int().nullable().default(null), status: z.string().default('unknown'), componentIds: Ids })).default([]),
  scenarios: z.array(z.object({
    id: Id, name: z.string().default(''), kind: z.string().default('unknown'),
    componentIds: Ids, relationshipIds: Ids, sourceRequirementIds: Ids,
    walkthrough: z.string().default(''), status: z.string().default('unknown'),
  })).default([]),
  /** Every step 6 characteristic, architectural or not. */
  characteristics: z.array(z.object({
    id: Id, quality: z.string().default('unknown'), name: z.string().default(''),
    sourceRequirementIds: Ids, componentIds: Ids, architectural: z.boolean().default(false),
    priority: z.string().nullable().default(null), question: z.string().nullable().default(null),
  })).default([]),
  requirements: z.array(z.object({
    id: Id, kind: z.enum(['FR', 'NFR', 'CONSTRAINT']), title: z.string().nullable().default(null), text: z.string().default(''),
    priority: z.string().nullable().default(null),
  })).default([]),
  /** design_preferences.metric_priorities of the input, highest first. */
  metricPriorities: Ids,
  openQuestions: z.array(z.object({
    id: Id, question: z.string().default(''), requirementIds: Ids, componentIds: Ids, relationshipIds: Ids,
    assumedAnswer: z.string().nullable().default(null), neededBy: z.string().default('unknown'),
  })).default([]),
  /** The 4.6 result: the approved bundle's style per quantum (component ids), or none. */
  style: z.object({
    status: z.enum(['approved', 'none']),
    decisionId: z.string().nullable().default(null),
    l1: Style.nullable().default(null),
    quanta: z.array(z.object({ componentIds: z.array(z.string()), style: Style })).default([]),
    /** Why there is no approved style, or what was left out. */
    note: z.string().default(''),
  }),
});
export type IntegrationInput = z.infer<typeof IntegrationInput>;
export type IntegrationInputRaw = z.input<typeof IntegrationInput>;

// ------------------------------------------------------------------ output records

export type Distribution = 'single_node' | 'multiple_nodes' | 'unknown';

export interface IntegratedQuantum {
  /** Q1..Qk in the order of the confirmed groups (as stage 4.6 numbers them). */
  id: string;
  componentIds: string[];
  /** The members' names joined with " + ". */
  name: string;
  style: Style | 'unknown';
  styleSource: 'approved_bundle' | 'none';
  /** From style_features.csv for the style; unknown without one. */
  distribution: Distribution;
  /** The reviewed 4.5 labels of the members (the quantum's characteristic profile). */
  labels: string[];
  /** Dependencies between its members: no connector carries them, and the system drawing says how many it leaves out. */
  relationshipIds: string[];
}

export type Communication = 'sync' | 'async' | 'unknown';
export type Consistency = 'atomic' | 'eventual' | 'unknown';
export type Coordination = 'orchestrated' | 'choreographed' | 'unknown';
export type ConnectorKind = 'call' | 'message' | 'shared_data' | 'unknown';

export interface Connector {
  /** X1.. in order of (fromQuantum, toQuantum, kind). */
  id: string;
  fromQuantum: string;
  toQuantum: string;
  communication: Communication;
  consistency: Consistency;
  coordination: Coordination;
  kind: ConnectorKind;
  /** Model relationships it carries (empty for shared_data). */
  relationshipIds: string[];
  /** Reviewed 4.5 edges it carries. */
  edgeIds: string[];
  /** Stores it touches. */
  storeIds: string[];
  sourceRequirementIds: string[];
  /** The strongest basis of the dependencies it carries (`explicit` wins); a shared store is read from step 2 data, so `inferred`. */
  evidence: Basis;
  /** One sentence per derived field: where it comes from. */
  basis: string;
  /** The saga of the three enums (Richards & Ford, Hard Parts ch. 12); null while one of them is unknown. */
  saga: SagaName | null;
}

export type ObligationStatus = 'assigned' | 'unassigned' | 'deployment' | 'unknown';

export interface SystemObligation {
  id: string;
  requirementId: string;
  kind: 'NFR' | 'CONSTRAINT';
  /** The quanta that carry it, or the whole system. */
  scope: string[] | 'system';
  status: ObligationStatus;
  characteristicIds: string[];
  basis: string;
}

/**
 * `carried`: connectors carry its dependencies between quanta. `no_dependency`: its components lie in several quanta, but it
 * names no dependency between them.
 */
export type ScenarioCheckStatus = 'local' | 'carried' | 'no_dependency' | 'unknown';

export interface ScenarioCheck {
  scenarioId: string;
  /** Quanta in the order the scenario lists its components, without repeats in a row. Neighbours need not depend on each other. */
  quantaPath: string[];
  /** Quantum pairs a dependency of the scenario crosses, as "Qa→Qb". */
  crossings: string[];
  /** Connectors that carry a crossing. */
  connectorIds: string[];
  /** Sync connectors among them. */
  syncCrossings: number;
  status: ScenarioCheckStatus;
}

export type AtamKind = 'risk' | 'non_risk' | 'sensitivity_point' | 'tradeoff_point';
export type CheckFamily = 'reflexion' | 'mismatch' | 'quality' | 'readiness';

/** A finding with the id the review refers to, its check family, ATAM label and (mismatch only) the suggested bridge. */
export interface IntegrationFinding {
  /** F1.. in the order the checks run; stable for the same input. */
  id: string;
  ruleId: string;
  severity: 'blocking' | 'warning' | 'info';
  path: string;
  message: string;
  recordId?: string;
  family: CheckFamily;
  atamKind: AtamKind;
  /** Text only: a bridge from Garlan et al. (1995); a bridge component goes back to step 7. */
  bridge: string | null;
  /** Quanta, connectors, scenarios, characteristics, requirements it concerns. A question is named by `recordId` only: stored runs have questions Q1, Q2, ... */
  relatedIds: string[];
}

/** One check in ATAM vocabulary (SEI CMU/SEI-2000-TR-004): a finding's label, or a non-risk with no finding. */
export interface CheckRecord {
  id: string;
  findingId: string | null;
  ruleId: string | null;
  atamKind: AtamKind;
  scenarioOrCharacteristicIds: string[];
  /** Quanta and connectors it affects. */
  affects: string[];
  text: string;
}

export interface Reflexion {
  /** Relationships whose reviewed 4.5 edge has the same mode, or answers one the model left unknown ("expected and found"). */
  convergent: string[];
  /** Relationships whose edge mode differs, and edges with no relationship ("found but not expected"). */
  divergent: string[];
  /** Relationships with no edge ("expected but not found"). */
  absent: string[];
}

export interface ExternalLink {
  componentId: string;
  name: string;
  /** Quanta whose components use or are used by it. */
  quantumIds: string[];
  relationshipIds: string[];
  /** Each dependency between a quantum and it, for the drawing: who depends on whom, in which mode, on what basis. */
  dependencies: { id: string; quantumId: string; from: 'quantum' | 'external'; mode: Communication; basis: Basis }[];
}

export interface IntegrationOutput {
  revision: number;
  selectionId: string;
  quanta: IntegratedQuantum[];
  connectors: Connector[];
  externalSystems: ExternalLink[];
  obligations: SystemObligation[];
  scenarioChecks: ScenarioCheck[];
  checks: CheckRecord[];
  reflexion: Reflexion;
  style: { status: 'approved' | 'none'; l1: Style | null; decisionId: string | null };
  /** True without an approved 4.6 style: the proposal is provisional (STEP13-NO-APPROVED-STYLE). */
  provisional: boolean;
  /** What was left out, one sentence each. */
  notes: string[];
}

/** `output` is null only when the input does not parse (STEP13-SCHEMA). */
export interface IntegrationResult { output: IntegrationOutput | null; findings: IntegrationFinding[] }

// ------------------------------------------------------------------ sagas

export type SagaName = 'Epic' | 'Phone Tag' | 'Fairy Tale' | 'Time Travel' | 'Fantasy Fiction' | 'Horror Story' | 'Parallel' | 'Anthology';
type Rating = 'very low' | 'low' | 'medium' | 'high' | 'very high';

/**
 * The eight sagas of Richards, Ford, Sadalage & Dehghani (2021), Software Architecture: The Hard Parts, ch. 12
 * (names and the three dimensions). The coupling / complexity / scalability ratings are reproduced from a
 * secondary source (DEV Community, "Designing distributed systems: sagas and trade-offs") and must be checked
 * against the book before they are quoted.
 */
export const SAGAS: { name: SagaName; communication: 'sync' | 'async'; consistency: 'atomic' | 'eventual'; coordination: 'orchestrated' | 'choreographed'; coupling: Rating; complexity: Rating; scalability: Rating }[] = [
  { name: 'Epic', communication: 'sync', consistency: 'atomic', coordination: 'orchestrated', coupling: 'very high', complexity: 'low', scalability: 'very low' },
  { name: 'Phone Tag', communication: 'sync', consistency: 'atomic', coordination: 'choreographed', coupling: 'high', complexity: 'high', scalability: 'low' },
  { name: 'Fairy Tale', communication: 'sync', consistency: 'eventual', coordination: 'orchestrated', coupling: 'high', complexity: 'very low', scalability: 'high' },
  { name: 'Time Travel', communication: 'sync', consistency: 'eventual', coordination: 'choreographed', coupling: 'medium', complexity: 'low', scalability: 'high' },
  { name: 'Fantasy Fiction', communication: 'async', consistency: 'atomic', coordination: 'orchestrated', coupling: 'high', complexity: 'high', scalability: 'low' },
  { name: 'Horror Story', communication: 'async', consistency: 'atomic', coordination: 'choreographed', coupling: 'medium', complexity: 'very high', scalability: 'medium' },
  { name: 'Parallel', communication: 'async', consistency: 'eventual', coordination: 'orchestrated', coupling: 'low', complexity: 'low', scalability: 'high' },
  { name: 'Anthology', communication: 'async', consistency: 'eventual', coordination: 'choreographed', coupling: 'very low', complexity: 'high', scalability: 'very high' },
];
export const SAGA_RATINGS_SOURCE = 'secondary source (DEV Community summary of Hard Parts ch. 12); verify against the book';

export function sagaOf(c: Pick<Connector, 'communication' | 'consistency' | 'coordination'>): SagaName | null {
  return SAGAS.find((s) => s.communication === c.communication && s.consistency === c.consistency && s.coordination === c.coordination)?.name ?? null;
}

// ------------------------------------------------------------------ the architect's review

export const ResolutionRequest = z.strictObject({
  findingId: z.string().min(1).max(40),
  resolution: z.enum(['resolved_by_change', 'accepted_outstanding']),
  comment: z.string().max(4000).default(''),
});
export type ResolutionRequest = z.infer<typeof ResolutionRequest>;

export interface Resolution {
  id: string;
  findingId: string;
  ruleId: string;
  recordId: string | null;
  resolution: ResolutionRequest['resolution'];
  comment: string | null;
  /** The input the finding was computed on; a resolution of another input is STALE and not applied. */
  inputDigest: string;
  resolvedAt: string;
}

export const DecisionRequest = z.strictObject({
  decision: z.enum(['HUMAN_APPROVED', 'HUMAN_REJECTED']),
  comment: z.string().max(4000).default(''),
});
export type DecisionRequest = z.infer<typeof DecisionRequest>;

export interface IntegrationDecision {
  id: string;
  decision: DecisionRequest['decision'];
  comment: string | null;
  /** Approved while findings were outstanding, or without an approved 4.6 style (PFR-07/08). */
  provisional: boolean;
  /** Warning findings present at the decision. */
  outstandingFindingIds: string[];
  inputDigest: string;
  /** Hash of the output the decision was made on (proposals/<hash>.json). */
  proposalHash: string;
  decidedAt: string;
}
