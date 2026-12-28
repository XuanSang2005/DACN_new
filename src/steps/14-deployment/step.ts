import type { Finding } from '../../contracts/finding.js';
import { writeArtefact } from '../../core/artefacts.js';
import { graphvizAvailable, type RenderOptions, runPlantUml } from '../../core/plantuml.js';
import { drawingWidth, tidyLines } from '../../core/tidy-lines.js';
import type { ReasoningEffort } from '../../llm/config.js';
import { callStructured, type Usage } from '../../llm/structured.js';
import { checkModel } from './check.js';
import {
  appliesToIds, buildFactsSchema, type DeploymentFact, type DeploymentInput, type DeploymentModel, type FactReview, type PlacementEdit,
} from './contract.js';
import { derive } from './derive.js';
import { checkRendered, generateDeployment } from './generate.js';
import { normalizeFacts } from './normalize.js';
import { buildFactsMessages, factRequirements } from './prompt.js';
import { finding, RULES } from './rules.js';

export * from './contract.js';

// Stage 4.8 (ADR 0007 point 2): one LLM call that turns requirements into sourced deployment facts
// (`extractFacts`), and the code that derives, checks and draws the deployment model from them (`buildDeployment`).
//
// Artefacts of the call, under `options.artefactDir`: input.json, request.json, raw.json (+ attempts.jsonl),
// normalized.json, output.json, findings.json. buildDeployment writes nothing; the pipeline stores its result.

const STEP = '14-deployment';

export interface FactsOptions {
  artefactDir: string;
  sample?: number;
  reasoningEffort?: ReasoningEffort;
  /** False forces a new call (live tests, a fresh UI run). */
  useCache?: boolean;
}

/** Test seam only. */
export interface FactsDeps { callStructured: typeof callStructured }

export interface CallUsage { name: string; ok: boolean; usage: Usage; latencyMs: number; attempts: number; cached: boolean }

export interface FactsResult {
  facts: DeploymentFact[];
  findings: Finding[];
  /** Null when no call was made. */
  usage: CallUsage | null;
}

/** One `deployment-facts` call. Never throws on a provider failure: its LLM-* findings (blocking) come back with no facts. */
export async function extractFacts(input: DeploymentInput, options: FactsOptions, deps: Partial<FactsDeps> = {}): Promise<FactsResult> {
  const dir = options.artefactDir;
  writeArtefact(dir, 'input.json', input);
  const finish = (facts: DeploymentFact[], findings: Finding[], usage: CallUsage | null): FactsResult => {
    writeArtefact(dir, 'output.json', { facts });
    writeArtefact(dir, 'findings.json', findings);
    return { facts, findings, usage };
  };
  const requirementIds = factRequirements(input).map((r) => r.id);
  if (requirementIds.length === 0) {
    return finish([], [finding(RULES.NO_FACT_SOURCES, 'info', '/facts', 'The input has no non-functional requirement or constraint; no facts call is made.')], null);
  }
  const appliesTo = appliesToIds(input);
  const response = await (deps.callStructured ?? callStructured)({
    step: STEP,
    name: 'deployment-facts',
    schema: buildFactsSchema(requirementIds, appliesTo),
    messages: buildFactsMessages(input),
    artefactDir: dir,
    ...(options.sample === undefined ? {} : { sample: options.sample }),
    ...(options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort }),
    ...(options.useCache === undefined ? {} : { useCache: options.useCache }),
    // The server makes this call in its own process, so it counts its own: LLM_MAX_CALLS limits one action, not the server's life.
  }, { budget: { used: 0 } });
  const usage: CallUsage = { name: 'deployment-facts', ok: response.ok, usage: response.usage, latencyMs: response.latencyMs, attempts: response.attempts, cached: response.cached };
  if (!response.ok) return finish([], [...response.findings], usage);
  const normalized = normalizeFacts(response.data, { requirementIds, appliesTo });
  writeArtefact(dir, 'normalized.json', normalized);
  return finish(normalized.facts, [...response.findings, ...normalized.findings], usage);
}

/** The facts with the reviewer's words applied in order (accept, reject, edit). An edit names the new values. */
export function reviewedFacts(facts: readonly DeploymentFact[], reviews: readonly FactReview[]): DeploymentFact[] {
  const out = facts.map((f) => ({ ...f }));
  for (const r of reviews) {
    const f = out.find((x) => x.id === r.factId);
    if (!f) continue;
    if (r.action === 'edit') {
      Object.assign(f, { ...(r.kind ? { kind: r.kind } : {}), ...(r.appliesTo ? { appliesTo: r.appliesTo } : {}), ...(r.statement ? { statement: r.statement } : {}) });
      f.review = 'edited';
      f.basis = 'explicit';
    } else if (r.action === 'reject') f.review = 'rejected';
    else f.review = f.review === 'edited' ? 'edited' : 'accepted';
  }
  return out;
}

export interface BuiltDeployment {
  model: DeploymentModel;
  findings: Finding[];
  puml: string;
  /** Absent when nothing could be drawn or PlantUML failed (a blocking finding says why). */
  svg?: string;
}

export interface BuildOptions {
  title?: string;
  render?: RenderOptions;
  /** False skips PlantUML (tests); the model and the PlantUML text are still produced. */
  draw?: boolean;
}

/** Facts (reviewed) + placement edits → model, findings of the three tiers, PlantUML and the checked SVG. */
export async function buildDeployment(input: DeploymentInput, facts: readonly DeploymentFact[], edits: readonly PlacementEdit[], options: BuildOptions = {}): Promise<BuiltDeployment> {
  const { model, findings: editFindings } = derive(input, facts, edits);
  const findings = [...editFindings, ...checkModel(input, facts, model)];
  const smetana = options.draw !== false && !graphvizAvailable();
  const sourceWith = (tableWidth?: number) => generateDeployment(model, { ...(options.title ? { title: options.title } : {}), smetana, facts, input, tableWidth });
  const first = sourceWith();
  if (options.draw === false || model.nodes.length === 0) return { model, findings, puml: first };
  if (smetana) findings.push(finding(RULES.LAYOUT_FALLBACK, 'info', '/svg', 'Graphviz is not installed; the diagram is drawn with the smetana layout.'));
  let rendered = await runPlantUml(first, options.render);
  // Once the width of the drawing is known, its table can be as wide. Under a small drawing it stays as it is.
  const puml = rendered.svg === undefined ? first : sourceWith(drawingWidth(tidyLines(rendered.svg)));
  if (puml !== first) rendered = await runPlantUml(puml, options.render);
  if (rendered.svg === undefined) {
    findings.push(finding(RULES.RENDER_FAILED, 'blocking', '/svg', rendered.error ?? 'PlantUML failed.'));
    return { model, findings, puml };
  }
  const svg = tidyLines(rendered.svg);
  return { model, findings: [...findings, ...checkRendered(svg, model)], puml, svg };
}
