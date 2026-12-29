import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type GraderFile, type JudgedRun, pageData, pickUnits, type Summary, summaryOf, toMarkdown } from './human-check-score.js';
import type { UnitResult } from './judge-score.js';
import type { Task } from './judge-units.js';

// Do people agree with the LLM judge? They grade units of judged runs (eval/judge.ts export and summary, out/eval/judge/) without
// seeing its verdicts, and the agreement is counted per criterion.
//
// pnpm eval:human-check export --graders <name>[,<name>…] [--per-criterion 5] [--seed <text>] [<case>/<run id> …]
//   One page per person, out/eval/human-check/<time>/<name>.html: every unit listed under "To review by hand", and per criterion
//   a random sample of the others, the same units for everyone. The runs: all that have a result.json, unless some are named.
//   A page (human-check.html with the units in it) opens with a double click and needs no network. It keeps the answers in the
//   browser it is opened in, and hands them out as human-check-<name>.json.
// pnpm eval:human-check summary <answers.json> [<answers.json> …]
//   Agreement and Cohen's kappa per criterion, between each person and the majority of the judge and between two people, and the
//   units on which they differ. Prints it and writes out/eval/human-check/<time>/{report.md,summary.json}. No LLM call in either.

const ROOT = new URL('../', import.meta.url);
const JUDGED = fileURLToPath(new URL('out/eval/judge/', ROOT));
const USAGE = 'Usage: pnpm eval:human-check export --graders <name>[,<name>…] [--per-criterion n] [--seed <text>] [<case>/<run id> …] | summary <answers.json> [<answers.json> …]';
const DATA = '{"replaced": "by eval/human-check.ts"}';
const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;
const outDir = () => {
  const dir = fileURLToPath(new URL(`out/eval/human-check/${new Date().toISOString().replace(/[:.]/g, '-')}/`, ROOT));
  mkdirSync(dir, { recursive: true });
  return dir;
};

export interface ExportArgs { graders: string[]; perCriterion: number; seed: string; runs: string[] }

/** Throws with the reason when the arguments do not make sense. */
export function parseArgs(argv: string[]): ExportArgs {
  const args: ExportArgs = { graders: [], perCriterion: 5, seed: '2026-12-29', runs: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--graders') args.graders = (argv[(i += 1)] ?? '').split(',').map((g) => g.trim());
    else if (argv[i] === '--per-criterion') args.perCriterion = Number(argv[(i += 1)]);
    else if (argv[i] === '--seed') args.seed = argv[(i += 1)] ?? '';
    else args.runs.push(argv[i]!);
  }
  if (args.graders.length === 0 || !args.graders.every((g) => /^[\p{L}\p{N}_-]+$/u.test(g))) throw new Error('--graders takes the names of the people, separated by commas and without spaces: each gets a page.');
  if (!Number.isInteger(args.perCriterion) || args.perCriterion < 0) throw new Error('--per-criterion takes a number of units, 0 or more.');
  if (!args.runs.every((r) => /^[\w.-]+\/[\w.-]+$/.test(r))) throw new Error('A run is named <case>/<run id>.');
  return args;
}

/** The judged runs under `root` (ends with '/'), or the ones named. */
export function judgedRuns(root: string, names: readonly string[]): JudgedRun[] {
  const folders = (dir: string) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : []);
  const keys = names.length > 0 ? names : folders(root).flatMap((c) => folders(`${root}${c}`).map((r) => `${c}/${r}`)).filter((key) => existsSync(`${root}${key}/result.json`));
  return keys.map((key) => {
    if (!existsSync(`${root}${key}/result.json`)) throw new Error(`${key} has not been judged: ${root}${key}/result.json does not exist.`);
    const dir = `${root}${key}/tasks/`;
    return { key, tasks: readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => readJson<Task>(`${dir}${f}`)), results: readJson<{ results: UnitResult[] }>(`${root}${key}/result.json`).results };
  });
}

/** One self-contained page per grader; returns their paths. `<` is escaped in the data, so that no text of a source ends the script it stands in. */
export function exportPages(runs: readonly JudgedRun[], { graders, perCriterion, seed, id, out }: Omit<ExportArgs, 'runs'> & { id: string; out: string }): string[] {
  const template = readFileSync(new URL('human-check.html', import.meta.url), 'utf8');
  const picks = pickUnits(runs, perCriterion, seed);
  return graders.map((grader) => {
    const file = `${out}${grader}.html`;
    writeFileSync(file, template.replace(DATA, () => JSON.stringify(pageData(runs, picks, grader, id)).replaceAll('<', '\\u003c')));
    return file;
  });
}

export function summarize(root: string, files: readonly string[]): Summary {
  const graders = files.map((file) => {
    const read = readJson<GraderFile>(file);
    if (typeof read.grader !== 'string' || !Array.isArray(read.answers)) throw new Error(`${basename(file)} is no file of answers from a page of \`export\`.`);
    return read;
  });
  return summaryOf(judgedRuns(root, [...new Set(graders.flatMap((g) => g.answers.map((a) => a.run)))]), graders);
}

function main([command, ...rest]: string[]): number {
  if (command !== 'export' && command !== 'summary') {
    console.error(USAGE);
    return 2;
  }
  try {
    if (command === 'export') {
      const args = parseArgs(rest);
      const runs = judgedRuns(JUDGED, args.runs);
      if (runs.length === 0) throw new Error(`No judged run in ${JUDGED}: judge one first (the judge-diagrams skill).`);
      const picks = pickUnits(runs, args.perCriterion, args.seed);
      const out = outDir();
      const files = exportPages(runs, { ...args, id: basename(out), out });
      console.log(`${picks.length} units of ${runs.map((r) => r.key).join(', ')}: ${picks.filter((p) => p.listed).length} listed for review by hand, ${picks.filter((p) => !p.listed).length} at random from the others (seed ${args.seed}).\n${files.join('\n')}`);
      return 0;
    }
    if (rest.length === 0) throw new Error(USAGE);
    const summary = summarize(JUDGED, rest);
    const md = toMarkdown(summary);
    const out = outDir();
    writeFileSync(`${out}report.md`, `${md}\n`);
    writeFileSync(`${out}summary.json`, `${JSON.stringify(summary, null, 2)}\n`);
    console.log(`${md}\n\n${out}report.md`);
    return 0;
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
