import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AnsweredClarification } from '../src/contracts/clarification.js';
import type { Finding } from '../src/contracts/finding.js';
import { writeArtefact } from '../src/core/artefacts.js';
import { graphvizAvailable, runPlantUml } from '../src/core/plantuml.js';
import { drawingWidth, tidyLines } from '../src/core/tidy-lines.js';
import { type LlmConfig, loadConfigFromProcess } from '../src/llm/config.js';
import { callStructured } from '../src/llm/structured.js';
import { validateInput } from '../src/steps/0-input/step.js';
import { renderModel } from '../src/steps/8-render/step.js';
import { checkModel } from '../src/steps/14-deployment/check.js';
import { checkRendered, generateDeployment } from '../src/steps/14-deployment/generate.js';
import { finding, RULES as STEP14 } from '../src/steps/14-deployment/rules.js';
import { openRunStore } from '../src/store/pg-run-store.js';
import { runOf, type RunHandle } from '../src/store/run-store.js';
import { Scratch } from '../src/store/scratch.js';
import { type BaselineRecords, readAnswer } from './baseline-model.js';
import { buildBaselineMessages, buildBaselineSchema } from './baseline-prompt.js';
import { BASELINE } from './stability-report.js';

// pnpm eval:baseline <case> [--samples n] [--run <id>] [--fresh]
// Is the pipeline better than one prompt? One structured call gets the input of the case, with the Solution Architect's
// answers of cases/<case>/answers.json, and gives both views at once (baseline-prompt.ts). The answer is checked record by
// record (baseline-model.ts), the deployment by the checks of stage 4.8, and both are drawn by the renderers of the
// pipeline. Each sample is a run of its own in the run store, under the paths of a pipeline run, so the judge
// (eval/judge.ts export) and the comparison (eval/compare.ts) read it as it is.
//
// --samples: independent calls, stored as <id>-r1, <id>-r2, ... Default 1, stored as <id>. --run: the id, else the time.
// --fresh: call the LLM although the cache has the answer of this sample.
// The summary of a run says that it is a baseline; its id must not, because a judge agent reads the id in the path of its task.

const ROOT = new URL('../', import.meta.url);
const USAGE = 'Usage: pnpm eval:baseline <case> [--samples n] [--run <id>] [--fresh]';
const TELLING = /base[-_]?line|prompt|single|one[-_]?(?:call|shot)/i;
/**
 * One call writes what the pipeline writes in fifteen. A stored mama-crm model in this form is about 45k characters, 25k to 31k
 * tokens at the rates of the runs of 2026-12-27, and Claude's docs ask for room for twice the answer.
 */
const MAX_OUTPUT_TOKENS = 64_000;
/** At the 120 to 165 tokens a second of those runs that takes over three minutes; Node's fetch gives up after these five. */
const TIMEOUT_MS = 300_000;

export interface BaselineArgs { caseName: string; runIds: string[]; useCache: boolean }

/** Throws with the reason when the arguments do not make sense. */
export function parseArgs(argv: string[], now = new Date()): BaselineArgs {
  const [caseName, ...rest] = argv;
  if (!caseName || !/^[\w-]+$/.test(caseName)) throw new Error('The first argument is the name of a case.');
  let samples = 1;
  let id = now.toISOString().replace(/[:.]/g, '-');
  let useCache = true;
  for (let i = 0; i < rest.length; i += 1) {
    const flag = rest[i]!;
    if (flag === '--fresh') useCache = false;
    else if (flag === '--samples') {
      samples = Number(rest[(i += 1)]);
      if (!Number.isInteger(samples) || samples < 1) throw new Error('--samples takes a number of calls, 1 or more.');
    } else if (flag === '--run') {
      id = rest[(i += 1)] ?? '';
      if (!/^[\w-]+$/.test(id)) throw new Error('--run takes a run id of letters, digits, "-" and "_".');
      if (TELLING.test(id)) throw new Error(`"${id}" says what the run is, and a judge agent reads the id in the path of its task: take a neutral one, such as cmp-a-${caseName}.`);
    } else throw new Error(`Unknown argument ${flag}.`);
  }
  return { caseName, runIds: samples === 1 ? [id] : Array.from({ length: samples }, (_, i) => `${id}-r${i + 1}`), useCache };
}

export interface BaselineOptions {
  answers: readonly AnsweredClarification[];
  /** Tells the independent calls apart in the cache. */
  sample: number;
  useCache: boolean;
}
/** Test seams. */
export interface BaselineDeps { callStructured: typeof callStructured; config: LlmConfig; draw: boolean }

/** One baseline as a run of the store. False when the call failed or its answer holds no component: the run then has no model. */
export async function runBaseline(run: RunHandle, raw: unknown, { answers, sample, useCache }: BaselineOptions, deps: Partial<BaselineDeps> = {}): Promise<boolean> {
  const step0 = validateInput(raw);
  if (!step0.input) throw new Error(`The input of ${run.caseName} is not valid: ${step0.findings.map((f) => f.message).join(' ')}`);
  const input = step0.input;
  const config = deps.config ?? loadConfigFromProcess();
  const reasoningEffort = config.reasoningEffort ?? 'low';
  const startedAt = new Date().toISOString();
  const scratch = new Scratch(run);
  try {
    writeArtefact(scratch.dir('0-input'), 'input.json', raw);
    writeArtefact(scratch.dir('0-input'), 'output.json', input);
    writeArtefact(scratch.dir('0-input'), 'findings.json', step0.findings);
    writeArtefact(scratch.root, 'answers.json', { answers });
    const dir = scratch.dir(BASELINE);
    writeArtefact(dir, 'input.json', { input, answered: answers });
    const requirementIds = [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints].map((r) => r.id);
    const response = await (deps.callStructured ?? callStructured)({
      step: BASELINE, name: 'both-views', schema: buildBaselineSchema(requirementIds), messages: buildBaselineMessages(input, answers), artefactDir: dir,
      sample, useCache, reasoningEffort, maxOutputTokens: Math.max(config.maxOutputTokens, MAX_OUTPUT_TOKENS),
    }, { config: { ...config, timeoutMs: Math.max(config.timeoutMs, TIMEOUT_MS) }, budget: { used: 0 } });

    const records = response.ok ? readAnswer(response.data, input) : null;
    const findings = [...response.findings, ...(records?.findings ?? [])];
    const ok = records !== null && records.model.components.length > 0;
    writeArtefact(dir, 'output.json', records && { ...records.model, facts: records.deployment.facts, deployment: records.deployment.model });
    writeArtefact(dir, 'findings.json', findings);
    if (ok) {
      const usage = { name: 'both-views', ok: true, usage: response.usage, latencyMs: response.latencyMs, attempts: response.attempts, cached: response.cached };
      await writeViews(scratch, records, usage, deps.draw ?? true);
    }
    await scratch.flush();

    const { model, deployment } = records ?? {};
    await run.writeSummary({
      case: run.caseName, phase: BASELINE, status: ok ? 'done' : 'failed', pid: process.pid, startedAt, finishedAt: new Date().toISOString(),
      useCache: response.cached, reasoningEffort, loop: null,
      ...(ok ? {} : { error: response.findings.find((f) => f.severity === 'blocking')?.message ?? 'The answer holds no component.' }),
      rows: [{
        step: BASELINE, ok, summary: model ? `${model.components.length} comps, ${model.relationships.length} rel, ${deployment!.facts.length} facts, ${deployment!.model.nodes.length} nodes` : '-',
        calls: response.attempts, findings: findings.map((f) => `${f.severity}:${f.ruleId}`).join(' ') || '-',
        prompt: response.usage.promptTokens, completion: response.usage.completionTokens, reasoning: response.usage.reasoningTokens, ms: response.latencyMs,
      }],
    });
    return ok;
  } finally {
    // Also after a crash: the raw answer is what the call was paid for.
    await scratch.flush().catch((error: Error) => console.error(`could not store the last artefacts: ${error.message}`));
    scratch.dispose();
  }
}

/** Both views under the paths of a pipeline run at revision 0. The call's usage goes with the facts, where the cost of 4.8 is read. */
async function writeViews(scratch: Scratch, { model, deployment }: BaselineRecords, usage: object, draw: boolean): Promise<void> {
  writeArtefact(scratch.root, 'model.json', { revision: 0, ...model });
  const { title } = deployment.input.input;
  if (draw) {
    const drawn = await renderModel(model, { title, revision: 0 });
    writeArtefact(scratch.dir('8-render'), 'findings.json', drawn.findings);
    writeText(scratch.root, 'diagram.puml', drawn.puml);
    writeText(scratch.root, 'diagram.svg', drawn.svg);
  }
  const dir = scratch.dir('14-deployment/rev-0');
  // There is no stage 4.7 here whose connectors a path could lack.
  const checked = checkModel(deployment.input, deployment.facts, deployment.model).filter((f) => f.ruleId !== STEP14.PATH_WITHOUT_CONNECTOR);
  const drawn = draw && deployment.model.nodes.length > 0 ? await drawDeployment(deployment, `${title} — deployment diagram (rev 0)`) : { findings: [] };
  writeArtefact(dir, 'input.json', deployment.input);
  writeArtefact(dir, 'state.json', { usage, callFindings: [], facts: deployment.facts });
  writeArtefact(dir, 'model.json', deployment.model);
  writeArtefact(dir, 'findings.json', [...checked, ...drawn.findings]);
  writeText(dir, 'deployment.puml', drawn.puml);
  writeText(dir, 'deployment.svg', drawn.svg);
}

const writeText = (dir: string, name: string, body: string | undefined) => { if (body !== undefined) writeFileSync(join(dir, name), body); };

/** As buildDeployment of stage 4.8 draws its model: once to know the width of the drawing, then with a table as wide. */
async function drawDeployment({ input, facts, model }: BaselineRecords['deployment'], title: string): Promise<{ puml?: string; svg?: string; findings: Finding[] }> {
  // The box of a deployable unit has a line for each part of its name, which for a quantum are its components: here its own name, then they.
  const parts = (name: string, components: readonly string[]) => [...new Set([...name.split(' + '), ...input.components.filter((c) => components.includes(c.id)).map((c) => c.name)])];
  const shown = { ...model, artifacts: model.artifacts.map((a) => (a.kind === 'deployable_unit' ? { ...a, name: parts(a.name, a.manifests).join(' + ') } : a)) };
  const source = (tableWidth?: number) => generateDeployment(shown, { title, smetana: !graphvizAvailable(), facts, input, tableWidth });
  const first = await runPlantUml(source());
  const puml = first.svg === undefined ? source() : source(drawingWidth(tidyLines(first.svg)));
  const { svg, error } = first.svg === undefined ? first : await runPlantUml(puml);
  if (svg === undefined) return { puml, findings: [finding(STEP14.RENDER_FAILED, 'blocking', '/svg', error ?? 'PlantUML failed.')] };
  const tidy = tidyLines(svg);
  return { puml, svg: tidy, findings: checkRendered(tidy, model) };
}

async function main(argv: string[]): Promise<number> {
  let args: BaselineArgs;
  let config: LlmConfig;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  process.chdir(fileURLToPath(ROOT));
  try {
    config = loadConfigFromProcess();
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }
  const { caseName, runIds, useCache } = args;
  const file = (name: string) => new URL(`cases/${caseName}/${name}`, ROOT);
  if (!existsSync(file('input.json'))) {
    console.error(`There is no case "${caseName}".`);
    return 1;
  }
  const raw: unknown = JSON.parse(readFileSync(file('input.json'), 'utf8'));
  const answers: AnsweredClarification[] = existsSync(file('answers.json')) ? JSON.parse(readFileSync(file('answers.json'), 'utf8')).answers : [];
  const store = await openRunStore();
  let failed = 0;
  try {
    const taken = [];
    for (const runId of runIds) if (await store.has(caseName, runId, 'model.json')) taken.push(runId);
    if (taken.length > 0) {
      console.error(`${taken.join(', ')} of ${caseName} already has a model, and it stays as it is: take another --run.`);
      return 1;
    }
    for (const [sample, runId] of runIds.entries()) {
      const run = runOf(store, caseName, runId);
      const ok = await runBaseline(run, raw, { answers, sample, useCache }, { config });
      const summary = await run.summary();
      const [row] = summary!.rows as { summary: string; findings: string; prompt: number; completion: number; ms: number }[];
      console.log(`${caseName}/${runId}: ${ok ? row!.summary : `FAILED — ${summary!.error}`} · ${row!.prompt} + ${row!.completion} tokens, ${Math.round(row!.ms / 1000)} s · findings ${row!.findings}`);
      if (!ok) failed += 1;
    }
  } finally {
    await store.close();
  }
  return failed === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main(process.argv.slice(2));
