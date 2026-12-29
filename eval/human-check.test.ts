import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { exportPages, judgedRuns, parseArgs, summarize } from './human-check.js';
import { type GraderFile, kappa, pageData, pickUnits, summaryOf, toMarkdown } from './human-check-score.js';
import type { UnitResult } from './judge-score.js';
import { issuesOf, JUDGE_RULES, RUBRIC } from './judge-rubric.js';
import type { Task } from './judge-units.js';

const criterion = (id: string): Task['criterion'] => {
  const { name, question, unit, levels, boundaries, examples, ...c } = RUBRIC.find((r) => r.id === id)!;
  return { id, name, question, unit, definitions: [`Definition for ${id}.`], levels, issues: issuesOf({ name, question, unit, levels, boundaries, examples, ...c }), boundaries, examples };
};
/** A task of `n` units, each with a source of its own and one that all share. */
const task = (id: string, n: number, part = id): Task => ({
  task: part, criterion: criterion(id), rules: JUDGE_RULES, shared: ['CONTEXT'],
  sources: { CONTEXT: `The context of ${id}.`, ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`requirement:L${i + 1}`, `Requirement L${i + 1}: text </script> <b>${i + 1}</b>.`])) },
  units: Array.from({ length: n }, (_, i) => ({ id: `${id}.U${i + 1}`, record: `Record ${i + 1} of ${id}.`, see: [`requirement:L${i + 1}`] })),
});
const NOTE = 'What the judge thought of it.';
/** The judge's results of a task: `yes` everywhere, `verdicts` by unit number where given; the units of `listed` go to review. */
const results = (t: Task, verdicts: Record<number, UnitResult['verdict']> = {}, listed: number[] = []): UnitResult[] =>
  t.units.map((u, i) => ({ criterion: t.criterion.id, task: t.task, unit: u.id, runs: [], verdict: verdicts[i + 1] ?? 'yes', issue: null, note: NOTE, review: listed.includes(i + 1) ? ['low confidence'] : [] }));

const c1 = task('C1', 12);
const d4 = task('D4', 3);
const run = { key: 'library/run-1', tasks: [c1, d4], results: [...results(c1, { 1: 'partial', 2: 'no', 3: 'disputed' }, [1, 2, 3]), ...results(d4)] };

describe('the units a person grades', () => {
  it('are all listed ones and, per criterion, a sample of the others that the seed alone decides', () => {
    const picks = pickUnits([run], 4, 'seed-1');
    expect(picks.filter((p) => p.listed).map((p) => p.unit)).toEqual(['C1.U1', 'C1.U2', 'C1.U3']);
    const others = picks.filter((p) => !p.listed);
    expect(others.filter((p) => p.criterion === 'C1')).toHaveLength(4);
    // Fewer than asked for: all of them.
    expect(others.filter((p) => p.criterion === 'D4').map((p) => p.unit).sort()).toEqual(['D4.U1', 'D4.U2', 'D4.U3']);
    expect(pickUnits([run], 4, 'seed-1')).toEqual(picks);
    const other = ['seed-2', 'seed-3', 'seed-4'].map((seed) => pickUnits([run], 4, seed).filter((p) => p.criterion === 'C1' && !p.listed).map((p) => p.unit).sort().join());
    expect(new Set(other).size).toBeGreaterThan(1);
  });

  it('come with their record, their sources and their criterion, and without what the judge said of them', () => {
    const page = pageData([run], pickUnits([run], 4, 's'), 'an', 'x1');
    expect(page.units).toHaveLength(10);
    expect(Object.keys(page.units[0]!)).toEqual(['run', 'criterion', 'unit', 'record', 'see', 'shared']);
    expect(page.units.map((u) => u.criterion)).toEqual([...Array(7).fill('C1'), ...Array(3).fill('D4')]);
    for (const u of page.units) for (const id of [...u.see, ...u.shared]) expect(page.sources[`${u.run} ${u.criterion}`]![id]).toMatch(/\S/);
    expect(Object.keys(page.criteria)).toEqual(['C1', 'D4']);
    expect(page.criteria.C1).toMatchObject({ question: c1.criterion.question, levels: c1.criterion.levels, boundaries: c1.criterion.boundaries });
    expect(JSON.stringify(page)).not.toContain(NOTE);
    // The listed units do not come first, which would tell a grader that the judge was unsure of them.
    const orders = ['a', 'b', 'c', 'd'].map((grader) => pageData([run], pickUnits([run], 4, 's'), grader, 'x1').units.slice(0, 3).map((u) => u.unit).join());
    expect(new Set(orders).size).toBeGreaterThan(1);
    expect(orders).not.toContain('C1.U1,C1.U2,C1.U3');
  });
});

describe('kappa', () => {
  const table = (cells: [string, string, number][]) => cells.flatMap(([a, b, n]) => Array.from({ length: n }, () => [a, b] as [string, string]));

  it('is what a hand computes', () => {
    // 35 of 50 agree; by chance (25/50)(30/50) + (25/50)(20/50) = 0.5, so (0.7 - 0.5) / (1 - 0.5).
    expect(kappa(table([['yes', 'yes', 20], ['yes', 'no', 5], ['no', 'yes', 10], ['no', 'no', 15]]))).toBeCloseTo(0.4, 12);
    // Three verdicts: 7 of 10 agree; by chance (5·6 + 3·2 + 2·2) / 100 = 0.4, so 0.3 / 0.6.
    expect(kappa(table([['yes', 'yes', 5], ['partial', 'partial', 1], ['partial', 'yes', 1], ['partial', 'no', 1], ['no', 'no', 1], ['no', 'partial', 1]]))).toBeCloseTo(0.5, 12);
    expect(kappa(table([['yes', 'yes', 3], ['no', 'no', 2]]))).toBe(1);
    // Never the same: by chance (1/2)(1/2) + (1/2)(1/2) = 0.5, so -0.5 / 0.5.
    expect(kappa(table([['yes', 'no', 2], ['no', 'yes', 2]]))).toBe(-1);
  });

  it('has no value without units, or when both sides know one verdict only', () => {
    expect(kappa([])).toBeNull();
    expect(kappa(table([['yes', 'yes', 9]]))).toBeNull();
    expect(kappa(table([['yes', 'yes', 9], ['no', 'yes', 1]]))).toBe(0);
  });
});

const answer = (unit: string, verdict: string, note = '') => ({ run: 'library/run-1', criterion: unit.split('.')[0]!, unit, verdict, note });
const grader = (name: string, ...answers: GraderFile['answers']): GraderFile => ({ grader: name, answers });

describe('the summary', () => {
  // The judge: U1 partial, U2 no, U3 disputed, the others yes.
  const an = grader('an', answer('C1.U1', 'partial'), answer('C1.U2', 'yes', 'L2 states it.'), answer('C1.U3', 'no'), answer('C1.U4', 'yes'), answer('C1.U5', 'yes'), answer('D4.U1', 'yes'));
  const binh = grader('binh', answer('C1.U1', 'partial'), answer('C1.U2', 'no'), answer('C1.U4', 'partial'));
  const s = summaryOf([run], [an, binh]);
  const cell = (row: string, column: string) => s.rows.find((r) => r.name.startsWith(row))!.cells[s.columns.indexOf(column)];

  it('compares each person with the majority of the judge, per criterion and apart for the listed units', () => {
    expect(s.columns).toEqual(['an – judge', 'binh – judge', 'an – binh']);
    // U3 has no majority to compare with. Three of four agree; by chance (3·2 + 1·1 + 0·1) / 16 = 7/16, so (3/4 - 7/16) / (9/16).
    expect(cell('C1', 'an – judge')).toEqual({ units: 4, agree: 0.75, kappa: expect.closeTo(5 / 9, 12) });
    expect(cell('D4', 'an – judge')).toEqual({ units: 1, agree: 1, kappa: null });
    expect(cell('All', 'an – judge')).toMatchObject({ units: 5, agree: 0.8 });
    expect(cell('Listed', 'an – judge')).toMatchObject({ units: 2, agree: 0.5 });
    expect(cell('Sample', 'an – judge')).toMatchObject({ units: 3, agree: 1 });
    expect(s.withoutMajority).toBe(1);
  });

  it('compares two people where both graded a unit, whatever the judge said', () => {
    // One of three agrees; by chance (1·2 + 2·0 + 0·1) / 9 = 2/9, so (3/9 - 2/9) / (7/9).
    expect(cell('C1', 'an – binh')).toEqual({ units: 3, agree: expect.closeTo(1 / 3, 12), kappa: expect.closeTo(1 / 7, 12) });
    expect(cell('D4', 'an – binh')).toEqual({ units: 0, agree: null, kappa: null });
  });

  it('lists the units on which they differ, with what each said', () => {
    expect(s.differences.map((d) => [d.unit, d.judge, d.verdicts])).toEqual([
      ['C1.U2', 'no', ['yes', 'no']], ['C1.U3', 'disputed', ['no', null]], ['C1.U4', 'yes', ['yes', 'partial']],
    ]);
    const md = toMarkdown(s);
    expect(md).toContain('| C1 Citation supports the record | 4 · 75 % · 0.56 | 3 · 67 % · 0.50 | 3 · 33 % · 0.14 |');
    expect(md).toContain('| library/run-1 | C1 | C1.U2 | no | yes | no | an: L2 states it. |');
  });

  it('leaves out an answer to a unit nobody judged, and one that is no verdict, and says so', () => {
    const odd = summaryOf([run], [grader('an', answer('C1.U99', 'yes'), answer('C1.U4', 'maybe'), answer('C1.U5', 'yes'))]);
    expect(odd.rows.find((r) => r.name === 'All')!.cells[0]).toMatchObject({ units: 1 });
    expect(odd.problems).toEqual(['an: C1.U99 of library/run-1 is not a judged unit', 'an: "maybe" for C1.U4 of library/run-1 is no verdict']);
  });
});

let dirs: string[] = [];
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'dacn-check-')); dirs.push(d); return `${d}/`; };
/** A directory as eval/judge.ts leaves it. */
function judged(): string {
  const root = tmp();
  mkdirSync(`${root}library/run-1/tasks`, { recursive: true });
  for (const t of run.tasks) writeFileSync(`${root}library/run-1/tasks/${t.task}.json`, JSON.stringify(t));
  writeFileSync(`${root}library/run-1/result.json`, JSON.stringify({ key: run.key, results: run.results }));
  mkdirSync(`${root}library/not-judged/tasks`, { recursive: true });
  return root;
}
const dataOf = (html: string) => JSON.parse(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(html)![1]!);

describe('the script', () => {
  it('writes one page per grader that holds every unit, needs no network and shows no verdict', () => {
    const root = judged();
    const out = tmp();
    const files = exportPages(judgedRuns(root, []), { graders: ['an', 'binh'], perCriterion: 4, seed: 's', id: 'x1', out });
    expect(files).toEqual([`${out}an.html`, `${out}binh.html`]);
    const html = readFileSync(files[0]!, 'utf8');
    const data = dataOf(html);
    expect(data.units.map((u: { unit: string }) => u.unit).sort()).toEqual(pickUnits([run], 4, 's').map((p) => p.unit).sort());
    for (const u of data.units) expect(html).toContain(u.record);
    expect(html).not.toContain(NOTE);
    expect(html).not.toMatch(/low confidence|"review"|"listed"/);
    // Nothing is loaded, and no text of a source ends the script it stands in.
    const page = html.replace(/<script type="application\/json"[\s\S]*?<\/script>/, '');
    expect(page).not.toMatch(/https?:|\bsrc=|@import|\burl\(|fetch\(|XMLHttpRequest|<link/);
    expect(html.match(/<\/script>/g)).toHaveLength(2);
    expect(data.sources['library/run-1 C1']['requirement:L1']).toBe('Requirement L1: text </script> <b>1</b>.');
  });

  it('takes the runs that were judged, or those that are named', () => {
    const root = judged();
    expect(judgedRuns(root, []).map((r) => r.key)).toEqual(['library/run-1']);
    expect(() => judgedRuns(root, ['library/not-judged'])).toThrow(/not-judged/);
    expect(parseArgs(['--graders', 'an,binh', '--per-criterion', '3', 'library/run-1'])).toEqual({ graders: ['an', 'binh'], perCriterion: 3, seed: '2026-12-29', runs: ['library/run-1'] });
    expect(() => parseArgs(['--per-criterion', '3'])).toThrow(/graders/);
    expect(() => parseArgs(['--graders', 'a b'])).toThrow(/graders/);
    expect(() => parseArgs(['--graders', 'a', '--per-criterion', 'x'])).toThrow(/per-criterion/);
  });

  it('summarizes the files the pages download', () => {
    const root = judged();
    const file = `${tmp()}an.json`;
    writeFileSync(file, JSON.stringify({ id: 'x1', grader: 'an', answers: [answer('C1.U1', 'partial'), answer('C1.U4', 'yes')] }));
    expect(summarize(root, [file])).toMatchObject({ columns: ['an – judge'], rows: expect.arrayContaining([{ name: 'All', cells: [{ units: 2, agree: 1, kappa: 1 }] }]) });
    writeFileSync(file, '{"answers": 3}');
    expect(() => summarize(root, [file])).toThrow(/an\.json/);
  });
});

// ------------------------------------------------------------------ the page itself

/** As much of an element as the page uses. */
class El {
  children: (El | string)[] = [];
  listeners: Record<string, ((e: object) => void)[]> = {};
  [key: string]: unknown;
  constructor(readonly tag: string) {}
  get tagName() { return this.tag.toUpperCase(); }
  append(...c: (El | string)[]) { this.children.push(...c); }
  replaceChildren(...c: (El | string)[]) { this.children = [...c]; }
  addEventListener(type: string, f: (e: object) => void) { (this.listeners[type] ??= []).push(f); }
  dispatch(type: string, event: object = {}) { for (const f of this.listeners[type] ?? []) f({ target: this, preventDefault() {}, ...event }); }
  click() { this.dispatch('click'); }
  scrollIntoView() {}
  set textContent(text: string) { this.children = [text]; }
  get textContent(): string { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(' '); }
  all(tag: string): El[] { return this.children.flatMap((c) => (typeof c === 'string' ? [] : [...(c.tag === tag ? [c] : []), ...c.all(tag)])); }
}

/** Opens a page on a stand-in for the browser; `storage` is what an earlier visit left. */
function open(html: string, storage: Map<string, string>) {
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
  const byId = new Map<string, El>();
  const get = (id: string) => { if (!byId.has(id)) byId.set(id, new El(id)); return byId.get(id)!; };
  // Every id the script asks for has to be in the page.
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!));
  get('data').textContent = JSON.stringify(dataOf(html));
  const downloads: { name: string; body: string }[] = [];
  const document = Object.assign(new El('document'), {
    getElementById: (id: string) => { expect(ids.has(id), id).toBe(true); return get(id); },
    createElement: (tag: string) => {
      const el = new El(tag);
      if (tag === 'a') el.click = () => { downloads.push({ name: String(el.download), body: String(el.href) }); };
      return el;
    },
  });
  const localStorage = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) };
  class FakeBlob { constructor(readonly parts: string[]) {} }
  new Function('document', 'localStorage', 'URL', 'Blob', 'window', script)(document, localStorage, { createObjectURL: (b: FakeBlob) => b.parts.join(''), revokeObjectURL() {} }, FakeBlob, new El('window'));
  const verdict = (n: number) => { const radio = get('judge').all('input')[n]!; radio.checked = true; radio.dispatch('change'); };
  return { get, document, downloads, verdict };
}

describe('the page', () => {
  const pageOf = () => { const out = tmp(); return readFileSync(exportPages([run], { graders: ['an'], perCriterion: 4, seed: 's', id: 'x1', out })[0]!, 'utf8'); };

  it('shows a unit with its record, its sources and the question, levels and boundaries of its criterion', () => {
    const html = pageOf();
    const [first] = dataOf(html).units;
    const { get } = open(html, new Map());
    expect(get('record').textContent).toContain(first.record);
    expect(get('sources').textContent).toContain('text </script> <b>');
    expect(get('sources').textContent).toContain('The context of C1.');
    for (const text of [c1.criterion.question, ...Object.values(c1.criterion.levels), ...c1.criterion.boundaries]) expect(get('judge').textContent).toContain(text);
    expect(get('progress').textContent).toMatch(/0 of 10/);
  });

  it('puts what the record names first where all records share the material', () => {
    const t: Task = { ...task('C2', 0), shared: ['CONTEXT', 'requirement:L1', 'requirement:L2'], sources: { CONTEXT: 'The context.', 'requirement:L1': 'The first.', 'requirement:L2': 'The second.' }, units: [{ id: 'REL1', record: 'Relationship REL1; cites: L2', see: [] }] };
    const [file] = exportPages([{ key: 'library/run-2', tasks: [t], results: results(t) }], { graders: ['an'], perCriterion: 1, seed: 's', id: 'x2', out: tmp() });
    expect(open(readFileSync(file!, 'utf8'), new Map()).get('sources').textContent).toMatch(/The second\..*The context\..*The first\./);
  });

  it('keeps an answer in the browser, finds it again and hands all of them out as JSON', () => {
    const html = pageOf();
    const units = dataOf(html).units;
    const storage = new Map<string, string>();
    const page = open(html, storage);
    page.verdict(1);
    const [note] = page.get('judge').all('textarea');
    note!.value = 'It adds the channel.';
    note!.dispatch('input');
    page.get('next').click();
    expect(page.get('record').textContent).toContain(units[1].record);
    page.document.dispatch('keydown', { key: '3' });
    expect(page.get('progress').textContent).toMatch(/2 of 10/);

    const again = open(html, storage);
    // It opens at the first unit without an answer.
    expect(again.get('record').textContent).toContain(units[2].record);
    again.get('previous').click();
    again.get('previous').click();
    expect(again.get('judge').all('input').map((r) => Boolean(r.checked))).toEqual([false, true, false, false]);
    again.get('download').click();
    expect(again.downloads[0]!.name).toBe('human-check-an.json');
    expect(JSON.parse(again.downloads[0]!.body)).toMatchObject({
      id: 'x1', grader: 'an',
      answers: [{ run: units[0].run, criterion: units[0].criterion, unit: units[0].unit, verdict: 'partial', note: 'It adds the channel.' }, { unit: units[1].unit, verdict: 'no', note: '' }],
    });
  });

  it('does not take the keys typed into a note for verdicts', () => {
    const page = open(pageOf(), new Map());
    page.document.dispatch('keydown', { key: '1', target: page.get('judge').all('textarea')[0] });
    page.document.dispatch('keydown', { key: '1', metaKey: true });
    expect(page.get('progress').textContent).toMatch(/0 of 10/);
  });
});
