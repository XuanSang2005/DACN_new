import type { Finding } from './run';

// Stage 4.8, the deployment model (src/steps/14-deployment/contract.ts, src/pipeline/deployment-run.ts), as
// GET/POST /api/cases/:case/runs/:run/deployment return it. Only the fields the screen reads are mirrored.

export const FACT_KINDS = [
  'runtime', 'operating_system', 'database_product', 'isolation', 'location', 'data_residency', 'client', 'scaling', 'availability', 'load', 'none', 'unknown',
] as const;
export type FactKind = (typeof FACT_KINDS)[number];
export const NODE_KINDS = ['physical_host', 'virtual_machine', 'container', 'client_device', 'external_node', 'managed_database_service', 'unknown'] as const;
export type NodeKind = (typeof NODE_KINDS)[number];
export type DeployBasis = 'explicit' | 'inferred' | 'unknown';

export interface DeploymentFact {
  id: string;
  requirementId: string | null;
  kind: FactKind;
  appliesTo: string;
  statement: string;
  basis: DeployBasis;
  review: 'proposed' | 'accepted' | 'edited' | 'rejected';
}

export interface DeploymentNode {
  id: string;
  name: string;
  kind: NodeKind;
  parentId: string | null;
  factIds: string[];
  basis: DeployBasis;
  origin: 'default' | 'isolation' | 'style' | 'client' | 'external' | 'reviewer';
  reason: string;
  /** What has such a node of its own each ("campaign instance"); absent when there is one node, and in models computed before 2026-12-27. */
  repeatedFor?: string;
}

export interface DeploymentArtifact {
  id: string;
  name: string;
  kind: 'deployable_unit' | 'data_store' | 'client_app' | 'external';
  manifests: string[];
  dataIds: string[];
  quantumId: string | null;
  factIds: string[];
}

export interface Deployment { artifactId: string; nodeId: string; basis: DeployBasis; reason: string; factIds: string[] }

export interface CommunicationPath {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  connectorIds: string[];
  relationshipIds: string[];
  storeIds: string[];
  factIds: string[];
  protocol: string;
  /** Requirements and facts that name the protocol; absent in models computed before it was recorded. */
  protocolSources?: string[];
  crossesBoundary: boolean;
}

export interface DeploymentModel {
  environment: { id: string; name: string; kind: 'local' | 'production' | 'unspecified'; factIds: string[]; basis: DeployBasis };
  nodes: DeploymentNode[];
  artifacts: DeploymentArtifact[];
  deployments: Deployment[];
  paths: CommunicationPath[];
  digest: string;
  builtAt: string;
}

export interface DeploymentDecision {
  id: string;
  decision: 'HUMAN_APPROVED' | 'HUMAN_REJECTED';
  comment: string;
  decidedAt: string;
  provisional: boolean;
  outstanding: string[];
  modelDigest: string;
  current: boolean;
}

export interface TraceRow { requirementId: string; criterionIndex: number | null; text: string; status: string; label: DeployBasis }

export interface DeploymentStatus {
  revision: number | null;
  accepted: boolean;
  reason: string | null;
  integration: { computed: boolean; decision: string | null; approved: boolean; provisional: boolean; stale: boolean; note: string | null };
  computedAt: string | null;
  stale: boolean;
  facts: DeploymentFact[];
  callFindings: Finding[];
  usage: { usage: { totalTokens: number }; latencyMs: number; cached: boolean } | null;
  model: DeploymentModel | null;
  deployedElements: { nodeId: string; componentIds: string[] }[];
  findings: Finding[];
  hasSvg: boolean;
  placements: { id: string; at: string; comment?: string }[];
  decisions: DeploymentDecision[];
  laterQuestions: { id: string; requirementIds: string[]; question: string; answer: string | null; assumedAnswer: string | null }[];
  components: { id: string; name: string; kind: string }[];
  /** The data items by name. */
  stores: { id: string; name: string }[];
  trace: Record<string, TraceRow[]>;
}

/** One placement edit: move an artifact to a node or a new node, or set a node's kind. */
export type PlacementBody =
  | { artifactId: string; nodeId: string; comment?: string }
  | { artifactId: string; newNode: { name: string; kind: NodeKind }; comment?: string }
  | { nodeId: string; kind: NodeKind; comment?: string };

export type FactReviewBody =
  | { factId: string; action: 'accept' | 'reject' }
  | { factId: string; action: 'edit'; kind?: FactKind; appliesTo?: string; statement?: string };
