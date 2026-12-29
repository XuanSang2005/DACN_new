import {
  aggregate,
  cachedSteps,
  compareGroupings,
  findingCounts,
  groupingFromModel,
  groupingFromOperations,
  offDiagonal,
  replayReason,
  runMetrics,
  stat,
  type GroupingReport,
  type RunArtefacts,
  type RunMetrics,
  type Stat,
} from './stability-metrics.js';

// Which stored runs a report covers, and the report itself (summary.json value and Markdown).
// Pure: eval/stability.ts does the database and the files.

export interface Options {
  caseName: string;
  runs: string[] | null;
  last: number | null;
  since: string | null;
  model: string | null;
  /** Count replayed runs in the across-run metrics too (by default they are only listed). */
  includeReplays: boolean;
  label: string | null;
}

export const USAGE = 'Usage: pnpm eval:stability <case> [--runs id1,id2,...] [--last N] [--since ISO] [--model name] [--include-replays] [--label name]';

/** null when the arguments do not make sense. */
export function parseArgs(argv: string[]): Options | null {
  const [caseName, ...rest] = argv;
  if (!caseName || !/^[\w.-]+$/.test(caseName)) return null;
  const o: Options = { caseName, runs: null, last: null, since: null, model: null, includeReplays: false, label: null };
  for (let i = 0; i < rest.length; i += 1) {
    const flag = rest[i]!;
    if (flag === '--include-replays') {
      o.includeReplays = true;
      continue;
    }
    const value = rest[i + 1];
    if (value === undefined || value.startsWith('--')) return null;
    i += 1;
    if (flag === '--runs') o.runs = value.split(',').map((s) => s.trim()).filter(Boolean);
    else if (flag === '--last') {
      o.last = Number(value);
      if (!Number.isInteger(o.last) || o.last < 1) return null;
    } else if (flag === '--since') {
      if (Number.isNaN(Date.parse(value))) return null;
      o.since = new Date(value).toISOString();
    } else if (flag === '--model') o.model = value;
    else if (flag === '--label') {
      if (!/^[\w.-]+$/.test(value)) return null;
      o.label = value;
    } else return null;
  }
  return o;
}

export type RunMeta = Pick<RunArtefacts, 'runId' | 'time' | 'models' | 'useCache' | 'cachedRaw'>;

/** `phase` in the summary of a run of eval/baseline.ts: one prompt, not a run of the pipeline. */
export const BASELINE = 'baseline';

/** The runs the options pick, oldest first. `--last` applies after the other filters. A baseline is taken only when `--runs` names it. */
export function selectRuns<T extends RunMeta & { phase?: string | null }>(runs: T[], o: Options): T[] {
  let out = [...runs].sort((a, b) => (a.time ?? a.runId).localeCompare(b.time ?? b.runId));
  out = out.filter((r) => (o.runs ? o.runs.includes(r.runId) : r.phase !== BASELINE));
  if (o.since) out = out.filter((r) => r.time !== null && r.time >= o.since!);
  if (o.model) out = out.filter((r) => r.models.some((m) => m.includes(o.model!)));
  if (o.last) out = out.slice(-o.last);
  return out;
}

export interface Report {
  case: string;
  options: Options;
  generatedAt: string;
  runs: (Omit<RunMeta, 'cachedRaw'> & { status: string | null; phase: string | null; cachedSteps: string[]; replay: string | null; counted: boolean; metrics: RunMetrics })[];
  /** Runs left out of the across-run sections below, and why. */
  excludedReplays: { runId: string; reason: string }[];
  /** The across-run sections (aggregate, stopped, grouping, findings) cover only `counted` runs. */
  aggregate: Record<string, Stat>;
  stopped: Record<string, number>;
  grouping: { operations: GroupingReport; model: GroupingReport };
  findings: ReturnType<typeof findingCounts>;
}

export function buildReport(all: RunArtefacts[], o: Options, generatedAt: string): Report {
  const replay = all.map(replayReason);
  const counted = all.map((_, i) => o.includeReplays || replay[i] === null);
  const allMetrics = all.map(runMetrics);
  const runs = all.filter((_, i) => counted[i]);
  const metrics = allMetrics.filter((_, i) => counted[i]);
  const stopped: Record<string, number> = {};
  for (const m of metrics) if (m.model?.stopped) stopped[m.model.stopped] = (stopped[m.model.stopped] ?? 0) + 1;
  const frIdsOf = (r: RunArtefacts) => new Set((r.input?.functional_requirements ?? []).map((x) => x.id));
  const byOps = runs.flatMap((r) => {
    const g = groupingFromOperationsOf(r);
    return g ? [{ runId: r.runId, grouping: g, frIds: frIdsOf(r) }] : [];
  });
  const byModel = runs.flatMap((r) => {
    const g = groupingFromModelOf(r);
    return g ? [{ runId: r.runId, grouping: g, frIds: frIdsOf(r) }] : [];
  });
  return {
    case: o.caseName,
    options: o,
    generatedAt,
    runs: all.map((r, i) => ({ runId: r.runId, time: r.time, models: r.models, useCache: r.useCache, status: r.status, phase: r.phase, cachedSteps: cachedSteps(r), replay: replay[i] ?? null, counted: counted[i]!, metrics: allMetrics[i]! })),
    excludedReplays: all.flatMap((r, i) => (counted[i] ? [] : [{ runId: r.runId, reason: replay[i]! }])),
    aggregate: aggregate(metrics),
    stopped,
    grouping: {
      operations: compareGroupings('3-components operationIds + 2-workflows operation sources', byOps),
      model: compareGroupings('model.json responsibilities sourceRequirementIds', byModel),
    },
    findings: findingCounts(runs),
  };
}

const frSet = (r: RunArtefacts) => new Set((r.input?.functional_requirements ?? []).map((x) => x.id));
const groupingFromOperationsOf = (r: RunArtefacts) => groupingFromOperations(r.components, r.workflows, frSet(r));
const groupingFromModelOf = (r: RunArtefacts) => groupingFromModel(r.model, frSet(r));

// ---- Markdown

const num = (v: number | null | undefined, digits = 0) => (v === null || v === undefined ? '–' : v.toFixed(digits));
const pct = (v: number | null | undefined) => (v === null || v === undefined ? '–' : `${Math.round(v * 100)}%`);
const isShare = (key: string) => /(Share|share)$/.test(key);
/** `2026-11-18T16-30-51-202Z` → `11-18 16:30:51`; other ids unchanged. */
export const shortRun = (runId: string) => runId.replace(/^\d{4}-(\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-\d{3}Z$/, '$1 $2:$3:$4');
const shortModel = (models: string[]) => (models.length === 0 ? '–' : models.map((m) => m.replace(/^claude-/, '')).join('+'));
const table = (head: string[], rows: string[][]) =>
  [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

function runsTable(r: Report): string {
  return table(
    ['run', 'model', 'replay', 'status', 'LLM failed', 'S1 iss/q', 'S1 3opt+rec', 'S2 ops', 'S2 FR cited', 'S3 comps', 'S3 unassigned', 'S4 mapped', 'S4 AC', 'comps', 'rels', 'unsupported', 'assumed', 'stopped', 'rev', 'calls', 'ktok', 'LLM s'],
    r.runs.map(({ runId, models, replay, counted, status, phase, metrics: m }) => [
      shortRun(runId),
      shortModel(models),
      replay === null ? 'no' : `**${replay}**${counted ? '' : ' (excluded)'}`,
      `${status ?? '–'}/${phase ?? '–'}`,
      m.failedSteps.join(', ') || '–',
      m.step1 ? `${m.step1.issues}/${m.step1.questions}` : '–',
      pct(m.step1?.optionsShare),
      num(m.step2?.operations),
      m.step2 ? `${m.step2.cited.FR.cited}/${m.step2.cited.FR.total}` : '–',
      m.step3 ? `${m.step3.components}${m.step3.external ? ` (+${m.step3.external} ext)` : ''}` : '–',
      num(m.step3?.unassignedOperations),
      m.step4 ? `${m.step4.mapped ?? '–'}/${m.step4.targets ?? '–'}` : '–',
      m.step4 ? `${m.step4.criterionCovered ?? '–'}/${m.step4.criterionTargets ?? '–'}` : '–',
      num(m.model?.components),
      num(m.model?.relationships),
      m.model ? `${m.model.unsupportedEdges} (${pct(m.model.unsupportedEdgesShare)})` : '–',
      m.model?.openQuestions != null ? `${m.model.assumedQuestions}/${m.model.openQuestions}` : '–',
      m.model?.stopped ?? '–',
      num(m.model?.revision),
      num(m.cost?.calls),
      m.cost ? (m.cost.tokens / 1000).toFixed(0) : '–',
      num(m.cost?.llmSeconds),
    ]),
  );
}

function aggregateTable(r: Report): string {
  return table(
    ['metric', 'n', 'min', 'mean', 'max'],
    Object.entries(r.aggregate).map(([k, s]) => (isShare(k) ? [k, `${s.n}`, pct(s.min), pct(s.mean), pct(s.max)] : [k, `${s.n}`, num(s.min, 0), num(s.mean, 1), num(s.max, 0)])),
  );
}

function groupingSection(title: string, g: GroupingReport): string {
  const out = [`### ${title}`, '', `Source: ${g.source}. ${g.runIds.length} runs, ${g.frIds.length} FRs common to all of them.`];
  if (g.runIds.length < 2) return [...out, '', 'Fewer than two runs: nothing to compare.'].join('\n');
  const rand = stat(offDiagonal(g.rand));
  const jac = stat(offDiagonal(g.jaccard));
  const unplaced = stat(Object.values(g.unplaced));
  out.push(
    '',
    table(
      ['pairwise', 'pairs', 'min', 'mean', 'max'],
      [
        ['Rand index (FR pairs together/apart)', `${rand?.n ?? 0}`, num(rand?.min, 3), num(rand?.mean, 3), num(rand?.max, 3)],
        ['Jaccard (components\' FR sets)', `${jac?.n ?? 0}`, num(jac?.min, 3), num(jac?.mean, 3), num(jac?.max, 3)],
        ['FRs in no component (per run)', `${unplaced?.n ?? 0}`, num(unplaced?.min), num(unplaced?.mean, 1), num(unplaced?.max)],
      ],
    ),
  );
  if (g.runIds.length <= 8) {
    out.push('', 'Rand index between runs:', '', table(['', ...g.runIds.map(shortRun)], g.rand.map((row, i) => [shortRun(g.runIds[i]!), ...row.map((v) => num(v, 2))])));
  } else {
    out.push('', 'Mean Rand index of each run against the others:', '', table(['run', 'mean Rand', 'mean Jaccard'], g.runIds.map((id, i) => [shortRun(id), num(stat(g.rand[i]!.filter((v, j) => j !== i && v !== null) as number[])?.mean, 3), num(stat(g.jaccard[i]!.filter((v, j) => j !== i && v !== null) as number[])?.mean, 3)])));
  }
  const shown = g.unstablePairs.slice(0, 15);
  out.push('', `FR pairs together in some runs and apart in others: ${g.unstablePairs.length} of ${(g.frIds.length * (g.frIds.length - 1)) / 2}${shown.length < g.unstablePairs.length ? ` (${shown.length} most evenly split shown; all in summary.json)` : ''}.`);
  if (shown.length > 0) out.push('', table(['FR pair', 'together', 'apart'], shown.map((p) => [p.pair.join(' + '), `${p.together}`, `${p.apart}`])));
  return out.join('\n');
}

export function toMarkdown(r: Report): string {
  const filters = [
    r.options.runs && `runs ${r.options.runs.join(',')}`,
    r.options.since && `since ${r.options.since}`,
    r.options.model && `model ~ ${r.options.model}`,
    r.options.includeReplays && 'replays included',
    r.options.last && `last ${r.options.last}`,
  ].filter(Boolean);
  const counted = r.runs.filter((x) => x.counted).length;
  const excluded = r.excludedReplays.length
    ? `${r.excludedReplays.length} replayed runs excluded from the sections below: ${r.excludedReplays.map((x) => `${shortRun(x.runId)} (${x.reason})`).join(', ')}.`
    : 'No replayed run excluded.';
  return [
    `# Stability: ${r.case}, ${r.runs.length} runs${filters.length ? ` (${filters.join('; ')})` : ''}`,
    '',
    'Each metric counts only the runs that have its artefact; steps 1–4 whose LLM call failed (LLM failed) count as missing. replay: the run summary does not say useCache false, or a raw.json of the run says cached true (those steps are named). S1 3opt+rec: questions with 3 options and a recommended one. S2 FR cited: FRs cited by ≥1 operation. assumed: open questions with assumedAnswer / open questions. unsupported: relationships with no source requirement.',
    '',
    '## Runs',
    '',
    runsTable(r),
    '',
    `## Across runs (${counted} counted)`,
    '',
    excluded,
    '',
    `Loop stopped: ${Object.entries(r.stopped).map(([k, n]) => `${k} ${n}`).join(', ') || '–'}`,
    '',
    aggregateTable(r),
    '',
    '## FR grouping into components',
    '',
    groupingSection('Step 3 (components by operations)', r.grouping.operations),
    '',
    groupingSection('Final model (components by responsibility sources)', r.grouping.model),
    '',
    '## Findings by rule (steps 0–8; steps 5–7 summed over revisions)',
    '',
    table(['step', 'rule', 'severity', 'total', 'runs'], r.findings.map((f) => [f.step, f.ruleId, f.severity, `${f.total}`, `${f.runs}/${counted}`])),
    '',
  ].join('\n');
}
