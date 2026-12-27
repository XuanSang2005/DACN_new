import type { Finding, Severity } from '../../contracts/finding.js';

// Rule IDs of stage 4.8 (deployment). Findings never stop the stage except the two blocking ones:
// nothing to draw (NO_NODES) and PlantUML producing no SVG (RENDER_FAILED). Three tiers (ADR 0007):
// UML well-formedness, consistency with the component model and stage 4.7, deployment constraints.

export const RULES = {
  // -- the facts call (normalize)
  /** A fact row is not an object or has no statement: the row is dropped. Or the answer has no facts list. */
  SCHEMA: 'STEP14-SCHEMA',
  /** A fact names a requirement, quantum or store that is not in the input: the requirement id is removed (the fact stays), an unknown appliesTo drops the fact. */
  UNKNOWN_REF: 'STEP14-UNKNOWN-REF',
  /** `kind` or `basis` held a value outside the list; normalize turned it into `unknown`. The fact stays. */
  UNKNOWN_VALUE: 'STEP14-UNKNOWN-VALUE',
  /** Same requirement, kind, appliesTo and statement as an earlier fact: the later one is dropped. */
  DUPLICATE_FACT: 'STEP14-DUPLICATE-FACT',
  /** The input has no non-functional requirement or constraint: no facts call is made. */
  NO_FACT_SOURCES: 'STEP14-NO-FACT-SOURCES',

  // -- tier 1: UML well-formedness and references
  /** A node, artifact, deployment, path, connector or placement edit names something that does not exist. */
  DANGLING_REF: 'STEP14-DANGLING-REF',
  /** UML well-formedness: nested nodes form a cycle, an artifact is deployed twice, or a path links a node to itself. */
  NOT_WELL_FORMED: 'STEP14-NOT-WELL-FORMED',

  // -- tier 2: consistency (PQR-02) and reflexion with stage 4.7
  /** A component of the accepted revision is manifested by no deployed artifact. */
  COMPONENT_NOT_DEPLOYED: 'STEP14-COMPONENT-NOT-DEPLOYED',
  /** A component is manifested by more than one artifact. */
  COMPONENT_IN_SEVERAL_ARTIFACTS: 'STEP14-COMPONENT-IN-SEVERAL-ARTIFACTS',
  /** An artifact is deployed on no node. */
  UNPLACED_ARTIFACT: 'STEP14-UNPLACED-ARTIFACT',
  /** Absence: a 4.7 connector joins quanta on different nodes and no path carries it. */
  CONNECTOR_WITHOUT_PATH: 'STEP14-CONNECTOR-WITHOUT-PATH',
  /** Divergence: a path to a data store on another node carries no 4.7 connector; 4.7 did not check it. A path to an external system or a client never has one, so it is not reported. */
  PATH_WITHOUT_CONNECTOR: 'STEP14-PATH-WITHOUT-CONNECTOR',

  // -- tier 3: deployment constraints
  /** A path leaves the environment from a node holding or using data under a data residency fact. */
  DATA_LEAVES_ENVIRONMENT: 'STEP14-DATA-LEAVES-ENVIRONMENT',
  /** A fact of a `must` requirement is reflected by no environment, node or artifact. */
  CONSTRAINT_UNRESOLVED: 'STEP14-CONSTRAINT-UNRESOLVED',
  /** A fact has no source requirement. */
  FACT_WITHOUT_SOURCE: 'STEP14-FACT-WITHOUT-SOURCE',
  /** The environment, a node or a fact rests on an assumed answer, a fact of basis `unknown` or of kind `unknown` (PFR-08, ADR 0003). */
  PROVISIONAL: 'STEP14-PROVISIONAL',
  /** Artifacts sit on the default node only because no fact says otherwise (Malek et al.: co-location until a fact separates). */
  PLACEMENT_ASSUMED: 'STEP14-PLACEMENT-ASSUMED',

  // -- render
  /** No node to draw. Blocks. */
  NO_NODES: 'STEP14-NO-NODES',
  /** PlantUML did not produce an SVG. Blocks. */
  RENDER_FAILED: 'STEP14-RENDER-FAILED',
  /** The SVG lacks a declared node or artifact, or shows another number of links than paths. */
  RENDER_MISMATCH: 'STEP14-RENDER-MISMATCH',
  /** Graphviz is not installed: drawn with smetana. */
  LAYOUT_FALLBACK: 'STEP14-LAYOUT-FALLBACK',
} as const;

export const finding = (ruleId: string, severity: Severity, path: string, message: string, recordId?: string): Finding =>
  recordId === undefined ? { ruleId, severity, path, message } : { ruleId, severity, path, message, recordId };
