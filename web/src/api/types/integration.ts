import type { Finding } from './run';
import type { Style } from './style';

// Stage 4.7, system-wide integration (src/steps/13-integration/contract.ts, src/pipeline/integration-run.ts), as
// GET/POST /api/cases/:case/runs/:run/integration return it. Only the fields the screen reads are mirrored.

export type AtamKind = 'risk' | 'non_risk' | 'sensitivity_point' | 'tradeoff_point';
export type CheckFamily = 'reflexion' | 'mismatch' | 'quality' | 'readiness';

export interface IntegratedQuantum {
  id: string;
  componentIds: string[];
  name: string;
  style: Style | 'unknown';
  styleSource: 'approved_bundle' | 'none';
  distribution: 'single_node' | 'multiple_nodes' | 'unknown';
  labels: string[];
}

export interface Connector {
  id: string;
  fromQuantum: string;
  toQuantum: string;
  communication: 'sync' | 'async' | 'unknown';
  consistency: 'atomic' | 'eventual' | 'unknown';
  coordination: 'orchestrated' | 'choreographed' | 'unknown';
  kind: 'call' | 'message' | 'shared_data' | 'unknown';
  relationshipIds: string[];
  edgeIds: string[];
  storeIds: string[];
  sourceRequirementIds: string[];
  /** The strongest basis of the dependencies it carries; absent in results computed before it was recorded. */
  evidence?: 'explicit' | 'inferred' | 'unknown';
  basis: string;
  saga: string | null;
}

export interface SystemObligation {
  id: string;
  requirementId: string;
  kind: 'NFR' | 'CONSTRAINT';
  scope: string[] | 'system';
  status: 'assigned' | 'unassigned' | 'deployment' | 'unknown';
  characteristicIds: string[];
  basis: string;
}

export interface ScenarioCheck {
  scenarioId: string;
  quantaPath: string[];
  crossings: string[];
  connectorIds: string[];
  syncCrossings: number;
  status: 'local' | 'carried' | 'no_dependency' | 'unknown';
}

export interface IntegrationFinding extends Finding {
  id: string;
  family: CheckFamily;
  atamKind: AtamKind;
  bridge: string | null;
  relatedIds: string[];
}

export interface CheckRecord { id: string; findingId: string | null; ruleId: string | null; atamKind: AtamKind; affects: string[]; text: string }

export interface IntegrationOutput {
  revision: number;
  selectionId: string;
  quanta: IntegratedQuantum[];
  connectors: Connector[];
  externalSystems: { componentId: string; name: string; quantumIds: string[]; relationshipIds: string[] }[];
  obligations: SystemObligation[];
  scenarioChecks: ScenarioCheck[];
  checks: CheckRecord[];
  reflexion: { convergent: string[]; divergent: string[]; absent: string[] };
  style: { status: 'approved' | 'none'; l1: Style | null; decisionId: string | null };
  provisional: boolean;
  notes: string[];
  inputDigest: string;
  computedAt: string;
}

export type ResolutionKind = 'resolved_by_change' | 'accepted_outstanding';

export interface Resolution {
  id: string;
  findingId: string;
  ruleId: string;
  recordId: string | null;
  resolution: ResolutionKind;
  comment: string | null;
  resolvedAt: string;
  current: boolean;
}

export interface IntegrationDecision {
  id: string;
  decision: 'HUMAN_APPROVED' | 'HUMAN_REJECTED';
  comment: string | null;
  provisional: boolean;
  outstandingFindingIds: string[];
  proposalHash: string;
  decidedAt: string;
  current: boolean;
}

export interface IntegrationStatus {
  revision: number | null;
  accepted: boolean;
  reason: string | null;
  readiness: { selectionId: string | null; groups: string[][]; style: { status: 'approved' | 'none'; l1: Style | null; note?: string } | null };
  output: IntegrationOutput | null;
  findings: IntegrationFinding[];
  stale: boolean;
  staleFinding: IntegrationFinding | null;
  resolutions: Resolution[];
  decisions: IntegrationDecision[];
}
