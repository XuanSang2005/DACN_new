import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveAnswers } from '../src/pipeline/answers.js';
import { currentRevision } from '../src/pipeline/revision-artefacts.js';
import { openRunStore } from '../src/store/pg-run-store.js';
import { runOf, type RunHandle } from '../src/store/run-store.js';
import { RUBRIC, SCORING } from './judge-rubric.js';
import { combine, fileProblems, type RunFile, score, section, withSection } from './judge-score.js';
import { buildTasks, type JudgeAnswer, type JudgeMaterial, type Task } from './judge-units.js';

// The two code ends of the LLM judge; the judging in between is done by judge agents of a Claude Code session
// (.claude/skills/judge-diagrams). Used for the report's evaluation only; nothing in src/ depends on it.
//
// pnpm tsx eval/judge.ts export  <case>/<run id> [--only C1,D2]
//   Reads the run from the run store and writes one task file per criterion to
//   out/eval/judge/<case>/<run id>/tasks/<task>.json. No LLM call.
// pnpm tsx eval/judge.ts summary <case>/<run id> [--runs 3] [--judge "<model>"] [--out <file>]
//   Reads verdicts/<task>.run<n>.json beside the tasks, writes result.json there and the run's section in
//   eval/judge-results.md (or --out). No LLM call.

const ROOT = new URL('../', import.meta.url);
const USAGE = 'Usage: pnpm tsx eval/judge.ts export <case>/<run id> [--only C1,D2] | summary <case>/<run id> [--runs n] [--judge "<model>"] [--out <file>]';
const RESULTS = fileURLToPath(new URL('eval/judge-results.md', ROOT));

const dirOf = (caseName: string, runId: string) => fileURLToPath(new URL(`out/eval/judge/${caseName}/${runId}/`, ROOT));
const readJson = <T>(file: string): T | null => { try { return JSON.parse(readFileSync(file, 'utf8')) as T; } catch { return null; } };
const option = (args: string[], name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

/** What a stored run gives the judge to read; null when it has no input. */
export async function material(run: RunHandle): Promise<JudgeMaterial | null> {
  const input = await run.json('0-input/output.json');
  if (!input) return null;
  const issues = (await run.json('1-clarify/output.json'))?.issues ?? [];
  const caseAnswers = fileURLToPath(new URL(`cases/${run.caseName}/answers.json`, ROOT));
  const given = (await run.json('answers.json'))?.answers ?? readJson<{ answers?: unknown[] }>(caseAnswers)?.answers ?? [];
  const resolved = resolveAnswers(issues, given);
  const answers: JudgeAnswer[] = [
    ...resolved.answered.map((a) => ({ ...a, assumed: false })),
    ...issues.filter((i: { id: string }) => resolved.assumed.has(i.id)).map((i: { id: string; question: string; requirementIds: string[] }) =>
      ({ requirementIds: i.requirementIds, question: i.question, answer: resolved.assumed.get(i.id)!, assumed: true })),
  ];
  const rev = (await currentRevision(run)) ?? 0;
  const d = `14-deployment/rev-${rev}`;
  const [state, model, findings, stageInput] = await Promise.all([run.json(`${d}/state.json`), run.json(`${d}/model.json`), run.json(`${d}/findings.json`), run.json(`${d}/input.json`)]);
  return {
    input,
    answers,
    model: await run.json('model.json'),
    deployment: state && model ? { facts: state.facts ?? [], model, findings: findings ?? [], quanta: stageInput?.quanta ?? [], stores: stageInput?.stores ?? [] } : null,
  };
}

async function exportTasks(caseName: string, runId: string, only: string[]): Promise<number> {
  const store = await openRunStore();
  let m: JudgeMaterial | null;
  try {
    const run = runOf(store, caseName, runId);
    m = (await run.exists()) ? await material(run) : null;
  } finally {
    await store.close();
  }
  if (!m) { console.error(`Run ${caseName}/${runId} not found, or it has no 0-input/output.json.`); return 1; }
  const tasks = buildTasks(m, only);
  const dir = `${dirOf(caseName, runId)}tasks/`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  mkdirSync(`${dirOf(caseName, runId)}verdicts/`, { recursive: true });
  for (const t of tasks) writeFileSync(`${dir}${t.task}.json`, JSON.stringify(t, null, 1) + '\n');
  if (!m.model) console.log('No model.json in the run: no component tasks.');
  if (!m.deployment) console.log('No stage 4.8 model in the run: no deployment tasks.');
  console.log(`${tasks.length} tasks, ${tasks.reduce((n, t) => n + t.units.length, 0)} units. Verdicts go to ${dirOf(caseName, runId)}verdicts/<task>.run<n>.json\n`);
  for (const t of tasks) console.log(`${t.task}\t${t.units.length} units\t${dir}${t.task}.json`);
  return 0;
}

function summary(caseName: string, runId: string, runs: number, judge: string, out: string): number {
  const dir = dirOf(caseName, runId);
  if (!existsSync(`${dir}tasks/`)) { console.error(`No tasks in ${dir}: run \`export\` first.`); return 1; }
  const tasks = readdirSync(`${dir}tasks/`).filter((f) => f.endsWith('.json')).map((f) => readJson<Task>(`${dir}tasks/${f}`)).filter((t): t is Task => t !== null);
  const problems: string[] = [];
  const results = tasks.flatMap((task) => {
    const files = Array.from({ length: runs }, (_, i) => {
      const name = `${task.task}.run${i + 1}.json`;
      const file = readJson<RunFile>(`${dir}verdicts/${name}`);
      problems.push(...(file ? fileProblems(task, file).map((p) => `${name}: ${p}`) : [`${name}: missing or not JSON`]));
      return file;
    });
    return combine(task, files);
  });
  const scores = RUBRIC.map((c) => ({ c, own: results.filter((r) => r.criterion === c.id) })).filter(({ own }) => own.length > 0).map(({ c, own }) => score(c.id, c.name, own));
  const key = `${caseName}/${runId}`;
  const body = section({ key, judgedOn: new Date().toLocaleDateString('sv-SE'), judge, runs, problems }, scores, results);
  writeFileSync(`${dir}result.json`, JSON.stringify({ key, judge, runs, scores, results, problems }, null, 1) + '\n');
  writeFileSync(out, withSection(existsSync(out) ? readFileSync(out, 'utf8') : null, key, body));
  console.log(body);
  console.log(`${out}\n${dir}result.json`);
  return problems.length > 0 ? 2 : 0;
}

async function main(args: string[]): Promise<number> {
  const [command, target] = args;
  const [caseName, runId] = (target ?? '').split('/');
  if (!caseName || !runId || (command !== 'export' && command !== 'summary')) { console.error(USAGE); return 1; }
  if (command === 'export') return exportTasks(caseName, runId, (option(args, '--only') ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  const runs = Number(option(args, '--runs') ?? SCORING.runs);
  if (!Number.isInteger(runs) || runs < 1) { console.error(USAGE); return 1; }
  return summary(caseName, runId, runs, option(args, '--judge') ?? 'a Claude Code session (model not recorded)', option(args, '--out') ?? RESULTS);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main(process.argv.slice(2));
