import { cycles } from '../src/core/graph.js';

// Pure metrics over one run carried through stages 4.2–4.8 (eval/pipeline-report.ts loads the artefacts from the
// run store; eval/pipeline-carry.ts makes the scripted reviewer decisions; eval/compare.ts sets repeated runs side by
// side). No LLM, no database here.
// Every artefact is read loosely: a missing artefact makes its metrics null, a missing list counts as empty.

type Json = Record<string, any>;

/** The artefacts of one run that the metrics read; null when the run does not have it. */
export interface PipelineArtefacts {
  caseName: string;
  runId: string;
  summary: Json | null;
  input: Json | null;
  clarify: Json | null;
  workflows: Json | null;
  /** Step 4's mapping (revision 0). */
  mapping: Json | null;
  /** The mapping of the final revision: step 4 for revision 0, else step 7's. */
  finalMapping: Json | null;
  model: Json | null;
  /** Step 7's output on each revision from 0 to the final one; null where step 7 did not run. */
  passes: (Json | null)[];
  reviews: Json | null;
  quantum: { rounds: number; proposal: Json | null; analysis: Json | null; options: Json | null; selection: Json | null };
  style: { output: Json | null; decisions: Json[] | null };
  integration: { output: Json | null; findings: Json[] | null; decisions: Json[] | null };
  deployment: { state: Json | null; model: Json | null; findings: Json[] | null; decisions: Json | null };
  carry: Json | null;
  /** Paths of raw.json artefacts that are a cache replay (`cached: true`). */
  cachedRaw: string[];
  /** The text of every attempts.jsonl of the run, whatever the stage. */
  attempts: string[];
}

interface GoldQuestion { id: string; requirementId: string; questionPattern: string }

/** Step 1 gold expectations (cases/<case>/gold/1-clarify.json): issues that must be raised, questions already answered by the input. */
export interface ClarifyGold {
  /** `status: "draft"` in the file: nobody has confirmed it, so every figure that rests on it says so. */
  draft: boolean;
  mustRaise: GoldQuestion[];
  alreadyInInput: GoldQuestion[];
}

/** The expectations of a gold file; null when it has none on the questions. */
export function clarifyGold(file: Json | null): ClarifyGold | null {
  if (!Array.isArray(file?.mustRaise)) return null;
  return { draft: file.status === 'draft', mustRaise: file.mustRaise, alreadyInInput: file.alreadyInInput ?? [] };
}

const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
export const share = (part: number, whole: number): number | null => (whole === 0 ? null : part / whole);

/** Counts of each value; a missing value counts as `unknown`. */
export function counts(values: unknown[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of values) {
    const k = typeof v === 'string' && v !== '' ? v : 'unknown';
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

// ------------------------------------------------------------------ 4.2–4.3 (steps 0–8)

export function requirementMetrics(input: Json | null) {
  if (!input) return null;
  const fr = list(input.functional_requirements);
  const all = [...fr, ...list(input.non_functional_requirements), ...list(input.constraints)];
  return {
    fr: fr.length,
    nfr: list(input.non_functional_requirements).length,
    constraints: list(input.constraints).length,
    acceptanceCriteria: all.reduce((n, r) => n + strings(r.acceptance_criteria).length, 0),
  };
}

const matches = (pattern: string, text: string) => new RegExp(pattern, 'iu').test(text);

export function questionMetrics(clarify: Json | null, gold: ClarifyGold | null = null) {
  if (!clarify) return null;
  const issues = list(clarify.issues);
  const questions = issues.filter((i) => typeof i.question === 'string' && i.question.trim() !== '');
  const withOptions = questions.filter((q) => strings(q.options).length === 3 && Number.isInteger(q.recommended));
  const hits = (item: GoldQuestion) =>
    questions.filter((q) => strings(q.requirementIds).includes(item.requirementId) && matches(item.questionPattern, String(q.question))).length;
  const missed = (gold?.mustRaise ?? []).filter((m) => hits(m) === 0).map((m) => m.id);
  return {
    issues: issues.length,
    questions: questions.length,
    neededBy: counts(questions.map((q) => q.neededBy)),
    withThreeOptions: withOptions.length,
    /** Gold checks where the case has them: each must-raise item hit, and questions on what the input already says. */
    gold: gold ? {
      draft: gold.draft,
      mustRaiseHit: gold.mustRaise.length - missed.length,
      mustRaise: gold.mustRaise.length,
      missed,
      alreadyInInputAsked: gold.alreadyInInput.reduce((n, m) => n + hits(m), 0),
    } : null,
  };
}

/**
 * Coverage of a mapping, for acceptance criteria and for whole requirements (the cases without criteria):
 * covered, partial, system-wide, and mapped to at least one component, over the targets of the input.
 */
export function coverageMetrics(mapping: Json | null, input: Json | null) {
  if (!mapping) return null;
  const r = requirementMetrics(input);
  const isCriterion = (m: Json) => m.target && m.target.criterionIndex !== null && m.target.criterionIndex !== undefined;
  const of = (records: Json[], targets: number) => {
    const covered = records.filter((m) => m.status === 'covered').length;
    const mapped = records.filter((m) => strings(m.componentIds).length > 0).length;
    return {
      targets, covered, mapped,
      partial: records.filter((m) => m.status === 'partial').length,
      systemWide: records.filter((m) => m.status === 'system_wide').length,
      coveredShare: share(covered, targets), mappedShare: share(mapped, targets),
    };
  };
  const records = list(mapping.mappings);
  return {
    criteria: of(records.filter(isCriterion), r?.acceptanceCriteria ?? 0),
    requirements: of(records.filter((m) => m.target && !isCriterion(m)), r ? r.fr + r.nfr + r.constraints : 0),
  };
}

export function modelMetrics(model: Json | null) {
  if (!model) return null;
  const components = list(model.components);
  const internal = components.filter((c) => c.kind !== 'external_system');
  const relationships = list(model.relationships);
  const edges = relationships.map((r) => ({ from: String(r.from), to: String(r.to) }));
  const responsibilities = components.flatMap((c) => list(c.responsibilities));
  const [largest] = [...internal].sort((a, b) => list(b.responsibilities).length - list(a.responsibilities).length);
  const unsupported = relationships.filter((r) => strings(r.sourceRequirementIds).length === 0);
  const unknown = [...responsibilities, ...relationships].filter((r) => r.basis === 'unknown').length;
  return {
    components: internal.length,
    externalSystems: components.length - internal.length,
    responsibilities: responsibilities.length,
    /** The internal component with the most responsibilities. */
    largestComponent: largest ? { name: String(largest.name), responsibilities: list(largest.responsibilities).length } : null,
    relationships: relationships.length,
    /** Internal components that depend on each other in a circle: how many are in each circle, the largest first. */
    cycles: cycles(internal.map((c) => String(c.id)), edges).map((group) => group.length).sort((a, b) => b - a),
    unsupportedRelationships: unsupported.length,
    unsupportedShare: share(unsupported.length, relationships.length),
    relationshipBasis: counts(relationships.map((r) => r.basis)),
    /** Responsibilities and relationships marked `unknown`, over both. */
    unknownShare: share(unknown, responsibilities.length + relationships.length),
    modes: counts(relationships.map((r) => r.mode)),
    revision: typeof model.revision === 'number' ? model.revision : null,
    stopped: typeof model.stopped === 'string' ? model.stopped : null,
    openIssues: strings(model.openIssueIds).length,
    openQuestions: list(model.openQuestions).length,
  };
}

/**
 * The restructure loop (7 → 5–6): the issues step 7 was given in each pass, and those open when it stopped; null for a
 * model from before the loop. Dependency cycles are left out of both, because they became issues only on 27/12/2026
 * (docs/adr/0015) and older runs would look better for it; `openCycles` counts the ones left open. A pass on the final
 * revision counts only when the loop can have ended with it (it changed nothing): any other output found there is left
 * from an earlier build of the run.
 */
export function loopMetrics(passes: (Json | null)[], model: Json | null) {
  if (!Array.isArray(model?.openIssueIds)) return null;
  const last = Number(model.revision);
  const ended = model.stopped !== 'no_issues' && model.stopped !== 'limit';
  const ran = passes.filter((p, n) => p && (n < last || (n === last && ended && (p.model?.revision ?? last) === last)));
  const open = strings(model.openIssueIds);
  const openCycles = open.filter((id) => /^CY\d+$/.test(id)).length;
  return {
    issuesPerPass: ran.map((p) => list(p!.issues).filter((i) => i.source !== 'cycle').length),
    open: open.length - openCycles,
    openCycles,
  };
}

export function dataPolicyMetrics(workflows: Json | null) {
  if (!workflows) return null;
  return counts(list(workflows.data).map((d) => d.policy));
}

// ------------------------------------------------------------------ 4.4–4.8

export function reviewMetrics(reviews: Json | null) {
  const all = list(reviews?.reviews);
  const last = all.at(-1);
  return last ? { decision: String(last.decision), revision: last.revision as number, reviews: all.length } : null;
}

export function quantumMetrics(q: PipelineArtefacts['quantum']) {
  if (!q.proposal && !q.analysis) return null;
  const partitions = q.options?.partitions ?? null;
  const proposals = list(q.options?.count?.record?.proposals);
  const sensitivity = q.options?.labelSensitivity;
  return {
    components: list(q.proposal?.components).length,
    edges: list(q.proposal?.edges).length,
    stores: list(q.proposal?.stores).length,
    rounds: q.rounds,
    searchStatus: q.analysis?.search?.status ?? null,
    feasible: typeof q.analysis?.feasibleCount === 'number' ? q.analysis.feasibleCount : null,
    frontier: list(q.analysis?.frontier).length,
    llmPartitions: partitions ? { proposed: partitions.summary?.llmProposed ?? 0, valid: partitions.summary?.llmValid ?? 0, agreeing: strings(partitions.summary?.agreements).length, agreesWithLeader: Boolean(partitions.summary?.llmAgreesWithLeader) } : null,
    countProposals: proposals.map((p) => Number(p.llmCount)),
    /** Proposals whose count the guard changed. */
    guardCapped: proposals.filter((p) => p.guardedCount !== p.llmCount).length,
    leaderK: q.options?.leader?.k ?? null,
    confirmed: q.selection ? { k: q.selection.k as number, option: (q.selection.option as string | null) ?? null, guard: String(q.selection.guardStatus) } : null,
    /** The labels that change the number of quanta when one of them is taken away; null when the round did not check. */
    labelSensitivity: sensitivity ? { checked: Number(sensitivity.checked), changes: list(sensitivity.changes) } : null,
  };
}

export function styleMetrics(s: PipelineArtefacts['style']) {
  if (!s.output) return null;
  const last = list(s.decisions).at(-1);
  const [first, second] = list(s.output.bundles);
  return {
    state: String(s.output.state),
    top: first?.l1 ?? null,
    /** How far B of the top bundle is above B of the next one; null without a second bundle. */
    lead: first && second ? Number(first.b) - Number(second.b) : null,
    requiredCards: list(s.output.cards).filter((c) => c.required).length,
    decision: last ? { decision: String(last.decision), l1: last.l1 ?? null } : null,
  };
}

export function integrationMetrics(i: PipelineArtefacts['integration']) {
  if (!i.output) return null;
  const findings = list(i.findings);
  const obligations = list(i.output.obligations);
  const placed = obligations.filter((o) => o.status === 'assigned' || o.status === 'deployment').length;
  const last = list(i.decisions).at(-1);
  return {
    connectors: list(i.output.connectors).length,
    connectorKinds: counts(list(i.output.connectors).map((c) => c.kind)),
    findingsByFamily: counts(findings.map((f) => f.family)),
    findingsBySeverity: counts(findings.map((f) => f.severity)),
    reflexion: {
      convergent: strings(i.output.reflexion?.convergent).length,
      divergent: strings(i.output.reflexion?.divergent).length,
      absent: strings(i.output.reflexion?.absent).length,
    },
    obligations: obligations.length,
    obligationStatus: counts(obligations.map((o) => o.status)),
    /** Obligations assigned to quanta or handed to deployment, over all. */
    obligationCoverage: share(placed, obligations.length),
    provisional: Boolean(i.output.provisional),
    decision: last ? { decision: String(last.decision), provisional: Boolean(last.provisional) } : null,
  };
}

export function deploymentMetrics(d: PipelineArtefacts['deployment']) {
  if (!d.state || !d.model) return null;
  const facts = list(d.state.facts);
  const nodes = list(d.model.nodes);
  const deployments = list(d.model.deployments);
  const findings = list(d.findings);
  const last = list(d.decisions?.decisions).at(-1);
  return {
    facts: facts.length,
    factKinds: counts(facts.map((f) => f.kind)),
    factBasis: counts(facts.map((f) => f.basis)),
    nodes: nodes.length,
    nodeKinds: counts(nodes.map((n) => n.kind)),
    artifacts: list(d.model.artifacts).length,
    paths: list(d.model.paths).length,
    findingsByRule: counts(findings.map((f) => `${f.severity}:${f.ruleId}`)),
    /** Nodes and deployments (artifact on node) resting on an explicit requirement fact. */
    explicitNodes: share(nodes.filter((n) => n.basis === 'explicit').length, nodes.length),
    explicitDeployments: share(deployments.filter((x) => x.basis === 'explicit').length, deployments.length),
    decision: last ? { decision: String(last.decision), provisional: Boolean(last.provisional) } : null,
  };
}

// ------------------------------------------------------------------ cost

export interface StageCost { calls: number; cached: number; tokens: number; seconds: number }

const STAGE_OF_STEP: Record<string, string> = {
  '1-clarify': '4.2', '2-workflows': '4.3', '3-components': '4.3', '4-mapping': '4.3',
  '5-interactions': '4.3', '6-characteristics': '4.3', '7-restructure': '4.3', '8-render': '4.3',
};

/** Calls, replayed calls, tokens (prompt + completion) and LLM seconds per stage, from the run summary and the 4.5/4.8 usage records. */
export function costMetrics(a: Pick<PipelineArtefacts, 'summary' | 'quantum' | 'deployment' | 'cachedRaw'>): Record<string, StageCost> {
  const out: Record<string, StageCost> = {};
  const add = (stage: string, c: Partial<StageCost>) => {
    const t = (out[stage] ??= { calls: 0, cached: 0, tokens: 0, seconds: 0 });
    t.calls += c.calls ?? 0;
    t.cached += c.cached ?? 0;
    t.tokens += c.tokens ?? 0;
    t.seconds += c.seconds ?? 0;
  };
  for (const r of list(a.summary?.rows)) {
    const stage = STAGE_OF_STEP[String(r.step).split('@')[0]!];
    if (stage) add(stage, { calls: Number(r.calls ?? 0), tokens: Number(r.prompt ?? 0) + Number(r.completion ?? 0), seconds: Number(r.ms ?? 0) / 1000 });
  }
  for (const p of a.cachedRaw) {
    const stage = STAGE_OF_STEP[p.split('/')[0]!];
    if (stage) add(stage, { cached: 1 });
  }
  const usage = (stage: string, calls: Json[]) => {
    for (const u of calls) {
      add(stage, { calls: Number(u.attempts ?? 1), cached: u.cached ? 1 : 0, tokens: Number(u.usage?.promptTokens ?? 0) + Number(u.usage?.completionTokens ?? 0), seconds: Number(u.latencyMs ?? 0) / 1000 });
    }
  };
  usage('4.5', [...list(a.quantum.options?.partitions?.usage), ...list(a.quantum.options?.count?.usage)]);
  usage('4.8', list(a.deployment.state?.usage ? [a.deployment.state.usage] : []));
  const total: StageCost = { calls: 0, cached: 0, tokens: 0, seconds: 0 };
  for (const c of Object.values(out)) {
    total.calls += c.calls;
    total.cached += c.cached;
    total.tokens += c.tokens;
    total.seconds += c.seconds;
  }
  return { ...out, total };
}

/**
 * Every HTTP call of the run, retries and all stages included, from its attempts.jsonl texts: the tokens a cost at list
 * price is computed from. A response replayed from the cache made no call and is not in here.
 */
export function callMetrics(attempts: string[]) {
  const calls = attempts.flatMap((text) => text.split('\n')).flatMap((line): Json[] => {
    try { return [JSON.parse(line)]; } catch { return []; } // blank, or cut short by a crash
  });
  const sum = (key: string) => calls.reduce((n, c) => n + Number(c[key] ?? 0), 0);
  return {
    calls: calls.length, retries: calls.filter((c) => c.attempt > 1).length,
    promptTokens: sum('promptTokens'), completionTokens: sum('completionTokens'), seconds: sum('ms') / 1000,
  };
}

// ------------------------------------------------------------------ one run

export function pipelineMetrics(a: PipelineArtefacts, gold: ClarifyGold | null = null) {
  return {
    caseName: a.caseName,
    runId: a.runId,
    requirements: requirementMetrics(a.input),
    questions: questionMetrics(a.clarify, gold),
    coverageStep4: coverageMetrics(a.mapping, a.input),
    coverageFinal: coverageMetrics(a.finalMapping, a.input),
    model: modelMetrics(a.model),
    loop: loopMetrics(a.passes, a.model),
    dataPolicy: dataPolicyMetrics(a.workflows),
    review: reviewMetrics(a.reviews),
    quantum: quantumMetrics(a.quantum),
    style: styleMetrics(a.style),
    integration: integrationMetrics(a.integration),
    deployment: deploymentMetrics(a.deployment),
    stages: list(a.carry?.outcomes).map((o) => ({ stage: String(o.stage), ok: Boolean(o.ok), note: String(o.note ?? '') })),
    cost: costMetrics(a),
    calls: callMetrics(a.attempts),
  };
}
export type PipelineMetrics = ReturnType<typeof pipelineMetrics>;
