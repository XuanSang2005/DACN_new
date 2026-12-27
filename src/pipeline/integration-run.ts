import { digestOf } from '../core/digest.js';
import { graphvizAvailable, runPlantUml } from '../core/plantuml.js';
import { tidyLines } from '../core/tidy-lines.js';
import {
  DecisionRequest, type IntegrationDecision, type IntegrationFinding, type IntegrationInputRaw, type IntegrationOutput, type Resolution, ResolutionRequest,
} from '../steps/13-integration/contract.js';
import { type IntegrationKnowledge, loadIntegrationKnowledge } from '../steps/13-integration/knowledge.js';
import { applies, currentResolutions, decide, type Refusal, resolve } from '../steps/13-integration/review.js';
import { RULES } from '../steps/13-integration/rules.js';
import { systemPuml } from '../steps/13-integration/diagram.js';
import { integrate } from '../steps/13-integration/step.js';
import { recommendationHash } from '../steps/12-style/step.js';
import type { StyleRecommendation } from '../steps/12-style/contract.js';
import type { RunHandle } from '../store/run-store.js';
import { confirmedQuantum, QuantumRefused, type StoredSelection } from './quantum-run.js';
import { currentRevision, isAccepted, list, object, revisionCharacteristics, revisionMapping, strings } from './revision-artefacts.js';

// Stage 4.7 on a run (ADR 0007): assemble the input from the accepted revision, its CURRENT confirmed 4.5
// selection and the 4.6 decision if any; compute the integration (steps/13-integration, code only); take the
// architect's resolution of each finding and the decision on the whole result. Artefacts under
// 13-integration/rev-<n>/: input.json, output.json (with inputDigest and computedAt), findings.json,
// resolutions.json and decisions.json (append-only), proposals/<hash>.json (what each decision was made on),
// system.puml and system.svg (the system architecture drawing).
// Resolutions and decisions are locked to the input digest: any change upstream makes them STALE. They also count only for
// the finding and the result they were made on, should newer checks give others on the same input.

/** Shapes of the two review requests, for the server's body check. */
export { DecisionRequest as IntegrationDecisionBody, ResolutionRequest as IntegrationResolutionBody };

/** The request cannot be carried out in the run's present state (HTTP 409). */
export class IntegrationRefused extends Error {}
/** The request names things that do not exist or is incomplete (HTTP 400). */
export class IntegrationBadRequest extends Error {}

const dirOf = (revision: number) => `13-integration/rev-${revision}`;

export type StoredOutput = IntegrationOutput & { inputDigest: string; computedAt: string };

/** What a decision is made on: the result without when and from what it was computed. */
const proposalHashOf = ({ inputDigest: _d, computedAt: _c, ...output }: StoredOutput): string => digestOf(output);

async function acceptedRevision(run: RunHandle): Promise<number> {
  const revision = await currentRevision(run);
  if (revision === null) throw new IntegrationRefused('The run has no component model; finish the pipeline first.');
  if (!(await isAccepted(run, revision))) throw new IntegrationRefused(`Revision ${revision} has no Human Review "accept"; accept it in stage 4.4 first.`);
  return revision;
}

type StyleInfo = IntegrationInputRaw['style'];
const noStyle = (note: string): StyleInfo => ({ status: 'none', decisionId: null, l1: null, quanta: [], note });
const NO_DECISION = 'stage 4.6 has no decision';

/**
 * What a result was computed from. Why there is no approved style changes nothing in it, so every reason counts as the
 * first one: going on without a style, or rejecting one, after the computation leaves 4.7 and its decision current.
 */
const inputDigestOf = (input: IntegrationInputRaw): string => digestOf(input.style.status === 'none' ? { ...input, style: noStyle(NO_DECISION) } : input);

/**
 * The 4.6 bundle the architect approved, when it is the latest decision, on the current recommendation, on these quanta and
 * on the reviewed 4.5 problem behind them (as stage 4.6 itself judges it, style-run.ts).
 */
async function approvedStyle(run: RunHandle, revision: number, selection: Pick<StoredSelection, 'groups' | 'inputDigest'>): Promise<StyleInfo> {
  const dir = `12-style/rev-${revision}`;
  const decisions = list(await run.json(`${dir}/decisions.json`));
  const last = decisions.at(-1);
  if (!last) return noStyle(NO_DECISION);
  if (last.decision === 'HUMAN_NO_STYLE') return noStyle(`the architect went on without a style (4.6 decision ${last.id})`);
  if (last.decision !== 'HUMAN_APPROVED') return noStyle(`the latest 4.6 decision ${last.id} is a rejection`);
  const [recommendation, profile] = await Promise.all([run.json<StyleRecommendation>(`${dir}/output.json`), run.json(`${dir}/profile.json`)]);
  if (!recommendation || recommendationHash(recommendation) !== last.recommendationHash) return noStyle(`the 4.6 recommendation changed after decision ${last.id}`);
  const { groupsFrom, groups, inputDigest } = object(profile);
  const profileGroups = (Array.isArray(groups) ? groups : []) as string[][];
  if (groupsFrom !== 'stage_4_5' || JSON.stringify(profileGroups) !== JSON.stringify(selection.groups)) {
    return noStyle(`decision ${last.id} was made on other quanta than the confirmed 4.5 selection`);
  }
  // A profile stored without the digest has only its quanta to compare.
  if (inputDigest !== undefined && inputDigest !== selection.inputDigest) return noStyle(`decision ${last.id} was made before stage 4.5 changed the problem behind these quanta`);
  const bundle = recommendation.bundles.find((b) => b.l1 === last.l1);
  if (!bundle) return noStyle(`decision ${last.id} names no bundle of the recommendation`);
  const quanta = bundle.quanta.flatMap((q) => {
    const members = profileGroups[Number(q.quantumId.slice(1)) - 1];
    return q.best && members ? [{ componentIds: members, style: q.best.style }] : [];
  });
  return { status: 'approved', decisionId: approvedSince(decisions), l1: bundle.l1, quanta, note: '' };
}

/** The first of the approvals that repeat the latest one: approving the same bundle again changes nothing for 4.7. */
function approvedSince(decisions: Record<string, any>[]): string {
  const last = decisions.at(-1)!;
  let i = decisions.length - 1;
  while (i > 0 && (['decision', 'l1', 'recommendationHash'] as const).every((k) => decisions[i - 1]![k] === last[k])) i -= 1;
  return String(decisions[i]!.id);
}

/** The step's input, from the run. Throws IntegrationRefused when there is no CURRENT confirmed 4.5 selection. */
export async function assembleInput(run: RunHandle, revision: number): Promise<IntegrationInputRaw> {
  let confirmed;
  try {
    confirmed = await confirmedQuantum(run, revision);
  } catch (error) {
    if (error instanceof QuantumRefused) throw new IntegrationRefused(error.message);
    throw error;
  }
  const model = object(await run.json('model.json'));
  const [mapping, characteristics, interactions, source] = await Promise.all([
    revisionMapping(run, revision), revisionCharacteristics(run, revision),
    run.json(`5-interactions/rev-${revision}/output.json`).then(async (v) => v ?? run.json('5-interactions/output.json')),
    run.json('0-input/output.json'),
  ]);
  const input = object(source);
  const dataPolicy = new Map(confirmed.state.stores.map((s) => [s.id, s.dacnPolicy]));
  const requirement = (kind: 'FR' | 'NFR' | 'CONSTRAINT') => (r: Record<string, any>) =>
    ({ id: String(r.id), kind, title: typeof r.title === 'string' ? r.title : null, text: String(r.text ?? ''), priority: typeof r.priority === 'string' ? r.priority : null });
  return {
    revision,
    selection: { id: confirmed.selection.id, round: confirmed.selection.round, groups: confirmed.selection.groups },
    components: list(model.components).map((c) => ({ id: String(c.id), name: String(c.name ?? c.id), kind: c.kind })),
    relationships: list(model.relationships).map((r) => ({
      id: String(r.id), from: String(r.from), to: String(r.to), capability: String(r.capability ?? ''), mode: r.mode,
      sourceRequirementIds: strings(r.sourceRequirementIds), basis: String(r.basis ?? 'unknown'),
    })),
    edges: confirmed.problem.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, mode: e.mode })),
    stores: confirmed.problem.stores.map((s) => ({
      id: s.id, name: s.name, members: s.members,
      policy: s.policy === 'KEEP_SHARED' ? 'KEEP_SHARED' as const : dataPolicy.get(s.id) === 'splittable' ? 'SPLITTABLE' as const : 'UNKNOWN' as const,
    })),
    labels: confirmed.problem.labels,
    mapping: list(mapping.mappings).flatMap((m) => {
      const target = object(m.target);
      return typeof target.requirementId === 'string'
        ? [{ requirementId: target.requirementId, criterionIndex: typeof target.criterionIndex === 'number' ? target.criterionIndex : null, status: String(m.status ?? 'unknown'), componentIds: strings(m.componentIds) }]
        : [];
    }),
    scenarios: list(object(interactions).scenarios).map((s) => ({
      id: String(s.id), name: String(s.name ?? ''), kind: String(s.kind ?? 'unknown'), componentIds: strings(s.componentIds),
      relationshipIds: strings(s.relationshipIds), sourceRequirementIds: [...new Set(list(s.sources).map((x) => x.requirementId).filter((x): x is string => typeof x === 'string'))],
      walkthrough: String(s.walkthrough ?? ''), status: String(s.status ?? 'unknown'),
    })),
    characteristics: list(characteristics.characteristics).map((c) => ({
      id: String(c.id), quality: String(c.quality ?? 'unknown'), name: String(c.name ?? ''), sourceRequirementIds: strings(c.sourceRequirementIds),
      componentIds: strings(c.componentIds), architectural: c.architectural === true,
      priority: typeof c.priority === 'string' ? c.priority : null, question: typeof c.question === 'string' ? c.question : null,
    })),
    requirements: [
      ...list(input.functional_requirements).map(requirement('FR')),
      ...list(input.non_functional_requirements).map(requirement('NFR')),
      ...list(input.constraints).map(requirement('CONSTRAINT')),
    ],
    metricPriorities: strings(object(input.design_preferences).metric_priorities),
    openQuestions: list(model.openQuestions).map((q) => ({
      id: String(q.id), question: String(q.question ?? ''), requirementIds: strings(q.requirementIds), componentIds: strings(q.componentIds),
      relationshipIds: strings(q.relationshipIds), assumedAnswer: typeof q.assumedAnswer === 'string' ? q.assumedAnswer : null, neededBy: String(q.neededBy ?? 'unknown'),
    })),
    style: await approvedStyle(run, revision, confirmed.selection),
  };
}

// ------------------------------------------------------------------ status

export interface IntegrationStatus {
  revision: number | null;
  accepted: boolean;
  /** Why it cannot be computed now (no CURRENT 4.5 selection, ...); null when it can. */
  reason: string | null;
  /** What a computation would read now: the 4.5 selection and the 4.6 style. */
  readiness: { selectionId: string | null; groups: string[][]; style: StyleInfo | null };
  input: IntegrationInputRaw | null;
  output: StoredOutput | null;
  findings: IntegrationFinding[];
  /** The stored result no longer matches the run; STEP13-STALE-QUANTA says why. */
  stale: boolean;
  staleFinding: IntegrationFinding | null;
  resolutions: (Resolution & { current: boolean })[];
  decisions: (IntegrationDecision & { current: boolean })[];
}

const emptyStatus = (revision: number | null, accepted: boolean, reason: string): IntegrationStatus => ({
  revision, accepted, reason, readiness: { selectionId: null, groups: [], style: null }, input: null, output: null, findings: [],
  stale: false, staleFinding: null, resolutions: [], decisions: [],
});

export async function integrationStatus(run: RunHandle): Promise<IntegrationStatus> {
  const revision = await currentRevision(run);
  if (revision === null) return emptyStatus(null, false, 'The run has no component model; finish the pipeline first.');
  if (!(await isAccepted(run, revision))) return emptyStatus(revision, false, `Revision ${revision} has no Human Review "accept"; accept it in stage 4.4 first.`);
  const dir = dirOf(revision);
  const [input, output, findings, resolutions, decisions] = await Promise.all([
    run.json<IntegrationInputRaw>(`${dir}/input.json`), run.json<StoredOutput>(`${dir}/output.json`), run.json<IntegrationFinding[]>(`${dir}/findings.json`),
    run.json<Resolution[]>(`${dir}/resolutions.json`), run.json<IntegrationDecision[]>(`${dir}/decisions.json`),
  ]);
  let now: IntegrationInputRaw | null = null;
  let reason: string | null = null;
  try {
    now = await assembleInput(run, revision);
  } catch (error) {
    if (!(error instanceof IntegrationRefused)) throw error;
    reason = error.message;
  }
  const digest = now ? inputDigestOf(now) : null;
  const stale = !!output && output.inputDigest !== digest;
  const staleFinding: IntegrationFinding | null = stale ? {
    id: 'F0', ruleId: RULES.STALE_QUANTA, severity: 'blocking', path: '', family: 'readiness', atamKind: 'risk', bridge: null, relatedIds: [],
    message: reason ?? 'Something the integration read (the 4.5 selection, the 4.6 decision, the model, step 4–6 or the input) changed after it was computed; compute it again.',
  } : null;
  const inputDigest = output?.inputDigest ?? '';
  const proposalHash = output ? proposalHashOf(output) : null;
  return {
    revision, accepted: true, reason,
    readiness: { selectionId: now?.selection.id ?? null, groups: now?.selection.groups ?? [], style: now?.style ?? null },
    input: input ?? null, output: output ?? null, findings: findings ?? [], stale, staleFinding,
    resolutions: (resolutions ?? []).map((r) => ({ ...r, current: !stale && applies(r, inputDigest, findings ?? []) })),
    decisions: (decisions ?? []).map((d) => ({ ...d, current: !stale && d.inputDigest === inputDigest && d.proposalHash === proposalHash })),
  };
}

// ------------------------------------------------------------------ actions

export interface ComputeOptions { k?: IntegrationKnowledge; render?: typeof runPlantUml }

/** Computes the integration of the accepted revision; resolutions and decisions of earlier inputs are kept and become STALE. */
export async function computeIntegration(run: RunHandle, now = new Date(), options: ComputeOptions = {}): Promise<IntegrationStatus> {
  const revision = await acceptedRevision(run);
  const input = await assembleInput(run, revision);
  const result = integrate(input, options.k ?? loadIntegrationKnowledge());
  if (!result.output) throw new IntegrationRefused(`The integration input does not parse: ${result.findings[0]?.message ?? ''}`);
  const dir = dirOf(revision);
  const output: StoredOutput = { ...result.output, inputDigest: inputDigestOf(input), computedAt: now.toISOString() };
  const names = new Map((input.components ?? []).map((c) => [c.id, c.name ?? c.id]));
  const title = String(object(await run.json('0-input/output.json')).title ?? run.caseName);
  const puml = systemPuml(result.output, names, title, graphvizAvailable() ? 'dot' : 'smetana');
  const drawn = await (options.render ?? runPlantUml)(puml);
  const findings = drawn.svg ? result.findings : [...result.findings, {
    id: `F${result.findings.length + 1}`, ruleId: RULES.RENDER_FAILED, severity: 'info' as const, path: '', family: 'readiness' as const,
    atamKind: 'risk' as const, bridge: null, relatedIds: [], message: `The system architecture drawing could not be rendered: ${drawn.error}`,
  }];
  await run.write([
    { path: `${dir}/input.json`, kind: 'json', value: input },
    { path: `${dir}/output.json`, kind: 'json', value: output },
    { path: `${dir}/findings.json`, kind: 'json', value: findings },
    { path: `${dir}/system.puml`, kind: 'text', value: puml },
    ...(drawn.svg ? [{ path: `${dir}/system.svg`, kind: 'text' as const, value: tidyLines(drawn.svg) }] : []),
  ]);
  return integrationStatus(run);
}

/** The system architecture drawing of the current revision's last computation; null when there is none. */
export async function systemDiagram(run: RunHandle, kind: 'svg' | 'puml'): Promise<string | null> {
  const revision = await currentRevision(run);
  return revision === null ? null : run.text(`${dirOf(revision)}/system.${kind}`);
}

function thrown(refusal: Refusal): Error {
  return refusal.kind === 'bad_request' ? new IntegrationBadRequest(refusal.reason) : new IntegrationRefused(refusal.reason);
}

async function current(run: RunHandle) {
  const status = await integrationStatus(run);
  if (!status.accepted || status.revision === null) throw new IntegrationRefused(status.reason ?? 'The run has no accepted revision.');
  if (!status.output) throw new IntegrationRefused('Compute the integration first.');
  if (status.stale) throw new IntegrationRefused(`The integration result is STALE: ${status.staleFinding!.message}`);
  return { ...status, revision: status.revision, output: status.output };
}

/** Records the architect's resolution of one finding: resolved by a change upstream, or kept as outstanding with a comment. */
export async function resolveFinding(run: RunHandle, request: unknown, now = new Date()): Promise<IntegrationStatus> {
  const s = await current(run);
  const result = resolve(s.findings, s.resolutions.map(({ current: _, ...r }) => r), request, s.output.inputDigest, now);
  if (!result.ok) throw thrown(result);
  await run.writeJson(`${dirOf(s.revision)}/resolutions.json`, result.resolutions);
  return integrationStatus(run);
}

/** Records the architect's decision on the whole result; refused while blocking findings or unresolved warnings remain. */
export async function decideIntegration(run: RunHandle, request: unknown, now = new Date()): Promise<IntegrationStatus> {
  const s = await current(run);
  const proposalHash = proposalHashOf(s.output);
  const result = decide({
    findings: s.findings, resolutions: s.resolutions.map(({ current: _, ...r }) => r), earlier: s.decisions.map(({ current: _, ...d }) => d),
    inputDigest: s.output.inputDigest, proposalHash, stale: s.stale, provisionalStyle: s.output.provisional,
  }, request, now);
  if (!result.ok) throw thrown(result);
  const dir = dirOf(s.revision);
  const resolved = [...currentResolutions(s.resolutions, s.output.inputDigest, s.findings).values()];
  await run.write([
    { path: `${dir}/proposals/${proposalHash}.json`, kind: 'json', value: { input: s.input, output: s.output, findings: s.findings, resolutions: resolved } },
    { path: `${dir}/decisions.json`, kind: 'json', value: result.decisions },
  ]);
  return integrationStatus(run);
}
