import { mkdirSync } from 'node:fs';
import { digestOf } from '../core/digest.js';
import type { Finding } from '../contracts/finding.js';
import {
  buildDeployment, type CallUsage, type DeploymentDecision, type DeploymentFact, type DeploymentInput, type DeploymentModel, deployedElements, extractFacts,
  FactReviewRequest, type FactReview, type LaterQuestion, type PlacementEdit, PlacementRequest, reviewedFacts,
} from '../steps/14-deployment/step.js';
import { aboutOf, derive } from '../steps/14-deployment/derive.js';
import type { RunHandle } from '../store/run-store.js';
import { Scratch } from '../store/scratch.js';
import {
  DeploymentBadRequest, deploymentInput, deploymentInputDigest, DeploymentRefused, integrationReadiness, type IntegrationReadiness, traceRows, type TraceRow,
} from './deployment-input.js';
import { currentRevision, isAccepted } from './revision-artefacts.js';

// Stage 4.8 on a run (ADR 0007 point 2): the facts call, then derivation, checks and the diagram by code; the
// reviewer's fact reviews and placement edits (append-only, each re-derives the model without an LLM call);
// the decision on the model. Works on the current revision when its Human Review is "accept" and stage 4.7 has
// an output for it. Artefacts under 14-deployment/rev-<n>/: input.json, facts/<stamp>/… (the call's own),
// state.json, fact-reviews.json, placements.json, model.json, findings.json, deployment.puml, deployment.svg,
// decisions.json. A changed input (model, 4.7, answers) makes the model STALE until it is computed again.

export { DeploymentBadRequest, DeploymentRefused, FactReviewRequest, PlacementRequest };

/** The provider gave no usable answer; nothing was recorded and the call may be tried again (HTTP 502). */
export class DeploymentLlmFailed extends Error {
  constructor(message: string, readonly findings: Finding[]) {
    super(message);
  }
}

export interface DeploymentDeps { extractFacts: typeof extractFacts; buildDeployment: typeof buildDeployment }
const DEFAULT_DEPS: DeploymentDeps = { extractFacts, buildDeployment };
export interface DeploymentRunOptions { useCache?: boolean; deps?: Partial<DeploymentDeps> }

/** The last computation: the facts the call gave (its own artefacts are under `factsDir`), digests and cost. */
interface StateFile { inputDigest: string; factsDigest: string; factsDir: string; computedAt: string; usage: CallUsage | null; callFindings: Finding[]; facts: DeploymentFact[] }
type ModelFile = DeploymentModel & { digest: string; inputDigest: string; factsDigest: string; builtAt: string };

const dirOf = (revision: number) => `14-deployment/rev-${revision}`;

async function acceptedRevision(run: RunHandle): Promise<number> {
  const revision = await currentRevision(run);
  if (revision === null) throw new DeploymentRefused('The run has no component model; finish the pipeline first.');
  if (!(await isAccepted(run, revision))) throw new DeploymentRefused(`Revision ${revision} has no Human Review "accept"; accept it in stage 4.4 first.`);
  return revision;
}

/** Runs the facts call with its artefacts in a scratch directory, then stores them under `path`. */
async function withScratch<T>(run: RunHandle, path: string, call: (artefactDir: string) => Promise<T>): Promise<T> {
  const scratch = new Scratch(run);
  const dir = scratch.dir(path);
  mkdirSync(dir, { recursive: true });
  try {
    return await call(dir);
  } finally {
    await scratch.flush().catch((error) => console.error(error));
    scratch.dispose();
  }
}

interface Stored { revision: number; input: DeploymentInput; state: StateFile; facts: DeploymentFact[]; reviews: FactReview[]; edits: PlacementEdit[] }

/** What the last computation of the revision stored, with the reviews and edits made on its facts. */
async function stored(run: RunHandle, revision: number): Promise<Stored | null> {
  const dir = dirOf(revision);
  const [input, state, reviews, edits] = await Promise.all([
    run.json<DeploymentInput>(`${dir}/input.json`), run.json<StateFile>(`${dir}/state.json`),
    run.json<{ reviews: FactReview[] }>(`${dir}/fact-reviews.json`), run.json<{ edits: PlacementEdit[] }>(`${dir}/placements.json`),
  ]);
  if (!input || !state) return null;
  const mine = <T extends { factsDigest: string }>(rows: T[] | undefined) => (rows ?? []).filter((r) => r.factsDigest === state.factsDigest);
  return { revision, input, state, facts: state.facts, reviews: mine(reviews?.reviews), edits: mine(edits?.edits) };
}

/** Derives, checks and draws the model from what is stored, and writes model, findings and the diagram. */
async function rebuild(run: RunHandle, s: Stored, deps: Partial<DeploymentDeps> = {}, now = new Date()): Promise<void> {
  const build = deps.buildDeployment ?? DEFAULT_DEPS.buildDeployment;
  const facts = reviewedFacts(s.facts, s.reviews);
  const built = await build(s.input, facts, s.edits, { title: `${s.input.input.title} — deployment diagram (rev ${s.revision})` });
  const dir = dirOf(s.revision);
  const model: ModelFile = { ...built.model, digest: digestOf(built.model), inputDigest: s.state.inputDigest, factsDigest: s.state.factsDigest, builtAt: now.toISOString() };
  await run.write([
    { path: `${dir}/model.json`, kind: 'json', value: model },
    { path: `${dir}/findings.json`, kind: 'json', value: built.findings },
    { path: `${dir}/deployment.puml`, kind: 'text', value: built.puml },
    ...(built.svg ? [{ path: `${dir}/deployment.svg`, kind: 'text' as const, value: built.svg }] : []),
  ]);
  if (!built.svg) await run.writeText(`${dir}/deployment.svg`, '');
}

/** The facts call (new facts, no reviews or edits yet), then the model. */
export async function computeDeployment(run: RunHandle, options: DeploymentRunOptions = {}, now = new Date()): Promise<DeploymentStatus> {
  const revision = await acceptedRevision(run);
  const input = await deploymentInput(run, revision);
  const deps = { ...DEFAULT_DEPS, ...options.deps };
  const factsDir = `${dirOf(revision)}/facts/${now.toISOString().replace(/[:.]/g, '-')}`;
  const result = await withScratch(run, factsDir, (artefactDir) => deps.extractFacts(input, { artefactDir, useCache: options.useCache ?? true }));
  const blocking = result.findings.find((f) => f.severity === 'blocking' && f.ruleId.startsWith('LLM-'));
  if (result.facts.length === 0 && blocking) throw new DeploymentLlmFailed(`The model gave no usable answer: ${blocking.message}`, result.findings);
  const state: StateFile = { inputDigest: deploymentInputDigest(input), factsDigest: digestOf({ factsDir, facts: result.facts }), factsDir, computedAt: now.toISOString(), usage: result.usage, callFindings: result.findings, facts: result.facts };
  await run.write([
    { path: `${dirOf(revision)}/input.json`, kind: 'json', value: input },
    { path: `${dirOf(revision)}/state.json`, kind: 'json', value: state },
  ]);
  await rebuild(run, { revision, input, state, facts: result.facts, reviews: [], edits: [] }, deps, now);
  return deploymentStatus(run);
}

/** The input as it is read now, or why it cannot be. */
async function inputNow(run: RunHandle, revision: number): Promise<{ input: DeploymentInput | null; reason: string | null }> {
  try {
    return { input: await deploymentInput(run, revision), reason: null };
  } catch (error) {
    if (!(error instanceof DeploymentRefused)) throw error;
    return { input: null, reason: error.message };
  }
}

/** The stored computation to build on: with the input as it reads now while that is the same one, so an input stored with less is filled in. */
async function computed(run: RunHandle): Promise<Stored> {
  const revision = await acceptedRevision(run);
  const s = await stored(run, revision);
  if (!s) throw new DeploymentRefused('Compute the deployment model first.');
  const { input } = await inputNow(run, revision);
  return input && deploymentInputDigest(input) === s.state.inputDigest ? { ...s, input } : s;
}

/**
 * A reviewer's placement edit: move an artifact to a node or to a new node, keep it where it is, or set a node's kind. The
 * request names records by id, which are positions; what they stand for now is stored with the edit, so a fact reviewed
 * later does not turn it into an edit of another record.
 */
export async function editPlacement(run: RunHandle, request: unknown, options: DeploymentRunOptions = {}, now = new Date()): Promise<DeploymentStatus> {
  const parsed = PlacementRequest.safeParse(request);
  if (!parsed.success) throw new DeploymentBadRequest(`Invalid placement edit: ${parsed.error.issues[0]?.message ?? 'bad body'}`);
  const s = await computed(run);
  const before = derive(s.input, reviewedFacts(s.facts, s.reviews), s.edits);
  const { artifacts, nodes } = before.model;
  const e = parsed.data;
  const errors: string[] = [];
  if ('artifactId' in e && !artifacts.some((a) => a.id === e.artifactId)) errors.push(`Artifact ${e.artifactId} does not exist.`);
  if ('nodeId' in e && !nodes.some((n) => n.id === e.nodeId)) errors.push(`Node ${e.nodeId} does not exist.`);
  if ('newNode' in e && e.newNode.parentId && !nodes.some((n) => n.id === e.newNode.parentId)) errors.push(`Node ${e.newNode.parentId} does not exist.`);
  if (errors.length) throw new DeploymentBadRequest(errors.join(' '));
  const all = (await run.json<{ edits: PlacementEdit[] }>(`${dirOf(s.revision)}/placements.json`))?.edits ?? [];
  const edit: PlacementEdit = { ...e, id: `E${all.length + 1}`, at: now.toISOString(), factsDigest: s.state.factsDigest, about: aboutOf(before, e) };
  await run.writeJson(`${dirOf(s.revision)}/placements.json`, { edits: [...all, edit] });
  await rebuild(run, { ...s, edits: [...s.edits, edit] }, options.deps, now);
  return deploymentStatus(run);
}

/** A reviewer's word on one fact: accept, reject, or edit its kind, appliesTo or statement. */
export async function reviewFact(run: RunHandle, request: unknown, options: DeploymentRunOptions = {}, now = new Date()): Promise<DeploymentStatus> {
  const parsed = FactReviewRequest.safeParse(request);
  if (!parsed.success) throw new DeploymentBadRequest(`Invalid fact review: ${parsed.error.issues[0]?.message ?? 'bad body'}`);
  const s = await computed(run);
  const r = parsed.data;
  if (!s.facts.some((f) => f.id === r.factId)) throw new DeploymentBadRequest(`Fact ${r.factId} does not exist.`);
  if (r.action === 'edit') {
    const targets = new Set(['system', ...s.input.quanta.map((q) => q.id), ...s.input.stores.map((x) => x.id)]);
    if (r.appliesTo && !targets.has(r.appliesTo)) throw new DeploymentBadRequest(`${r.appliesTo} is neither the system nor a quantum or store.`);
    if (!r.kind && !r.appliesTo && !r.statement) throw new DeploymentBadRequest('An edit changes the kind, appliesTo or statement.');
  }
  const review: FactReview = { ...r, at: now.toISOString(), factsDigest: s.state.factsDigest };
  const all = (await run.json<{ reviews: FactReview[] }>(`${dirOf(s.revision)}/fact-reviews.json`))?.reviews ?? [];
  await run.writeJson(`${dirOf(s.revision)}/fact-reviews.json`, { reviews: [...all, review] });
  await rebuild(run, { ...s, reviews: [...s.reviews, review] }, options.deps, now);
  return deploymentStatus(run);
}

/** Approves or rejects the current model; approving with outstanding items makes it provisional. Append-only. */
export async function decideDeployment(run: RunHandle, request: { decision?: unknown; comment?: unknown }, now = new Date()): Promise<DeploymentStatus> {
  const decision = request.decision;
  const comment = typeof request.comment === 'string' ? request.comment.trim() : '';
  if (decision !== 'HUMAN_APPROVED' && decision !== 'HUMAN_REJECTED') throw new DeploymentBadRequest('decision must be HUMAN_APPROVED or HUMAN_REJECTED.');
  if (decision === 'HUMAN_REJECTED' && !comment) throw new DeploymentBadRequest('A rejection needs a comment saying what must change.');
  const status = await deploymentStatus(run);
  if (!status.model || status.revision === null) throw new DeploymentRefused('Compute the deployment model first.');
  if (status.stale) throw new DeploymentRefused('The deployment model is STALE: its input changed. Compute it again before deciding.');
  if (status.integration.stale) throw new DeploymentRefused('Stage 4.7 is STALE, and this model rests on it. Compute 4.7 again, then this stage, before deciding.');
  const blocking = status.findings.filter((f) => f.severity === 'blocking');
  if (decision === 'HUMAN_APPROVED' && blocking.length) throw new DeploymentRefused(`The model cannot be approved: ${blocking.map((f) => f.message).join(' ')}`);
  const outstanding = outstandingItems(status);
  const earlier = (await run.json<{ decisions: DeploymentDecision[] }>(`${dirOf(status.revision)}/decisions.json`))?.decisions ?? [];
  const record: DeploymentDecision = {
    id: `D${earlier.length + 1}`, decision, comment, modelDigest: status.model.digest, inputDigest: status.model.inputDigest, decidedAt: now.toISOString(),
    provisional: decision === 'HUMAN_APPROVED' && outstanding.length > 0, outstanding,
  };
  await run.writeJson(`${dirOf(status.revision)}/decisions.json`, { decisions: [...earlier, record] });
  return deploymentStatus(run);
}

/** What an approval would leave open, one line each. */
function outstandingItems(status: DeploymentStatus): string[] {
  const warnings = new Map<string, number>();
  for (const f of status.findings) if (f.severity === 'warning') warnings.set(f.ruleId, (warnings.get(f.ruleId) ?? 0) + 1);
  const pending = status.facts.filter((f) => f.review === 'proposed' && f.kind !== 'none').length;
  return [
    ...[...warnings].map(([rule, n]) => `${n} × ${rule}`),
    ...(pending ? [`${pending} fact(s) not reviewed`] : []),
    ...(!status.integration.approved ? ['stage 4.7 is not approved'] : []),
    ...(status.integration.provisional ? ['stage 4.7 is provisional'] : []),
  ];
}

// ------------------------------------------------------------------ status for the UI

export interface DeploymentStatus {
  revision: number | null;
  accepted: boolean;
  /** Why nothing can be computed yet; null when it can. */
  reason: string | null;
  integration: IntegrationReadiness;
  computedAt: string | null;
  /** The input changed since the model was computed (model, 4.7, answers): compute again. */
  stale: boolean;
  facts: DeploymentFact[];
  callFindings: Finding[];
  usage: CallUsage | null;
  model: ModelFile | null;
  /** Derived (UML /deployedElement), never stored. */
  deployedElements: { nodeId: string; componentIds: string[] }[];
  findings: Finding[];
  hasSvg: boolean;
  placements: PlacementEdit[];
  decisions: (DeploymentDecision & { current: boolean })[];
  laterQuestions: LaterQuestion[];
  components: { id: string; name: string; kind: string }[];
  /** The data items, for the names of what a store holds. */
  stores: { id: string; name: string }[];
  /** Component id → requirements and criteria mapped to it, for the drill-down. */
  trace: Record<string, TraceRow[]>;
}

const NO_INTEGRATION: IntegrationReadiness = { computed: false, decision: null, approved: false, provisional: false, stale: false, note: null };

export async function deploymentStatus(run: RunHandle): Promise<DeploymentStatus> {
  const revision = await currentRevision(run);
  const empty = (reason: string, accepted = false, integration = NO_INTEGRATION): DeploymentStatus => ({
    revision, accepted, reason, integration, computedAt: null, stale: false, facts: [], callFindings: [], usage: null, model: null, deployedElements: [],
    findings: [], hasSvg: false, placements: [], decisions: [], laterQuestions: [], components: [], stores: [], trace: {},
  });
  if (revision === null) return empty('The run has no component model; finish the pipeline first.');
  if (!(await isAccepted(run, revision))) return empty(`Revision ${revision} has no Human Review "accept"; accept it in stage 4.4 first.`);
  const integration = await integrationReadiness(run, revision);
  const { input: current, reason } = await inputNow(run, revision);
  const s = await stored(run, revision);
  const input = s?.input ?? current;
  const dir = dirOf(revision);
  const [model, findings, svg, decisions] = await Promise.all([
    s ? run.json<ModelFile>(`${dir}/model.json`) : null, s ? run.json<Finding[]>(`${dir}/findings.json`) : null,
    s ? run.text(`${dir}/deployment.svg`) : null, run.json<{ decisions: DeploymentDecision[] }>(`${dir}/decisions.json`),
  ]);
  const stale = s !== null && (current === null || deploymentInputDigest(current) !== s.state.inputDigest);
  return {
    revision, accepted: true, reason, integration,
    computedAt: s?.state.computedAt ?? null,
    stale,
    facts: s ? reviewedFacts(s.facts, s.reviews) : [],
    callFindings: s?.state.callFindings ?? [],
    usage: s?.state.usage ?? null,
    model: model ?? null,
    deployedElements: model ? deployedElements(model) : [],
    findings: findings ?? [],
    hasSvg: Boolean(svg),
    placements: s?.edits ?? [],
    decisions: (decisions?.decisions ?? []).map((d) => ({ ...d, current: model !== null && !stale && !integration.stale && d.modelDigest === model.digest })),
    laterQuestions: input?.laterQuestions ?? [],
    components: input?.components ?? [],
    stores: (input?.stores ?? []).map(({ id, name }) => ({ id, name })),
    trace: input ? await traceRows(run, revision, input) : {},
  };
}

/** The drawing of the current deployment model, or its PlantUML source; null when there is none. */
export async function deploymentDiagram(run: RunHandle, kind: 'svg' | 'puml'): Promise<string | null> {
  const revision = await currentRevision(run);
  if (revision === null) return null;
  return (await run.text(`${dirOf(revision)}/deployment.${kind}`)) || null;
}
