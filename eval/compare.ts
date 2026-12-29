import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openRunStore } from '../src/store/pg-run-store.js';
import { runOf } from '../src/store/run-store.js';
import { type ClarifyGold, type PipelineArtefacts, type PipelineMetrics, pipelineMetrics } from './pipeline-metrics.js';
import { cycleSizes, draftMark, goldOf, issuesPerPass, load, num, oneLabelDecides, topStyle } from './pipeline-report.js';
import { compareGroupings, groupingFromModel, offDiagonal, stat } from './stability-metrics.js';

// pnpm tsx eval/compare.ts <case> "<label>=<run id>,<run id>,…" ["<label>=…" …] [--price "<label>=<in>/<out>" …]
// Compares repeated runs of one case that went through stages 4.2–4.8 (pnpm run-case, then eval/pipeline-carry.ts): one
// column per label (a model, a version of the code), one row per measure, the values of the runs in the order given.
// --price: USD per million input / output tokens at list price, for the cost of a label's runs.
// Prints Markdown and writes it with the numbers as JSON to out/eval/compare/<timestamp>-<case>/{report.md,metrics.json}.
// No LLM call.

const ROOT = new URL('../', import.meta.url);
const USAGE = 'Usage: pnpm tsx eval/compare.ts <case> "<label>=<run id>,<run id>,…" ["<label>=…" …] [--price "<label>=<USD per M input>/<USD per M output>" …]';

/** USD per million tokens. */
export interface Price { input: number; output: number }
export interface Group { label: string; runIds: string[]; price: Price | null }

/** Throws with the reason when the arguments do not make sense. */
export function parseArgs(argv: string[]): { caseName: string; groups: Group[] } {
  const [caseName, ...rest] = argv;
  if (!caseName || !/^[\w.-]+$/.test(caseName)) throw new Error('The first argument is the name of a case.');
  const groups: Group[] = [];
  const prices = new Map<string, Price>();
  const split = (arg: string | undefined, form: string): [string, string] => {
    const at = arg?.indexOf('=') ?? -1;
    if (at < 1) throw new Error(`Expected ${form}, got "${arg ?? ''}".`);
    return [arg!.slice(0, at).trim(), arg!.slice(at + 1)];
  };
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--price') {
      const [label, value] = split(rest[(i += 1)], '"<label>=<in>/<out>" after --price');
      const usd = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/.exec(value.replaceAll(' ', ''));
      if (!usd) throw new Error(`The price of "${label}" is <USD per M input>/<USD per M output>, got "${value}".`);
      prices.set(label, { input: Number(usd[1]), output: Number(usd[2]) });
      continue;
    }
    const [label, value] = split(rest[i], '"<label>=<run id>,<run id>,…"');
    const runIds = value.split(',').map((id) => id.trim());
    if (!runIds.every((id) => /^[\w.-]+$/.test(id))) throw new Error(`Expected run ids separated by commas for "${label}", got "${value}".`);
    const repeated = runIds.find((id, at) => runIds.indexOf(id) !== at);
    if (repeated) throw new Error(`Run "${repeated}" is given twice for "${label}".`);
    if (groups.some((g) => g.label === label)) throw new Error(`Label "${label}" is given twice.`);
    groups.push({ label, runIds, price: null });
  }
  if (groups.length === 0) throw new Error('Give at least one label with its runs.');
  for (const [label, price] of prices) {
    const group = groups.find((g) => g.label === label);
    if (!group) throw new Error(`--price names "${label}", which is not one of the labels.`);
    group.price = price;
  }
  return { caseName, groups };
}

// ------------------------------------------------------------------ one column

export interface Column {
  label: string;
  price: Price | null;
  runs: PipelineMetrics[];
  /** Mean Rand index over every two runs: how alike their final models group the functional requirements. */
  rand: number | null;
  /** Per run. Tokens and seconds of every HTTP call; `usd` null without a price. */
  mean: { tokens: number; seconds: number; usd: number | null };
}

export function column({ label, price }: Group, artefacts: PipelineArtefacts[], gold: ClarifyGold | null): Column {
  const runs = artefacts.map((a) => pipelineMetrics(a, gold));
  const groupings = artefacts.flatMap((a) => {
    const frIds = new Set<string>((a.input?.functional_requirements ?? []).map((r: { id: string }) => r.id));
    const grouping = groupingFromModel(a.model, frIds);
    return grouping ? [{ runId: a.runId, grouping, frIds }] : [];
  });
  const mean = (of: (calls: PipelineMetrics['calls']) => number) => stat(runs.map((m) => of(m.calls)))?.mean ?? 0;
  return {
    label, price, runs,
    rand: stat(offDiagonal(compareGroupings('model.json', groupings).rand))?.mean ?? null,
    mean: {
      tokens: mean((c) => c.promptTokens + c.completionTokens),
      seconds: mean((c) => c.seconds),
      usd: price && mean((c) => (c.promptTokens * price.input + c.completionTokens * price.output) / 1e6),
    },
  };
}

// ------------------------------------------------------------------ the table

const each = (cell: (m: PipelineMetrics) => string) => (c: Column) => c.runs.map(cell).join(' · ');
const percent = (share: number | null | undefined) => num(share === null || share === undefined ? null : Math.round(share * 100));
type GoldResult = NonNullable<NonNullable<PipelineMetrics['questions']>['gold']>;
const fromGold = (cell: (g: GoldResult) => string) => (c: Column) => {
  const gold = c.runs.map((m) => m.questions?.gold);
  const some = gold.find((g) => g);
  if (!some) return c.runs.every((m) => m.questions === null) ? '–' : 'no gold';
  return `${gold.map((g) => (g ? cell(g) : '–')).join(' · ')}${draftMark(some)}`;
};

const ROWS: [string, (c: Column) => string][] = [
  ['4.2 questions to the Solution Architect', each((m) => num(m.questions?.questions))],
  ['4.2 gold: must-raise gaps asked', fromGold((g) => `${g.mustRaiseHit}/${g.mustRaise}`)],
  ['4.2 gold: questions on what the input already says', fromGold((g) => num(g.alreadyInInputAsked))],
  ['Components, without external systems', each((m) => num(m.model?.components))],
  ['Largest component, responsibilities', each((m) => num(m.model?.largestComponent?.responsibilities))],
  ['Relationships', each((m) => num(m.model?.relationships))],
  ['Relationships without a source requirement', each((m) => num(m.model?.unsupportedRelationships))],
  ['Dependency cycles, components in each', each(cycleSizes)],
  ['Requirements mapped to a component, %', each((m) => percent(m.coverageFinal?.requirements.mappedShare))],
  ['Issues given to step 7 in each pass → left open, cycles apart', each(issuesPerPass)],
  ['Issues open when the loop stopped, cycles apart', each((m) => num(m.loop?.open))],
  ['Loop stopped by the pass limit, runs', (c) => (c.runs.some((m) => m.model?.stopped) ? `${c.runs.filter((m) => m.model?.stopped === 'limit').length}/${c.runs.length}` : '–')],
  ['Grouping of functional requirements, mean Rand index', (c) => c.rand?.toFixed(2) ?? '–'],
  ['4.5 confirmed quanta', each((m) => num(m.quantum?.confirmed?.k))],
  ['4.5 one label decides the number of quanta', each(oneLabelDecides)],
  ['4.6 top L1 style (Δ of B to the second)', each(topStyle)],
  ['4.8 nodes', each((m) => num(m.deployment?.nodes))],
  ['Tokens per run, mean', (c) => `${Math.round(c.mean.tokens / 1000)}k`],
  ['LLM seconds per run, mean', (c) => num(Math.round(c.mean.seconds))],
];
const COST: (typeof ROWS)[number] = ['Cost per run at list price, mean', (c) => (c.mean.usd === null ? '–' : `$${c.mean.usd.toFixed(2)}`)];

export function toMarkdown(caseName: string, columns: Column[]): string {
  const cell = (s: string) => s.replaceAll('|', '\\|');
  const row = (cells: string[]) => `| ${cells.join(' | ')} |`;
  const code = (s: string) => `\`${s}\``;
  const rows = columns.some((c) => c.price) ? [...ROWS, COST] : ROWS;
  const replayed = columns.flatMap((c) => c.runs).filter((m) => m.cost.total!.cached > 0);
  const notes = [
    'A cell gives its runs in the order below; a row that says mean or runs gives one value per label. Tokens, seconds and cost cover every HTTP call of a run.', '',
    ...columns.map((c) => `- ${c.label}: ${c.runs.map((m) => code(m.runId)).join(', ')}${c.price ? `; USD ${c.price.input} / ${c.price.output} per million input / output tokens` : ''}`),
    ...(replayed.length ? ['', `Calls replayed from the cache, so these runs are not independent and their tokens, seconds and cost are too low: ${replayed.map((m) => `${code(m.runId)} ${m.cost.total!.cached}`).join(', ')}.`] : []),
    ...(columns.some((c) => c.runs.some((m) => m.questions?.gold?.draft)) ? ['', `(draft gold): the expectations in cases/${caseName}/gold/1-clarify.json are a draft, not confirmed yet.`] : []),
  ];
  return [
    row([code(caseName), ...columns.map((c) => cell(c.label))]),
    `|---|${columns.map(() => ':---:').join('|')}|`,
    ...rows.map(([name, f]) => row([name, ...columns.map((c) => cell(f(c)))])),
    '', ...notes,
  ].join('\n');
}

async function main(): Promise<number> {
  let args: ReturnType<typeof parseArgs>;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  const { caseName, groups } = args;
  process.chdir(fileURLToPath(ROOT));
  const gold = goldOf(caseName);
  const columns: Column[] = [];
  const store = await openRunStore();
  try {
    const missing: string[] = [];
    for (const id of new Set(groups.flatMap((g) => g.runIds))) if (!(await store.hasRun(caseName, id))) missing.push(id);
    if (missing.length > 0) {
      console.error(`No run of "${caseName}": ${missing.join(', ')}.`);
      return 1;
    }
    for (const group of groups) {
      const artefacts: PipelineArtefacts[] = [];
      for (const id of group.runIds) artefacts.push(await load(runOf(store, caseName, id)));
      columns.push(column(group, artefacts, gold));
    }
  } finally {
    await store.close();
  }
  const now = new Date().toISOString();
  const md = toMarkdown(caseName, columns);
  console.log(md);
  const dir = fileURLToPath(new URL(`out/eval/compare/${now.replace(/[:.]/g, '-')}-${caseName}/`, ROOT));
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}report.md`, md + '\n');
  writeFileSync(`${dir}metrics.json`, JSON.stringify({ case: caseName, generatedAt: now, gold, columns }, null, 2) + '\n');
  console.log(`\n${dir}report.md`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main();
