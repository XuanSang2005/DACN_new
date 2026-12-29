import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SystemInput } from '../src/contracts/input.js';
import { type LlmConfig, loadConfigFromProcess } from '../src/llm/config.js';
import { callStructured } from '../src/llm/structured.js';
import { clarify } from '../src/steps/1-clarify/step.js';
import { applySeed, type Asked, labelFile, type LabelFile, type LabelRun, labelsOf, scoreSeed, type SeedFile, toMarkdown, UNCHANGED } from './seeded-gap-score.js';

// Does step 1 ask about a rule that is missing? Each seed of cases/<case>/gold/seeded-gaps.json takes one stated fact out of a
// copy of the input; step 1 runs alone on the copy, and on the unchanged input as the control.
//
// pnpm eval:seeded-gap <case> [--samples 3] [--fresh]
//   (seeds + 1) × samples calls of step 1. Writes out/eval/seeded-gap/<case>/<time>/: calls/<arm>-<sample>/ (the artefacts of
//   each call), questions.json (what each call asked) and labels/<seed>.json, one label file per seed.
//   The answers are cached under their sample, so the same command after a failure goes on from there; --fresh asks again.
// Labelling, in between: one gap-labeler agent per label file (.claude/agents/gap-labeler.md) writes labels/<seed>.claude.run<n>.json;
//   a person writes true or false into the label file itself, which goes before the agents. Neither reads questions.json.
// pnpm eval:seeded-gap <case> --score [<time>]
//   Counts the recall from the labels, of the last time unless one is named: report.md and recall.json. No LLM call.

const ROOT = new URL('../', import.meta.url);
const USAGE = 'Usage: pnpm eval:seeded-gap <case> [--samples n] [--fresh] | <case> --score [<time>]';
const outOf = (caseName: string) => fileURLToPath(new URL(`out/eval/seeded-gap/${caseName}/`, ROOT));
const readJson = <T>(file: string | URL): T => JSON.parse(readFileSync(file, 'utf8')) as T;
const writeJson = (file: string, value: unknown) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

/** questions.json: the seeds as they were, and what every call asked. Says which question comes from where, so no labeller reads it. */
interface Stored { caseName: string; model: string; samples: number; draft: boolean; seeds: SeedFile['seeds']; runs: Asked[] }

export interface AskOptions { caseName: string; samples: number; useCache: boolean; /** Ends with '/'. */ dir: string }
/** Test seams. */
export interface AskDeps { clarify: typeof clarify; config: Pick<LlmConfig, 'model' | 'reasoningEffort'> }

/** Every call of step 1, then the questions and the label files. Throws at the first call that fails. */
export async function askForSeeds(input: SystemInput, file: SeedFile, { caseName, samples, useCache, dir }: AskOptions, deps: Partial<AskDeps> = {}): Promise<void> {
  const step1 = deps.clarify ?? clarify;
  const { model, reasoningEffort } = deps.config ?? loadConfigFromProcess();
  const arms = [{ arm: UNCHANGED, input }, ...file.seeds.map((seed) => ({ arm: seed.id, input: applySeed(input, seed) }))];
  const runs: Asked[] = [];
  for (const { arm, input: version } of arms) {
    for (let sample = 0; sample < samples; sample += 1) {
      // LLM_MAX_CALLS limits one run, and each of these is a run of its own, so each counts its own calls.
      const result = await step1(version, { artefactDir: `${dir}calls/${arm}-${sample}`, sample, useCache, reasoningEffort: reasoningEffort ?? 'low' }, { callStructured: (call) => callStructured(call, { budget: { used: 0 } }) });
      if (!result.ok) throw new Error(`Step 1 failed on ${arm}, sample ${sample}: ${result.findings.find((f) => f.severity === 'blocking')?.message} The answers before it are in the cache: the same command goes on from there.`);
      const questions = result.issues.flatMap((i) => (i.question === null ? [] : [{ question: i.question, options: i.options }]));
      runs.push({ arm, sample, questions });
      console.log(`${arm} ${sample + 1}/${samples}: ${questions.length} questions · ${result.usage.promptTokens} + ${result.usage.completionTokens} tokens${result.firstAttempt.cached ? ' (replayed)' : ''}`);
    }
  }
  mkdirSync(`${dir}labels/`, { recursive: true });
  const stored: Stored = { caseName, model, samples, draft: file.status === 'draft', seeds: file.seeds, runs };
  writeJson(`${dir}questions.json`, stored);
  for (const seed of file.seeds) writeJson(`${dir}labels/${seed.id}.json`, labelFile(seed, input, runs));
}

/** Counts the labels of a directory of askForSeeds, writes report.md and recall.json there and returns the report. */
export function scoreDirectory(dir: string): string {
  const { caseName, model, samples, draft, seeds, runs } = readJson<Stored>(`${dir}questions.json`);
  const files = readdirSync(`${dir}labels/`);
  const scores = seeds.map((seed) => {
    const file = readJson<LabelFile>(`${dir}labels/${seed.id}.json`);
    const labelled = files.filter((name) => name.startsWith(`${seed.id}.`) && name !== `${seed.id}.json` && name.endsWith('.json')).map((name) => readJson<LabelRun>(`${dir}labels/${name}`));
    return scoreSeed(seed, runs, labelsOf(file, labelled));
  });
  const md = toMarkdown(caseName, { samples, model, draft }, scores);
  writeFileSync(`${dir}report.md`, `${md}\n`);
  writeJson(`${dir}recall.json`, { caseName, model, samples, draft, scores });
  return md;
}

async function main(args: string[]): Promise<number> {
  const [caseName, ...rest] = args;
  const valueOf = (flag: string) => { const at = rest.indexOf(flag); return at === -1 || rest[at + 1]?.startsWith('--') ? undefined : rest[at + 1]; };
  const samples = Number(valueOf('--samples') ?? 3);
  if (!caseName || !/^[\w-]+$/.test(caseName) || !Number.isInteger(samples) || samples < 1) {
    console.error(USAGE);
    return 2;
  }
  process.chdir(fileURLToPath(ROOT));
  if (rest.includes('--score')) {
    const time = valueOf('--score') ?? (existsSync(outOf(caseName)) ? readdirSync(outOf(caseName)).sort().at(-1) : undefined);
    const dir = `${outOf(caseName)}${time}/`;
    if (time === undefined || !existsSync(`${dir}questions.json`)) {
      console.error(`No questions of "${caseName}"${time === undefined ? '' : ` in ${dir}`}: run \`pnpm eval:seeded-gap ${caseName}\` first.`);
      return 1;
    }
    console.log(`${scoreDirectory(dir)}\n\n${dir}report.md`);
    return 0;
  }
  const seeds = new URL(`cases/${caseName}/gold/seeded-gaps.json`, ROOT);
  if (!existsSync(seeds)) {
    console.error(`"${caseName}" has no seeds: ${fileURLToPath(seeds)} does not exist.`);
    return 1;
  }
  const input = SystemInput.parse(readJson(new URL(`cases/${caseName}/input.json`, ROOT)));
  const dir = `${outOf(caseName)}${new Date().toISOString().replace(/[:.]/g, '-')}/`;
  try {
    await askForSeeds(input, readJson<SeedFile>(seeds), { caseName, samples, useCache: !rest.includes('--fresh'), dir });
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }
  const labels = `${dir}labels/S1`;
  console.log(`\nLabel every file of ${dir}labels/: a person in the file itself, or one gap-labeler agent per file with a message such as\n\nLabel file: ${labels}.json\nRun number: 1\nFile to write: ${labels}.claude.run1.json\n\nThen: pnpm eval:seeded-gap ${caseName} --score`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main(process.argv.slice(2));
