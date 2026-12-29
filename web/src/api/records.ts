// The records the pipeline's steps produce, as the UI reads them from a run's artefacts
// (<step>/output.json). The contracts themselves are in src/contracts/ and src/steps/<step>/contract.ts;
// these are the fields the screens use.

/** How a record is grounded: stated in a requirement, derived, or waiting on the Solution Architect. */
export type Basis = 'explicit' | 'inferred' | 'unknown';

/** Whether the consumer waits for the provider; absent in runs stored before the field existed (read as unknown). */
export type RelationshipMode = 'sync' | 'async' | 'unknown';

/** A requirement, or one acceptance criterion of it (0-based). */
export interface Source {
  requirementId: string;
  criterionIndex: number | null;
}

// ------------------------------------------------------------------ step 0: input

export interface Requirement {
  id: string;
  title?: string;
  text: string;
  priority: string | null;
  acceptance_criteria: string[];
}
export interface SystemInput {
  title: string;
  context?: string;
  actors?: string[];
  functional_requirements: Requirement[];
  non_functional_requirements: Requirement[];
  constraints: Requirement[];
  design_preferences?: { metric_priorities?: string[] };
  /** Null: not given. */
  operating_conditions?: Record<string, string | null>;
  project_details?: Record<string, string | null> | null;
}

// ------------------------------------------------------------------ step 1: clarify

export interface Issue {
  id: string;
  kind: string;
  requirementIds: string[];
  summary: string;
  affects: string;
  question: string | null;
  /** Answers proposed with the question (three); absent on runs made before options existed. */
  options?: string[];
  /** Index into `options` of the answer the pipeline assumes when the Solution Architect gives none. */
  recommended?: number | null;
  neededBy: string;
}
export interface Answer {
  question: string;
  requirementIds: string[];
  answer: string;
  /** The issue answered; absent on answers sent before 2026-12-07, which are matched by question text. */
  issueId?: string;
}

// ------------------------------------------------------------------ step 2: workflows

export interface Operation {
  id: string;
  name: string;
  actors: string[];
  sources: Source[];
  reads: string[];
  writes: string[];
  ruleIds: string[];
  workflowIds: string[];
  basis: Basis;
}
export type DataPolicy = 'keep_shared' | 'splittable' | 'unknown';
/** policy and policyReason are absent in runs stored before they existed: read as unknown. */
export interface DataRecord { id: string; name: string; readBy: string[]; writtenBy: string[]; policy?: DataPolicy; policyReason?: string | null }
export interface Rule { id: string; text: string; operationIds: string[] }
export interface Workflow {
  id: string;
  name: string;
  operationIds: string[];
  steps: string[];
  conditions: string[];
  exceptions: string[];
  sources: Source[];
}
export interface WorkflowAnalysis {
  operations: Operation[];
  data: DataRecord[];
  rules: Rule[];
  workflows: Workflow[];
}

// ------------------------------------------------------------------ steps 3-7: the component model

export interface Responsibility {
  id: string;
  text: string;
  sourceRequirementIds: string[];
  basis: Basis;
}
export interface Component {
  id: string;
  name: string;
  kind: string;
  purpose: string;
  responsibilities: Responsibility[];
  boundaryRationale: string | null;
  operationIds?: string[];
}
export interface Relationship {
  id: string;
  from: string;
  to: string;
  capability: string;
  sourceRequirementIds: string[];
  basis: Basis;
  mode?: RelationshipMode;
  rationale: string | null;
  operationIds?: string[];
  workflowIds?: string[];
}
/** The components and the dependencies of one revision of the model. */
export interface ModelRecords { components: Component[]; relationships: Relationship[] }
export interface Mapping {
  id: string;
  target: Source;
  status: string;
  primaryResponsibilityIds: string[];
  supportingResponsibilityIds: string[];
  componentIds: string[];
  uncovered: string | null;
}
export interface Coverage {
  targets: number;
  mapped: number;
  unmapped: number;
  covered: number;
  partial: number;
  notCovered: number;
  systemWide: number;
  unknown: number;
  criterionTargets: number;
  criterionCovered: number;
}
export interface MappingOutput { mappings: Mapping[]; unmapped: unknown[]; coverage: Coverage }
export interface Scenario {
  id: string;
  name: string;
  workflowId: string | null;
  kind: string;
  sources: Source[];
  componentIds: string[];
  relationshipIds: string[];
  walkthrough: string;
  status: string;
  uncovered: string | null;
  assumptions: string[];
}
export interface Concern {
  id: string;
  kind: string;
  componentIds: string[];
  responsibilityIds: string[];
  sourceRequirementIds: string[];
  description: string;
}
export interface InteractionsOutput {
  relationships: Relationship[];
  scenarios: Scenario[];
  concerns: Concern[];
}
export interface Characteristic {
  id: string;
  quality: string;
  name: string;
  sourceRequirementIds: string[];
  operationIds: string[];
  componentIds: string[];
  priority: string | null;
  goal: string;
  conditions: string | null;
  architectural: boolean;
  effect: string;
  verification: string | null;
  question: string | null;
}
export interface Proposal {
  id: string;
  componentId: string;
  operationIds: string[];
  targetComponentId: string | null;
  characteristicIds: string[];
  reason: string;
  benefit: string;
  tradeoffs: string[];
  assumptions: string[];
}
export interface CharacteristicsOutput { characteristics: Characteristic[]; proposals: Proposal[] }
export interface IssueRecord { id: string; source: string; text: string }
export interface Change {
  id: string;
  kind: string;
  subjectIds: string[];
  reason: string;
  issueIds: string[];
}
/** componentIds and requirementIds say what the issue was about; absent in runs stored before 2026-12-27. */
export interface BaQuestion { issueId: string; issueText: string; question: string; componentIds?: string[]; requirementIds?: string[] }
export interface RestructureOutput {
  model: { revision: number; components: Component[]; relationships: Relationship[] };
  mapping: MappingOutput;
  issues: IssueRecord[];
  changes: Change[];
  openIssueIds: string[];
  questions?: BaQuestion[];
}
