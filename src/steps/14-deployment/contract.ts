import { z } from 'zod';
import type { SystemInput } from '../../contracts/input.js';

// Stage 4.8 (ADR 0007 point 2): the deployment model, following UML 2.5.1 manifest → deploy. Only two relations
// are stored: manifestation (Artifact.manifests → components) and deployment (Deployment: artifact → node).
// Which components run on which node (UML /deployedElement, §19.5.6) is always derived (`deployedElements`).
// The LLM gives facts only (one call, `deployment-facts`); environment, nodes, placement and paths are code.

/** Non-empty and not whitespace-only. */
const Text = z.string().regex(/\S/, { error: 'must not be empty or whitespace-only' });

// ------------------------------------------------------------------ input (assembled by pipeline/deployment-run.ts)

/** A quantum as stage 4.7 hands it over (13-integration/rev-<n>/output.json); only the fields 4.8 reads. */
export interface IntegratedQuantum {
  id: string;
  componentIds: string[];
  name: string;
  /** The approved 4.6 L2 style, or 'unknown'. */
  style: string;
  styleSource?: string;
  distribution: 'single_node' | 'multiple_nodes' | 'unknown';
}

/** A connector between two quanta, as stage 4.7 hands it over. */
export interface Connector {
  id: string;
  fromQuantum: string;
  toQuantum: string;
  communication: 'sync' | 'async' | 'unknown';
  consistency?: string;
  coordination?: string;
  kind: 'call' | 'message' | 'shared_data' | 'unknown';
  relationshipIds: string[];
  edgeIds?: string[];
  storeIds: string[];
  sourceRequirementIds: string[];
  basis?: string;
}

/** A step 1 question needed `later` (deployment sizing and the like), with the Solution Architect's answer or the assumed one. */
export interface LaterQuestion {
  id: string;
  requirementIds: string[];
  question: string;
  /** The Solution Architect's own answer; null when not answered. */
  answer: string | null;
  /** The recommended option the pipeline goes on with; an assumption, never an answer. null when nothing is assumed. */
  assumedAnswer: string | null;
}

export interface DeploymentInput {
  input: SystemInput;
  /**
   * Components of the accepted revision; `kind: 'external_system'` becomes an external node. `basis` is the strongest
   * one among the records about the component (its responsibilities and dependencies), `requirementIds` what its
   * responsibilities cite. Both are missing in inputs stored before they existed: those read as `unknown` and none.
   */
  components: { id: string; name: string; kind: string; basis?: Basis; requirementIds?: string[] }[];
  /**
   * For the legend of the drawing: `capability` is what `from` needs of `to`, with the requirements it rests on and its basis. They are
   * missing in inputs stored before 2026-12-27, the basis before 2026-12-28.
   */
  relationships: { id: string; from: string; to: string; capability?: string; requirementIds?: string[]; basis?: Basis }[];
  /** Step 6 characteristics of the revision (all of them; the prompt keeps the deployment-related qualities). */
  characteristics: { id: string; quality: string; name: string; sourceRequirementIds: string[]; componentIds: string[]; goal: string; conditions: string | null }[];
  laterQuestions: LaterQuestion[];
  quanta: IntegratedQuantum[];
  connectors: Connector[];
  /** Step 2 data items held by internal components (`componentIds` hold an operation reading or writing it). */
  stores: { id: string; name: string; componentIds: string[]; policy: string }[];
}

// ------------------------------------------------------------------ records

export const FactKind = z.enum([
  'runtime', 'operating_system', 'database_product', 'isolation', 'location', 'data_residency', 'client', 'scaling', 'availability', 'load', 'none', 'unknown',
]);
export type FactKind = z.infer<typeof FactKind>;
/** What the LLM may answer: every kind but `unknown`, which normalize uses for a value outside the list. */
export const LLM_FACT_KINDS = FactKind.options.filter((k) => k !== 'unknown');

export const Basis = z.enum(['explicit', 'inferred', 'unknown']);
export type Basis = z.infer<typeof Basis>;

/** The reviewer's view of a fact: proposed by the LLM, accepted, edited or rejected. A rejected fact is not used. */
export const FactReviewState = z.enum(['proposed', 'accepted', 'edited', 'rejected']);
export type FactReviewState = z.infer<typeof FactReviewState>;

export const DeploymentFact = z.strictObject({
  /** F1, F2, ... in answer order; assigned by code. */
  id: Text,
  /** The source requirement; null when the LLM named one that is not in the input (STEP14-FACT-WITHOUT-SOURCE). */
  requirementId: z.string().nullable(),
  kind: FactKind,
  /** 'system', a quantum id (Q1..) or a store (step 2 data) id. */
  appliesTo: Text,
  /** Short paraphrase in the language of the requirements; names only products, platforms or protocols the text names. */
  statement: Text,
  basis: Basis,
  review: FactReviewState,
});
export type DeploymentFact = z.infer<typeof DeploymentFact>;

export const EnvironmentKind = z.enum(['local', 'production', 'unspecified']);
export type EnvironmentKind = z.infer<typeof EnvironmentKind>;

/** One frame per diagram (C4 / arc42 deployment view; KB profile `environment.*`). */
export interface Environment {
  id: 'ENV1';
  name: string;
  kind: EnvironmentKind;
  factIds: string[];
  basis: Basis;
}

/** Node kinds: a subset of the Architecture KB PUML profile (`node.*`), plus `unknown`. */
export const NodeKind = z.enum(['physical_host', 'virtual_machine', 'container', 'client_device', 'external_node', 'managed_database_service', 'unknown']);
export type NodeKind = z.infer<typeof NodeKind>;

/** Why a node exists. */
export type NodeOrigin = 'default' | 'isolation' | 'style' | 'client' | 'external' | 'reviewer';

export interface DeploymentNode {
  /** N1, N2, ... in creation order. */
  id: string;
  name: string;
  kind: NodeKind;
  /** The node it is nested in (UML: a node contains only nodes); null at the top. */
  parentId: string | null;
  /** Facts the node reflects (isolation, runtime, operating system, client). */
  factIds: string[];
  basis: Basis;
  origin: NodeOrigin;
  /** One sentence: why the node exists and has this kind. */
  reason: string;
  /** What has such a node of its own each ("campaign instance"), when the isolation fact says that every one does. Absent: one node. */
  repeatedFor?: string;
}

export type ArtifactKind = 'deployable_unit' | 'data_store' | 'client_app' | 'external';

export interface DeploymentArtifact {
  /** A1, A2, ...: quanta first, then store groups, clients, external systems. */
  id: string;
  name: string;
  kind: ArtifactKind;
  /** Manifestation (UML §19.5.8): the components this artifact manifests. */
  manifests: string[];
  /** Step 2 data ids of a data store. */
  dataIds: string[];
  /** The quantum of a deployable unit, or the only quantum using a store group / a client; null otherwise. */
  quantumId: string | null;
  /** Facts the artifact reflects (database product, scaling, availability, load; a backup is on the stores). */
  factIds: string[];
}

/** UML Deployment: one artifact on exactly one node. */
export interface Deployment {
  artifactId: string;
  nodeId: string;
  basis: Basis;
  reason: string;
  factIds: string[];
}

export interface CommunicationPath {
  /** P1, P2, ... */
  id: string;
  fromNodeId: string;
  toNodeId: string;
  /** Stage 4.7 connectors the path carries. */
  connectorIds: string[];
  /** Relationships with an external system the path carries. */
  relationshipIds: string[];
  /** Data stores reached over the path. */
  storeIds: string[];
  /** Client facts the path rests on. */
  factIds: string[];
  /** Joined with '|'. 'unknown' unless a fact on a quantum at one end or, for an external system, a requirement its quantum cites names a protocol. */
  protocol: string;
  /** The requirements and facts that name it. */
  protocolSources: string[];
  /** One end is outside the environment (an external node). */
  crossesBoundary: boolean;
}

export interface DeploymentModel {
  environment: Environment;
  nodes: DeploymentNode[];
  artifacts: DeploymentArtifact[];
  deployments: Deployment[];
  paths: CommunicationPath[];
}

/** A reviewer's placement edit (append-only, placements.json). Exactly one of the three shapes. */
export const PlacementRequest = z.union([
  z.strictObject({ artifactId: z.string().min(1).max(40), nodeId: z.string().min(1).max(40), comment: z.string().max(1000).optional() }),
  z.strictObject({
    artifactId: z.string().min(1).max(40),
    newNode: z.strictObject({ name: z.string().trim().min(1).max(120), kind: NodeKind, parentId: z.string().max(40).nullable().optional() }),
    comment: z.string().max(1000).optional(),
  }),
  z.strictObject({ nodeId: z.string().min(1).max(40), kind: NodeKind, comment: z.string().max(1000).optional() }),
]);
export type PlacementRequest = z.infer<typeof PlacementRequest>;

/** A record by what it is instead of by its number: `key` finds it again (derive.ts), `name` is what it was called on screen. */
export interface PlacementName { key: string; name: string }

export type PlacementEdit = PlacementRequest & {
  /** E1, E2, ... */
  id: string;
  at: string;
  /** The facts call the edit was made on; a new call starts with no edits. */
  factsDigest: string;
  /**
   * What the ids of the request stood for when it was made, added by the server. A3 and N2 are positions, which a fact
   * reviewed later can give to other records, so an edit is applied by this and never by its ids. `node` is the one of
   * `nodeId` or `newNode.parentId`. An edit stored without it (before 2026-12-27) goes by its ids.
   */
  about?: { artifact?: PlacementName; node?: PlacementName };
};

/** A reviewer's word on one fact (append-only, fact-reviews.json). */
export const FactReviewRequest = z.union([
  z.strictObject({ factId: z.string().min(1).max(20), action: z.enum(['accept', 'reject']) }),
  z.strictObject({
    factId: z.string().min(1).max(20),
    action: z.literal('edit'),
    kind: FactKind.optional(),
    appliesTo: z.string().min(1).max(60).optional(),
    statement: z.string().trim().min(1).max(500).optional(),
  }),
]);
export type FactReviewRequest = z.infer<typeof FactReviewRequest>;
export type FactReview = FactReviewRequest & { at: string; factsDigest: string };

export interface DeploymentDecision {
  /** D1, D2, ... */
  id: string;
  decision: 'HUMAN_APPROVED' | 'HUMAN_REJECTED';
  comment: string;
  /** Digest of the model decided on; a later model makes the decision no longer current. */
  modelDigest: string;
  inputDigest: string;
  decidedAt: string;
  /** Approved with outstanding warnings, unreviewed facts or a provisional 4.7: the result is provisional (PFR-07/08). */
  provisional: boolean;
  outstanding: string[];
}

/** Which components run on which node: derived through deployment → artifact → manifestation (UML §19.5.6), never stored. */
export function deployedElements(model: DeploymentModel): { nodeId: string; componentIds: string[] }[] {
  const artifacts = new Map(model.artifacts.map((a) => [a.id, a]));
  return model.nodes.map((n) => ({
    nodeId: n.id,
    componentIds: [...new Set(model.deployments.filter((d) => d.nodeId === n.id).flatMap((d) => artifacts.get(d.artifactId)?.manifests ?? []))],
  }));
}

// ------------------------------------------------------------------ the LLM call

const enumOf = (values: readonly string[]) => z.enum([...new Set(values)] as [string, ...string[]]);

/** Schema of `deployment-facts`: one list of five-field facts; ids only from enums built for this call. */
export function buildFactsSchema(requirementIds: readonly string[], appliesTo: readonly string[]) {
  return z.strictObject({
    facts: z.array(z.strictObject({
      requirementId: enumOf(requirementIds),
      kind: enumOf(LLM_FACT_KINDS),
      appliesTo: enumOf(appliesTo),
      statement: z.string(),
      basis: enumOf(Basis.options),
    })),
  });
}

/** Ids `appliesTo` may take: the system, the quanta, the stores; each once, in that order. */
export const appliesToIds = (input: Pick<DeploymentInput, 'quanta' | 'stores'>): string[] =>
  [...new Set(['system', ...input.quanta.map((q) => q.id), ...input.stores.map((s) => s.id)])];

/** Qualities of step 6 the facts call reads. */
export const DEPLOYMENT_QUALITIES = new Set(['deployment', 'performance', 'scalability', 'availability', 'security', 'privacy']);
