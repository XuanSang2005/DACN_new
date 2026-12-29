import { sha256 } from '../src/core/digest.js';
import { RUBRIC, type Verdict } from './judge-rubric.js';
import type { UnitResult } from './judge-score.js';
import type { Task } from './judge-units.js';

// A person checks the LLM judge (eval/human-check.ts): which units they grade, what their page holds, and how far their
// verdicts agree with the majority of the judge. Pure: no file, no LLM.

/** One judged run: its task files and the results of `eval/judge.ts summary`. `key` is <case>/<run id>. */
export interface JudgedRun { key: string; tasks: Task[]; results: UnitResult[] }

const VERDICTS: readonly Verdict[] = ['yes', 'partial', 'no', 'cannot_judge'];

// ------------------------------------------------------------------ the units to grade

/** `listed`: under "To review by hand" in eval/judge-results.md. The page does not say it, because it tells that the judge was unsure. */
export interface Pick { run: string; criterion: string; unit: string; listed: boolean }

/** An order that only the key decides, as good as a random one. */
const shuffled = <T>(items: readonly T[], key: (item: T) => string): T[] => items.map((item) => ({ item, at: sha256(key(item)) })).sort((a, b) => (a.at < b.at ? -1 : 1)).map(({ item }) => item);

/**
 * Every listed unit and, of the others, `perCriterion` of each criterion at random: agreement on the doubtful units alone would
 * say little about the rest. The same seed gives the same units.
 */
export function pickUnits(runs: readonly JudgedRun[], perCriterion: number, seed: string): Pick[] {
  const all = runs.flatMap((run) => run.results.map((r): Pick => ({ run: run.key, criterion: r.criterion, unit: r.unit, listed: r.review.length > 0 })));
  const others = RUBRIC.flatMap((c) => shuffled(all.filter((p) => !p.listed && p.criterion === c.id), (p) => `${seed} ${p.run} ${p.criterion} ${p.unit}`).slice(0, perCriterion));
  return [...all.filter((p) => p.listed), ...others];
}

export interface PageData {
  /** With the grader's name, the key under which the browser keeps the answers. */
  id: string;
  grader: string;
  rules: string[];
  criteria: Record<string, Task['criterion']>;
  /** `<run> <criterion>` → source id → text: the words the judge had for that criterion. */
  sources: Record<string, Record<string, string>>;
  units: { run: string; criterion: string; unit: string; record: string; see: string[]; shared: string[] }[];
}

/** What a grader is shown: the task files' own words, criterion after criterion, the units of each in an order of their own for each grader. */
export function pageData(runs: readonly JudgedRun[], picks: readonly Pick[], grader: string, id: string): PageData {
  const page: PageData = { id, grader, rules: [], criteria: {}, sources: {}, units: [] };
  for (const { id: criterion } of RUBRIC) {
    for (const p of shuffled(picks.filter((x) => x.criterion === criterion), (x) => `${grader} ${x.run} ${x.unit}`)) {
      const task = runs.find((r) => r.key === p.run)!.tasks.find((t) => t.criterion.id === criterion && t.units.some((u) => u.id === p.unit));
      if (!task) throw new Error(`${p.run}: no task file holds unit ${p.unit} of ${criterion}; export the tasks of that run again.`);
      const { record, see } = task.units.find((u) => u.id === p.unit)!;
      const own = see.filter((s) => task.sources[s] !== undefined);
      page.rules = task.rules;
      page.criteria[criterion] ??= task.criterion;
      Object.assign((page.sources[`${p.run} ${criterion}`] ??= {}), Object.fromEntries([...own, ...task.shared].map((s) => [s, task.sources[s]!])));
      page.units.push({ run: p.run, criterion, unit: p.unit, record, see: own, shared: task.shared });
    }
  }
  return page;
}

// ------------------------------------------------------------------ agreement

/** Cohen's kappa of two raters over the same units; null without units, or when chance alone would make them agree on all. */
export function kappa(pairs: readonly (readonly [string, string])[]): number | null {
  const n = pairs.length;
  if (n === 0) return null;
  const share = (side: 0 | 1, value: string) => pairs.filter((p) => p[side] === value).length / n;
  const agree = pairs.filter(([a, b]) => a === b).length / n;
  const chance = [...new Set(pairs.flat())].reduce((sum, value) => sum + share(0, value) * share(1, value), 0);
  return chance === 1 ? null : (agree - chance) / (1 - chance);
}

export interface Answer { run: string; criterion: string; unit: string; verdict: string; note?: string }
/** What a page downloads. */
export interface GraderFile { grader: string; answers: Answer[] }

/** `agree`: the share of units on which both sides gave the same verdict. */
export interface Cell { units: number; agree: number | null; kappa: number | null }

export interface Summary {
  /** The two sides compared: each person with the judge, then each two people. */
  columns: string[];
  rows: { name: string; cells: Cell[] }[];
  /** Units on which a person differs from the judge or from another person; `verdicts` in the order of `graders`, null where one did not grade it. */
  differences: { run: string; criterion: string; unit: string; judge: string; verdicts: (string | null)[]; notes: string }[];
  graders: string[];
  /** Graded units on which the runs of the judge had no majority: a person's verdict has nothing to be compared with. */
  withoutMajority: number;
  /** Answers left out, and why. */
  problems: string[];
}

export function summaryOf(runs: readonly JudgedRun[], files: readonly GraderFile[]): Summary {
  const keyOf = (u: { run: string; criterion: string; unit: string }) => `${u.run} ${u.criterion} ${u.unit}`;
  const problems: string[] = [];
  const units = runs.flatMap((run) => run.results.map((r) => ({ run: run.key, criterion: r.criterion, unit: r.unit, judge: r.verdict, listed: r.review.length > 0 })));
  const known = new Set(units.map(keyOf));
  const given = files.map((f) => new Map(f.answers.flatMap((a): [string, Answer][] => {
    if (!known.has(keyOf(a))) problems.push(`${f.grader}: ${a.unit} of ${a.run} is not a judged unit`);
    else if (!(VERDICTS as readonly string[]).includes(a.verdict)) problems.push(`${f.grader}: "${a.verdict}" for ${a.unit} of ${a.run} is no verdict`);
    else return [[keyOf(a), a]];
    return [];
  })));

  type Unit = (typeof units)[number];
  const judge = (u: Unit) => ((VERDICTS as readonly string[]).includes(u.judge) ? u.judge : null);
  const said = (grader: number) => (u: Unit) => given[grader]!.get(keyOf(u))?.verdict ?? null;
  const people = files.map((_, i) => i);
  const sides = [
    ...people.map((i) => ({ name: `${files[i]!.grader} – judge`, a: said(i), b: judge })),
    ...people.flatMap((i) => people.slice(i + 1).map((j) => ({ name: `${files[i]!.grader} – ${files[j]!.grader}`, a: said(i), b: said(j) }))),
  ];
  const row = (name: string, of: readonly Unit[]) => ({
    name,
    cells: sides.map(({ a, b }): Cell => {
      const pairs = of.flatMap((u): [string, string][] => { const [x, y] = [a(u), b(u)]; return x !== null && y !== null ? [[x, y]] : []; });
      return { units: pairs.length, agree: pairs.length === 0 ? null : pairs.filter(([x, y]) => x === y).length / pairs.length, kappa: kappa(pairs) };
    }),
  });
  const graded = units.filter((u) => people.some((i) => said(i)(u) !== null));
  return {
    columns: sides.map((s) => s.name),
    rows: [
      ...RUBRIC.filter((c) => graded.some((u) => u.criterion === c.id)).map((c) => row(`${c.id} ${c.name}`, graded.filter((u) => u.criterion === c.id))),
      row('All', graded),
      row('Listed for review by hand', graded.filter((u) => u.listed)),
      row('Sample of the others', graded.filter((u) => !u.listed)),
    ],
    differences: graded.map((u) => ({ u, verdicts: people.map((i) => said(i)(u)) })).filter(({ u, verdicts }) => new Set([u.judge, ...verdicts.filter((v) => v !== null)]).size > 1).map(({ u, verdicts }) => ({
      run: u.run, criterion: u.criterion, unit: u.unit, judge: u.judge, verdicts,
      notes: people.flatMap((i) => { const note = given[i]!.get(keyOf(u))?.note?.trim(); return note ? [`${files[i]!.grader}: ${note}`] : []; }).join(' · '),
    })),
    graders: files.map((f) => f.grader),
    withoutMajority: graded.filter((u) => judge(u) === null).length,
    problems,
  };
}

export function toMarkdown(s: Summary): string {
  const text = (v: string) => v.replaceAll('|', '\\|').replace(/\s+/g, ' ');
  const line = (cells: string[]) => `| ${cells.map(text).join(' | ')} |`;
  const table = (head: string[], rows: string[][]) => [line(head), `|${head.map(() => '---').join('|')}|`, ...rows.map(line)];
  const cell = (c: Cell) => (c.units === 0 ? '–' : `${c.units} · ${Math.round(c.agree! * 100)} % · ${c.kappa === null ? '–' : c.kappa.toFixed(2)}`);
  return [
    '## People against the judge', '',
    'Each cell: units both sides graded · share with the same verdict · Cohen\'s kappa. The judge\'s verdict is the majority of its runs. Where nearly every unit is `yes`, kappa is near 0 even when the two sides seldom differ, so read it with the share beside it. A dash: both sides gave one and the same verdict throughout.', '',
    ...table(['Criterion', ...s.columns], s.rows.map((r) => [r.name, ...r.cells.map(cell)])),
    ...(s.withoutMajority > 0 ? ['', `${s.withoutMajority} graded units have no majority among the runs of the judge and are not compared with it.`] : []),
    ...(s.differences.length > 0 ? ['', '### Units on which they differ', '', ...table(['Run', 'Criterion', 'Unit', 'Judge', ...s.graders, 'Notes'], s.differences.map((d) => [d.run, d.criterion, d.unit, d.judge, ...d.verdicts.map((v) => v ?? '–'), d.notes || '–']))] : []),
    ...(s.problems.length > 0 ? ['', 'Answers left out:', '', ...s.problems.map((p) => `- ${p}`)] : []),
  ].join('\n');
}
