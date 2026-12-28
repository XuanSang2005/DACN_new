import { TERMS } from '../src/contracts/glossary.js';
import { type Criterion, FACT_KINDS, type Issue, issuesOf, JUDGE_RULES, RUBRIC } from './judge-rubric.js';

// Cuts one run into the tasks the judge works on (eval/judge.ts writes them; the judge-diagrams skill hands each
// to a judge agent). Pure: no file, no database, no LLM. Code decides which records are judged and gives every
// unit its id; the judge only gives a verdict per unit.
//
// A task is self-contained and blind: the criterion, the rules, the units and the texts (`sources`) the units are
// judged against, with no case name or run id. Evidence quotes are checked against `sources` (judge-score.ts).

type Json = Record<string, any>;

export interface JudgeAnswer {
  requirementIds: string[];
  question: string;
  answer: string;
  /** The pipeline's recommended option, not an answer of the Solution Architect. */
  assumed: boolean;
}

/** What the tasks are built from. `model` or `deployment` null: the criteria of that diagram have no task. */
export interface JudgeMaterial {
  input: Json;
  answers: JudgeAnswer[];
  /** The component model of the final revision: `components`, `relationships`. */
  model: Json | null;
  deployment: { facts: Json[]; model: Json; findings: Json[]; quanta: Json[]; stores: Json[] } | null;
}

export interface Unit {
  id: string;
  /** The record being judged, as text. */
  record: string;
  /** Ids of the sources this unit is judged against, besides the task's `shared`. */
  see: string[];
}

export interface Task {
  /** The criterion id, with `.1`, `.2` when its units are split over several tasks. */
  task: string;
  criterion: {
    id: string;
    name: string;
    question: string;
    unit: string;
    definitions: string[];
    levels: Criterion['levels'];
    issues: Record<string, Issue>;
    boundaries: string[];
    examples: Criterion['examples'];
  };
  rules: string[];
  /** Ids of the sources every unit is judged against. */
  shared: string[];
  sources: Record<string, string>;
  units: Unit[];
}

/** Units one judge agent gets in one task. */
export const MAX_UNITS = 40;

const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const ids = (v: unknown) => strings(v).join(', ') || 'none';
const NONE = '(none)';

// ------------------------------------------------------------------ sources

const KINDS = [
  ['functional_requirements', 'Functional requirement'],
  ['non_functional_requirements', 'Non-functional requirement'],
  ['constraints', 'Constraint'],
] as const;

interface Req { id: string; kind: (typeof KINDS)[number][0]; text: string }

function requirementsOf(m: JudgeMaterial): Req[] {
  return KINDS.flatMap(([kind, label]) => list(m.input[kind]).map((r) => {
    const about = m.answers.filter((a) => a.requirementIds.includes(r.id));
    const answered = about.filter((a) => !a.assumed);
    const assumed = about.filter((a) => a.assumed);
    const criteria = strings(r.acceptance_criteria);
    return {
      id: String(r.id),
      kind,
      text: [
        `${label} ${r.id}${r.title ? `: ${r.title}` : ''}`,
        `Text: ${r.text}`,
        ...(criteria.length ? ['Acceptance criteria:', ...criteria.map((c, i) => `${i + 1}. ${c}`)] : []),
        ...(answered.length ? ['Answers of the Solution Architect about this requirement:', ...answered.map((a) => `- Question: ${a.question} Answer: ${a.answer}`)] : []),
        ...(assumed.length ? ['Assumed answers about this requirement (NOT given by the Solution Architect):', ...assumed.map((a) => `- Question: ${a.question} Assumed answer: ${a.answer}`)] : []),
      ].join('\n'),
    };
  }));
}

const req = (id: string) => `requirement:${id}`;
const comp = (id: string) => `component:${id}`;
const fact = (id: string) => `fact:${id}`;

function componentText(c: Json): string {
  const responsibilities = list(c.responsibilities);
  return [
    `Component ${c.id}: ${c.name} (kind ${c.kind})`,
    `Purpose: ${c.purpose}`,
    ...(c.boundaryRationale ? [`Boundary rationale: ${c.boundaryRationale}`] : []),
    'Responsibilities:',
    ...(responsibilities.length ? responsibilities.map((r) => `[${r.id}] ${r.text}`) : [NONE]),
  ].join('\n');
}

const factLine = (f: Json) => `Fact ${f.id} (kind ${f.kind}; applies to ${f.appliesTo}; basis ${f.basis}; cites ${f.requirementId ?? 'no requirement'}): ${f.statement}`;

function deploymentText(model: Json, componentNames: Map<string, string>, storeNames: Map<string, string>): string {
  const env = model.environment ?? {};
  const named = (v: unknown, names: Map<string, string>) => strings(v).map((id) => `${id} ${names.get(id) ?? ''}`.trim()).join(', ') || 'none';
  const lines = (title: string, rows: string[]) => [title, ...(rows.length ? rows : [NONE])];
  return [
    `Environment ${env.id}: ${env.name} (kind ${env.kind}; basis ${env.basis}; facts ${ids(env.factIds)})`,
    ...lines('Nodes:', list(model.nodes).map(nodeText)),
    ...lines('Artifacts:', list(model.artifacts).map((a) =>
      `- ${a.id}: ${a.name} (kind ${a.kind}; quantum ${a.quantumId ?? 'none'}; components ${named(a.manifests, componentNames)}; data ${named(a.dataIds, storeNames)}; facts ${ids(a.factIds)})`)),
    ...lines('Deployments:', list(model.deployments).map((d) => `- ${d.artifactId} on ${d.nodeId} (basis ${d.basis}; facts ${ids(d.factIds)}). Reason: ${d.reason}`)),
    ...lines('Communication paths:', list(model.paths).map((p) =>
      `- ${p.id}: ${p.fromNodeId} → ${p.toNodeId} (protocol ${p.protocol}; crosses the environment boundary: ${p.crossesBoundary ? 'yes' : 'no'}; connectors ${ids(p.connectorIds)}; relationships ${ids(p.relationshipIds)}; data stores ${named(p.storeIds, storeNames)}; facts ${ids(p.factIds)})`)),
  ].join('\n');
}

const nodeText = (n: Json) =>
  `- ${n.id}: ${n.name} (kind ${n.kind}; parent ${n.parentId ?? 'none'}; origin ${n.origin}; basis ${n.basis}; facts ${ids(n.factIds)}). Reason: ${n.reason}`;

// ------------------------------------------------------------------ units

interface Draft { criterion: Criterion; shared: string[]; units: Unit[] }

function componentDrafts(m: JudgeMaterial, reqs: Req[], sources: Record<string, string>): Draft[] {
  if (!m.model) return [];
  const known = new Set(reqs.map((r) => r.id));
  const components = list(m.model.components);
  const relationships = list(m.model.relationships);
  const byId = new Map(components.map((c) => [String(c.id), c]));
  const internal = components.filter((c) => c.kind !== 'external_system' && list(c.responsibilities).length > 0);
  const cited = (r: Json) => strings(r.sourceRequirementIds).filter((id) => known.has(id));
  const claims = (r: Json) => r.basis === 'explicit' || r.basis === 'inferred';
  const name = (id: unknown) => `${id} "${byId.get(String(id))?.name ?? 'unknown component'}"`;

  for (const c of components) sources[comp(c.id)] = componentText(c);
  sources.COMPONENTS = components.map((c) => `${c.id}: ${c.name} (kind ${c.kind}) — ${c.purpose}`).join('\n') || NONE;
  sources.CONTEXT = [`System: ${m.input.title ?? ''}`, `Context: ${m.input.context ?? ''}`, `Actors: ${strings(m.input.actors).join(', ') || NONE}`].join('\n');

  const label = (r: Json) => `\nbasis: ${r.basis}; cites: ${ids(r.sourceRequirementIds)}`;
  const responsibility = (c: Json, r: Json) => `Responsibility ${r.id} of component ${c.id} "${c.name}" (purpose: ${c.purpose}): ${r.text}`;
  const relationship = (r: Json) => `Relationship ${r.id}: ${name(r.from)} (from) → ${name(r.to)} (to). Capability: ${r.capability}. Rationale: ${r.rationale ?? NONE}`;
  const responsibilities = components.flatMap((c) => list(c.responsibilities).map((r) => ({ c, r })));
  const everyRequirement = reqs.map((r) => req(r.id));
  const everyComponent = components.map((c) => comp(c.id));

  const pairs = internal.flatMap((a, i) => internal.slice(i + 1).map((b) => [a, b] as const));
  const [C1, C2, C3, C4, C5, C6, C7] = RUBRIC.filter((c) => c.diagram === 'component') as [Criterion, Criterion, Criterion, Criterion, Criterion, Criterion, Criterion];
  return [
    {
      criterion: C1,
      shared: [],
      units: [
        ...responsibilities.filter(({ r }) => claims(r) && cited(r).length > 0).map(({ c, r }) => ({ id: String(r.id), record: responsibility(c, r), see: cited(r).map(req) })),
        ...relationships.filter((r) => claims(r) && cited(r).length > 0).map((r) => ({ id: String(r.id), record: relationship(r), see: cited(r).map(req) })),
      ],
    },
    {
      criterion: C2,
      shared: ['CONTEXT', ...everyRequirement],
      units: [
        ...responsibilities.filter(({ r }) => claims(r)).map(({ c, r }) => ({ id: String(r.id), record: responsibility(c, r) + label(r), see: [] })),
        ...relationships.filter(claims).map((r) => ({ id: String(r.id), record: relationship(r) + label(r), see: [] })),
      ],
    },
    {
      criterion: C3,
      shared: everyComponent,
      units: reqs.filter((r) => r.kind === 'functional_requirements').map((r) => ({ id: r.id, record: r.text, see: [] })),
    },
    { criterion: C4, shared: ['COMPONENTS'], units: internal.map((c) => ({ id: String(c.id), record: componentText(c), see: [] })) },
    {
      criterion: C5,
      shared: [],
      units: pairs.map(([a, b]) => ({ id: `${a.id}+${b.id}`, record: `Components ${a.id} "${a.name}" and ${b.id} "${b.name}".`, see: [comp(a.id), comp(b.id)] })),
    },
    {
      criterion: C6,
      shared: [],
      units: relationships.map((r) => ({
        id: String(r.id),
        record: relationship(r),
        see: [...new Set([r.from, r.to].filter((id) => byId.has(String(id))).map(comp)), ...cited(r).map(req)],
      })),
    },
    { criterion: C7, shared: ['CONTEXT', ...everyRequirement], units: components.map((c) => ({ id: String(c.id), record: componentText(c), see: [] })) },
  ];
}

function deploymentDrafts(m: JudgeMaterial, reqs: Req[], sources: Record<string, string>): Draft[] {
  const d = m.deployment;
  if (!d) return [];
  const known = new Set(reqs.map((r) => r.id));
  const components = list(m.model?.components);
  const componentNames = new Map(components.map((c) => [String(c.id), String(c.name)]));
  const storeNames = new Map(d.stores.map((s) => [String(s.id), String(s.name)]));
  const facts = d.facts.filter((f) => f.review !== 'rejected');
  const stated = facts.filter((f) => f.kind !== 'none' && known.has(f.requirementId));
  const nodes = list(d.model.nodes);
  const artifacts = new Map(list(d.model.artifacts).map((a) => [String(a.id), a]));
  const nodeById = new Map(nodes.map((n) => [String(n.id), n]));
  const factById = new Map(facts.map((f) => [String(f.id), f]));
  const external = components.filter((c) => c.kind === 'external_system');

  for (const f of facts) sources[fact(f.id)] = factLine(f);
  sources.FACT_KINDS = Object.entries(FACT_KINDS).map(([kind, text]) => `${kind}: ${text}`).join('\n');
  sources.FACTS = facts.map(factLine).join('\n') || NONE;
  sources.SCOPES = [
    'system: the whole system',
    ...d.quanta.map((q) => `${q.id}: quantum "${q.name}" (components ${strings(q.componentIds).map((id) => componentNames.get(id) ?? id).join(', ') || 'none'})`),
    ...d.stores.map((s) => `${s.id}: data store "${s.name}"`),
  ].join('\n');
  sources.QUANTA = d.quanta.map((q) => `${q.id}: ${q.name} (approved style ${q.style}; distribution ${q.distribution})`).join('\n') || NONE;
  sources.EXTERNAL_SYSTEMS = external.map((c) => `${c.id}: ${c.name} — ${c.purpose}`).join('\n') || NONE;
  sources.MODEL = deploymentText(d.model, componentNames, storeNames);
  sources.FINDINGS = d.findings.map((f) => `- ${f.severity} ${f.ruleId}${f.recordId ? ` (${f.recordId})` : ''}: ${f.message}`).join('\n') || NONE;

  const factsCall = reqs.filter((r) => r.kind !== 'functional_requirements' || facts.some((f) => f.requirementId === r.id));
  const grounds = (factIds: unknown) => strings(factIds).flatMap((id) => {
    const f = factById.get(id);
    return f ? [fact(id), ...(known.has(f.requirementId) ? [req(f.requirementId)] : [])] : [];
  });
  const artifactText = (a: Json | undefined, id: string) => (a
    ? `${id} "${a.name}" (kind ${a.kind}; quantum ${a.quantumId ?? 'none'}; components ${strings(a.manifests).map((c) => componentNames.get(c) ?? c).join(', ') || 'none'}; data ${strings(a.dataIds).map((s) => storeNames.get(s) ?? s).join(', ') || 'none'}; facts ${ids(a.factIds)})`
    : `${id} (not in the model)`);
  const placedOn = (n: Json | undefined, id: string) => (n ? `${id} "${n.name}" (kind ${n.kind}; parent ${n.parentId ?? 'none'}; origin ${n.origin})` : `${id} (not in the model)`);

  const [D1, D2, D3, D4, D5] = RUBRIC.filter((c) => c.diagram === 'deployment') as [Criterion, Criterion, Criterion, Criterion, Criterion];
  return [
    { criterion: D1, shared: ['FACT_KINDS', 'SCOPES'], units: stated.map((f) => ({ id: String(f.id), record: factLine(f), see: [req(f.requirementId)] })) },
    {
      criterion: D2,
      shared: ['FACT_KINDS'],
      units: factsCall.map((r) => {
        const own = facts.filter((f) => f.requirementId === r.id);
        return { id: r.id, record: [`Facts recorded for requirement ${r.id}:`, ...(own.length ? own.map((f) => `- ${factLine(f)}`) : ['- (no fact recorded)'])].join('\n'), see: [req(r.id)] };
      }),
    },
    { criterion: D3, shared: ['MODEL', 'FINDINGS', 'SCOPES'], units: stated.map((f) => ({ id: String(f.id), record: factLine(f), see: [req(f.requirementId)] })) },
    {
      criterion: D4,
      shared: ['FACTS', 'EXTERNAL_SYSTEMS', 'QUANTA'],
      units: nodes.map((n) => ({ id: String(n.id), record: `Node ${nodeText(n).slice(2)}`, see: [...new Set(grounds(n.factIds))] })),
    },
    {
      criterion: D5,
      shared: ['FACTS', 'SCOPES'],
      units: list(d.model.deployments).map((x) => ({
        id: `${x.artifactId}@${x.nodeId}`,
        record: `Deployment: artifact ${artifactText(artifacts.get(String(x.artifactId)), String(x.artifactId))} on node ${placedOn(nodeById.get(String(x.nodeId)), String(x.nodeId))}. Basis ${x.basis}; facts listed ${ids(x.factIds)}. Reason: ${x.reason}`,
        see: [],
      })),
    },
  ];
}

// ------------------------------------------------------------------ tasks

const chunks = <T>(items: T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** The tasks of one run: one per criterion that has units, split when a criterion has more than `MAX_UNITS`. */
export function buildTasks(m: JudgeMaterial, only: readonly string[] = []): Task[] {
  const reqs = requirementsOf(m);
  const sources: Record<string, string> = Object.fromEntries(reqs.map((r) => [req(r.id), r.text]));
  const drafts = [...componentDrafts(m, reqs, sources), ...deploymentDrafts(m, reqs, sources)];
  return drafts
    .filter((d) => d.units.length > 0 && (only.length === 0 || only.includes(d.criterion.id)))
    .flatMap(({ criterion: c, shared, units }) => {
      const parts = chunks(units, MAX_UNITS);
      return parts.map((part, i) => {
        const used = [...new Set([...shared, ...part.flatMap((u) => u.see)])].filter((id) => sources[id] !== undefined);
        return {
          task: parts.length === 1 ? c.id : `${c.id}.${i + 1}`,
          criterion: {
            id: c.id, name: c.name, question: c.question, unit: c.unit,
            definitions: c.terms.map((t) => TERMS[t]),
            levels: c.levels, issues: issuesOf(c), boundaries: c.boundaries, examples: c.examples,
          },
          rules: JUDGE_RULES,
          shared: shared.filter((id) => sources[id] !== undefined),
          sources: Object.fromEntries(used.map((id) => [id, sources[id]!])),
          units: part,
        };
      });
    });
}
