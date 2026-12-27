import { SCORING, type Verdict } from './judge-rubric.js';
import type { Task, Unit } from './judge-units.js';

// Turns the judge's verdict files into numbers and a Markdown section. Pure: no file, no LLM.
// The judge is not trusted on form: a verdict is normalized, its issue is checked against the criterion's list
// and its quotes against the task's sources. What does not hold is not dropped; it is flagged and sent to the
// human reviewer's list.

/** One verdict as a judge wrote it; read loosely. */
export type RawVerdict = Record<string, unknown>;
/** `<task>.run<n>.json` as a judge wrote it. */
export interface RunFile { task?: unknown; run?: unknown; verdicts?: unknown }

export type Flag = 'JUDGE-QUOTE-NOT-FOUND' | 'JUDGE-NO-EVIDENCE' | 'JUDGE-ISSUE-MISSING' | 'JUDGE-ISSUE-UNKNOWN' | 'JUDGE-ISSUE-LEVEL' | 'JUDGE-ISSUE-OTHER';

export interface Judgement {
  verdict: Verdict;
  issue: string | null;
  note: string;
  lowConfidence: boolean;
  flags: Flag[];
}

export interface UnitResult {
  criterion: string;
  task: string;
  unit: string;
  /** One entry per run, in run order; null when the run has no valid verdict for the unit. */
  runs: (Judgement | null)[];
  verdict: Verdict | 'disputed' | 'missing';
  /** The issue most runs of the majority verdict named. */
  issue: string | null;
  note: string;
  /** Why the unit goes to the human reviewer; empty when it does not. */
  review: string[];
}

const VERDICTS: readonly string[] = ['yes', 'partial', 'no', 'cannot_judge'];
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const squash = (s: string) => s.normalize('NFC').toLowerCase().replace(/[“”«»]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();

/** The quote stands in the source it names; case, spacing and quote marks aside. `unit` names the unit's own record. */
export function quoteFound(task: Task, unit: Unit, source: string, quote: string): boolean {
  const body = source === 'unit' || source === unit.id ? unit.record : task.sources[source];
  const wanted = squash(quote).replace(/^["']+|["'.…]+$/g, '');
  return body !== undefined && wanted.length > 0 && squash(body).includes(wanted);
}

/** A raw verdict made usable, or null when it has no verdict the rubric knows. */
export function normalize(task: Task, unit: Unit, raw: RawVerdict): Judgement | null {
  const verdict = text(raw.verdict).toLowerCase().replace(/[\s-]+/g, '_');
  if (!VERDICTS.includes(verdict)) return null;
  const flags: Flag[] = [];
  let issue: string | null = null;
  if (verdict === 'partial' || verdict === 'no') {
    const given = text(raw.issue).toLowerCase();
    const known = task.criterion.issues[given];
    if (!given) flags.push('JUDGE-ISSUE-MISSING');
    else if (!known) flags.push('JUDGE-ISSUE-UNKNOWN');
    else if (given === 'other') flags.push('JUDGE-ISSUE-OTHER');
    else if (known.level !== verdict) flags.push('JUDGE-ISSUE-LEVEL');
    issue = known ? given : 'other';
  }
  const evidence = Array.isArray(raw.evidence) ? raw.evidence.filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object') : [];
  const quoted = evidence.filter((e) => text(e.quote));
  if (quoted.length === 0 && verdict !== 'cannot_judge' && verdict !== 'no') flags.push('JUDGE-NO-EVIDENCE');
  if (quoted.some((e) => !quoteFound(task, unit, text(e.source), text(e.quote)))) flags.push('JUDGE-QUOTE-NOT-FOUND');
  return { verdict: verdict as Verdict, issue, note: text(raw.note), lowConfidence: text(raw.confidence).toLowerCase() === 'low', flags };
}

/** What is wrong with a run file as a whole: units it does not answer, units the task does not have. */
export function fileProblems(task: Task, file: RunFile): string[] {
  const verdicts = Array.isArray(file.verdicts) ? (file.verdicts as RawVerdict[]) : null;
  if (!verdicts) return ['no `verdicts` list'];
  const known = new Map(task.units.map((u) => [u.id, u]));
  const answered = new Set(verdicts.map((v) => text(v?.unit)));
  const invalid = verdicts.filter((v) => { const u = known.get(text(v?.unit)); return u && !normalize(task, u, v); }).map((v) => text(v.unit));
  return [
    ...task.units.filter((u) => !answered.has(u.id)).map((u) => `no verdict for ${u.id}`),
    ...[...answered].filter((id) => !known.has(id)).map((id) => `verdict for unknown unit ${id || '(empty)'}`),
    ...invalid.map((id) => `verdict of ${id} is not one of ${VERDICTS.join(', ')}`),
  ];
}

const most = <T>(values: T[]): { value: T; count: number } | null => {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count)[0] ?? null;
};

/** The verdict of every unit of a task over its run files (null: the run's file is missing or unreadable). */
export function combine(task: Task, files: (RunFile | null)[]): UnitResult[] {
  return task.units.map((unit) => {
    const runs = files.map((file) => {
      const raw = (Array.isArray(file?.verdicts) ? (file.verdicts as RawVerdict[]) : []).find((v) => text(v?.unit) === unit.id);
      return raw ? normalize(task, unit, raw) : null;
    });
    const given = runs.filter((r): r is Judgement => r !== null);
    const top = most(given.map((r) => r.verdict));
    const verdict = !top ? 'missing' : top.count * 2 > given.length ? top.value : 'disputed';
    const agreeing = given.filter((r) => r.verdict === verdict);
    const flags = [...new Set(agreeing.flatMap((r) => r.flags))];
    const low = agreeing.filter((r) => r.lowConfidence).length;
    return {
      criterion: task.criterion.id,
      task: task.task,
      unit: unit.id,
      runs,
      verdict,
      issue: most(agreeing.map((r) => r.issue).filter((i): i is string => i !== null))?.value ?? null,
      note: agreeing.find((r) => r.note)?.note ?? given.find((r) => r.note)?.note ?? '',
      review: [
        ...(verdict === 'disputed' ? ['no majority'] : []),
        ...(verdict === 'missing' ? ['no verdict'] : []),
        ...(low >= Math.min(2, Math.max(1, given.length)) ? ['low confidence'] : []),
        ...flags,
      ],
    };
  });
}

export interface CriterionScore {
  criterion: string;
  name: string;
  units: number;
  yes: number;
  partial: number;
  no: number;
  cannotJudge: number;
  disputed: number;
  missing: number;
  /** (yes + partialWeight · partial) / (yes + partial + no); null when nothing was judged. */
  score: number | null;
  /** Units on which every run gave the same verdict, over units with two or more runs; null with one run. */
  agreement: number | null;
  issues: Record<string, number>;
  review: number;
}

export function score(criterion: string, name: string, results: UnitResult[]): CriterionScore {
  const count = (v: UnitResult['verdict']) => results.filter((r) => r.verdict === v).length;
  const [yes, partial, no] = [count('yes'), count('partial'), count('no')];
  const judged = yes + partial + no;
  const compared = results.filter((r) => r.runs.filter(Boolean).length >= 2);
  const issues: Record<string, number> = {};
  for (const r of results) if (r.issue && (r.verdict === 'partial' || r.verdict === 'no')) issues[r.issue] = (issues[r.issue] ?? 0) + 1;
  return {
    criterion, name, units: results.length, yes, partial, no,
    cannotJudge: count('cannot_judge'), disputed: count('disputed'), missing: count('missing'),
    score: judged === 0 ? null : (yes + SCORING.partialWeight * partial) / judged,
    agreement: compared.length === 0 ? null : compared.filter((r) => new Set(r.runs.filter(Boolean).map((j) => j!.verdict)).size === 1).length / compared.length,
    issues,
    review: results.filter((r) => r.review.length > 0).length,
  };
}

// ------------------------------------------------------------------ Markdown

const pct = (v: number | null) => (v === null ? '–' : `${Math.round(v * 100)} %`);
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
const table = (head: string[], rows: string[][]) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)];

export interface SectionMeta { key: string; judgedOn: string; judge: string; runs: number; problems: string[] }

/** The section of one run in the results file: scores per criterion, the units judged `no`, the units to review by hand. */
export function section(meta: SectionMeta, scores: CriterionScore[], results: UnitResult[]): string {
  const failed = results.filter((r) => r.verdict === 'no');
  const review = results.filter((r) => r.review.length > 0);
  const issues = scores.filter((s) => Object.keys(s.issues).length > 0)
    .map((s) => `- ${s.criterion}: ${Object.entries(s.issues).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(' · ')}`);
  return [
    `## ${meta.key}`,
    '',
    `Judged ${meta.judgedOn} by ${meta.judge}; ${meta.runs} run${meta.runs === 1 ? '' : 's'} per unit, majority verdict. Rubric: \`eval/judge-rubric.ts\`.`,
    '',
    ...table(
      ['Criterion', 'Units', 'yes', 'partial', 'no', 'cannot judge', 'disputed', 'Score', 'All runs agree', 'To review'],
      scores.map((s) => [`${s.criterion} ${s.name}`, String(s.units), String(s.yes), String(s.partial), String(s.no), String(s.cannotJudge), String(s.disputed + s.missing), pct(s.score), pct(s.agreement), String(s.review)]),
    ),
    ...(issues.length ? ['', 'Issues behind `partial` and `no`:', '', ...issues] : []),
    ...(failed.length ? ['', '### Judged `no`', '', ...table(['Criterion', 'Unit', 'Issue', 'Judge\'s note'], failed.map((r) => [r.criterion, r.unit, r.issue ?? '–', r.note || '–']))] : []),
    ...(review.length ? ['', '### To review by hand', '', ...table(
      ['Criterion', 'Unit', 'Verdict per run', 'Why', 'Judge\'s note'],
      review.map((r) => [r.criterion, r.unit, r.runs.map((j) => j?.verdict ?? 'missing').join(' · '), r.review.join(', '), r.note || '–']),
    )] : []),
    ...(meta.problems.length ? ['', 'Problems with the verdict files:', '', ...meta.problems.map((p) => `- ${p}`)] : []),
    '',
  ].join('\n');
}

export const RESULTS_TITLE = '# LLM judge results';
const INTRO = 'Grades of the component model (C1–C7) and the deployment model (D1–D5) of stored runs, written by the `judge-diagrams` skill (`pnpm tsx eval/judge.ts summary`). One section per run; judging a run again replaces its section. The verdicts are an LLM\'s: the units listed under "To review by hand" have not been checked by a person.';

/** The results file with the section of `key` replaced, or added at the end. */
export function withSection(file: string | null, key: string, body: string): string {
  const parts = (file ?? `${RESULTS_TITLE}\n\n${INTRO}\n`).split(/^(?=## )/m);
  const head = parts[0]!.trimEnd();
  const others = parts.slice(1).filter((p) => !p.startsWith(`## ${key}\n`)).map((p) => p.trimEnd());
  return [head, ...others, body.trimEnd()].join('\n\n') + '\n';
}
