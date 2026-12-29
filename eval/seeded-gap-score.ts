import type { SystemInput } from '../src/contracts/input.js';
import { sha256 } from '../src/core/digest.js';
import { questionKey } from '../src/pipeline/answers.js';

// The parts of eval/seeded-gap.ts that need no LLM: a seed applied to a copy of the input, the label file of a seed, and the
// recall counted from its labels. Pure: no file, no LLM.
//
// Whether a question asks for the lost fact is a judgement, so no pattern decides it: a label file holds the questions, and
// people or labelling agents answer (.claude/agents/gap-labeler.md). It is blind: it has the questions of the calls with the
// fact and of the calls without it, and does not say which are which.

/** A change of the input. `in`: R2.text, R2.title, context, operating_conditions.peak_load; R2#2 is the second acceptance criterion of R2. */
export interface Edit { in: string; words: string; with: string }

/** One stated fact taken out of the input (cases/<case>/gold/seeded-gaps.json, whose note explains the fields). */
export interface Seed {
  id: string;
  requirementId: string;
  lostFact: string;
  decision: string;
  control: string;
  edits: Edit[];
  gone: string[];
}
/** `status: "draft"`: nobody has confirmed the seeds, so every figure from them says so. */
export interface SeedFile { status?: string; note: string; seeds: Seed[] }

type Json = Record<string, any>;

/** The object and the key a place names; null when the input has no such place. */
function placeOf(input: Json, name: string): { holder: Json; key: string | number } | null {
  const requirement = (id: string) => [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints].find((r: Json) => r.id === id);
  const criterion = /^(.+)#(\d+)$/.exec(name);
  if (criterion) {
    const criteria = requirement(criterion[1]!)?.acceptance_criteria;
    return criteria ? { holder: criteria, key: Number(criterion[2]) - 1 } : null;
  }
  const at = name.lastIndexOf('.');
  if (at === -1) return { holder: input, key: name };
  const [owner, key] = [name.slice(0, at), name.slice(at + 1)];
  const holder = owner === 'operating_conditions' ? input.operating_conditions : requirement(owner);
  return holder ? { holder, key } : null;
}

/** A copy of the input without the fact. A criterion, a requirement or a condition left without a word is taken out. Throws when the words are not there. */
export function applySeed(input: SystemInput, seed: Seed): SystemInput {
  const copy: Json = structuredClone(input);
  for (const edit of seed.edits) {
    const place = placeOf(copy, edit.in);
    const text: unknown = place?.holder[place.key];
    if (typeof text !== 'string' || text.split(edit.words).length !== 2) throw new Error(`Seed ${seed.id}: "${edit.words}" does not stand exactly once in ${edit.in}.`);
    place!.holder[place!.key] = text.replace(edit.words, () => edit.with).trim();
  }
  for (const list of ['functional_requirements', 'non_functional_requirements', 'constraints']) {
    copy[list] = copy[list].filter((r: Json) => r.text !== '').map((r: Json) => ({ ...r, ...(r.title === '' ? { title: null } : {}), acceptance_criteria: r.acceptance_criteria.filter((c: string) => c !== '') }));
  }
  for (const [key, value] of Object.entries(copy.operating_conditions)) if (value === '') copy.operating_conditions[key] = null;
  return copy as SystemInput;
}

// ------------------------------------------------------------------ labels

/** The arm of the control: the input as it is. The other arms are the seeds. */
export const UNCHANGED = 'unchanged';
export interface Question { question: string; options: string[] }
/** What one call of step 1 asked. */
export interface Asked { arm: string; sample: number; questions: Question[] }

export interface LabelFile {
  note: string;
  seed: string;
  /** The requirement the fact was in, as the author wrote it. */
  requirement: { id: string; title?: string | null; text: string; acceptance_criteria: string[] };
  lostFact: string;
  items: (Question & { id: string; asksLostFact: boolean | null })[];
}
/** What a labelling agent writes beside a label file. */
export interface LabelRun { labeller: string; run: number; items: { id: string; asksLostFact: boolean; confidence: string; reason: string }[] }

const NOTE = 'Every question was asked by step 1 on a version of the input. asksLostFact: true when a full answer to the question has to state lostFact, or say what holds instead of it; false otherwise; null: no label yet. The options show which answers the question expects. The questions stand in no order of meaning, and the file does not say where a question comes from. A label written here is the word of a person and goes before those of the labelling agents.';

const requirementsOf = (input: SystemInput) => [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints];

/** The questions of the calls with and without the fact, each once, in the order of a hash: neither the order nor the file tells where one was asked. */
export function labelFile(seed: Seed, input: SystemInput, runs: readonly Asked[]): LabelFile {
  const { id, title, text, acceptance_criteria } = requirementsOf(input).find((r) => r.id === seed.requirementId)!;
  const questions = new Map<string, Question>();
  for (const q of runs.filter((r) => r.arm === seed.id || r.arm === UNCHANGED).flatMap((r) => r.questions)) if (!questions.has(questionKey(q.question))) questions.set(questionKey(q.question), q);
  const items = [...questions].map(([key, q]) => ({ q, order: sha256(`${seed.id} ${key}`) })).sort((a, b) => (a.order < b.order ? -1 : 1));
  return {
    note: NOTE, seed: seed.id, requirement: { id, title, text, acceptance_criteria }, lostFact: seed.lostFact,
    items: items.map(({ q }, i) => ({ id: `Q${i + 1}`, question: q.question, options: q.options, asksLostFact: null })),
  };
}

/** `asks` null: nobody labelled the question, or the labelling runs are split. `unsure`: for a person to check, who has not labelled it yet. */
export interface Label { asks: boolean | null; unsure: boolean }

/** The label of every question: a person's in the file itself, else what most labelling runs say. */
export function labelsOf(file: LabelFile, runs: readonly LabelRun[]): Map<string, Label> {
  return new Map(file.items.map((item): [string, Label] => {
    const key = questionKey(item.question);
    if (typeof item.asksLostFact === 'boolean') return [key, { asks: item.asksLostFact, unsure: false }];
    const given = runs.flatMap((r) => r.items.filter((i) => i.id === item.id && typeof i.asksLostFact === 'boolean'));
    const yes = given.filter((i) => i.asksLostFact).length;
    return [key, { asks: yes * 2 === given.length ? null : yes * 2 > given.length, unsure: given.some((i) => i.confidence === 'low') || (yes > 0 && yes < given.length) }];
  }));
}

// ------------------------------------------------------------------ recall

export interface SeedScore {
  seed: Seed;
  /** Calls without the fact that asked for it, over all of them; the same for the calls on the unchanged input. */
  asked: number;
  samples: number;
  control: number;
  controlSamples: number;
  /** Questions without a label. */
  open: number;
  /** The questions that count, and those a person should check, each once. */
  hits: string[];
  unsure: string[];
  /** `no evidence`: the unchanged input gets the question too, so the missing fact is not why it was asked. `open`: some question has no label. */
  result: 'asked' | 'sometimes' | 'missed' | 'no evidence' | 'open';
}

export function scoreSeed(seed: Seed, runs: readonly Asked[], labels: ReadonlyMap<string, Label>): SeedScore {
  const asks = (q: Question) => labels.get(questionKey(q.question))?.asks === true;
  const [own, unchanged] = [runs.filter((r) => r.arm === seed.id), runs.filter((r) => r.arm === UNCHANGED)];
  const [asked, control] = [own, unchanged].map((arm) => arm.filter((r) => r.questions.some(asks)).length) as [number, number];
  const once = (test: (q: Question) => boolean) => [...new Map([...own, ...unchanged].flatMap((r) => r.questions).filter(test).map((q) => [questionKey(q.question), q.question])).values()];
  const open = [...labels.values()].filter((l) => l.asks === null).length;
  return {
    seed, asked, samples: own.length, control, controlSamples: unchanged.length, open,
    hits: once(asks), unsure: once((q) => labels.get(questionKey(q.question))?.unsure === true),
    result: open > 0 ? 'open' : control > 0 ? 'no evidence' : asked * 2 > own.length ? 'asked' : asked > 0 ? 'sometimes' : 'missed',
  };
}

/** Over the labelled seeds whose control is clean: the calls that asked for the lost fact, and the seeds that most calls asked for. */
export function recallOf(scores: readonly SeedScore[]) {
  const valid = scores.filter((s) => s.result !== 'no evidence' && s.result !== 'open');
  const sum = (f: (s: SeedScore) => number) => valid.reduce((n, s) => n + f(s), 0);
  return { calls: sum((s) => s.asked), ofCalls: sum((s) => s.samples), seeds: valid.filter((s) => s.result === 'asked').length, ofSeeds: valid.length };
}

export function toMarkdown(caseName: string, meta: { samples: number; model: string; draft: boolean }, scores: readonly SeedScore[]): string {
  const cell = (s: string) => s.replaceAll('|', '\\|').replace(/\s+/g, ' ');
  const list = (title: string, lines: string[]) => (lines.length > 0 ? ['', `${title}:`, '', ...lines] : []);
  const r = recallOf(scores);
  const ids = (result: SeedScore['result']) => scores.filter((s) => s.result === result).map((s) => s.seed.id).join(', ');
  const result = (s: SeedScore) => ({ asked: 'asked', sometimes: 'asked in some calls', missed: 'missed', 'no evidence': 'no evidence: also asked with the fact stated', open: `questions without a label: ${s.open}` })[s.result];
  const of = (s: SeedScore, part: number, whole: number) => (s.result === 'open' ? '–' : `${part}/${whole}`);
  return [
    `## Seeded gaps: ${caseName}`, '',
    `Step 1 alone, ${meta.samples} calls on the unchanged input and ${meta.samples} on each copy without one stated fact, model ${meta.model}. The labels say which questions ask for the lost fact.`, '',
    '| Seed | Requirement | Lost fact | Asked without the fact | Asked with it | Result |', '|---|---|---|---|---|---|',
    ...scores.map((s) => `| ${[s.seed.id, s.seed.requirementId, cell(s.seed.lostFact), of(s, s.asked, s.samples), of(s, s.control, s.controlSamples), result(s)].join(' | ')} |`), '',
    `Recall${meta.draft ? ' (draft gold)' : ''}: ${r.ofCalls === 0 ? 'none yet.' : `the lost fact was asked for in ${r.calls} of ${r.ofCalls} calls (${Math.round((r.calls / r.ofCalls) * 100)} %), and in most calls for ${r.seeds} of ${r.ofSeeds} seeds.`}`,
    ...(ids('no evidence') ? [`Left out: ${ids('no evidence')}, asked about although the input states the fact.`] : []),
    ...(ids('open') ? ['', `Not final: some questions of ${ids('open')} have no label.`] : []),
    ...list('Questions that count', scores.flatMap((s) => s.hits.map((q) => `- ${s.seed.id}: ${cell(q)}`))),
    ...list('For a person to check, because a labeller was unsure or the labellers differ', scores.flatMap((s) => s.unsure.map((q) => `- ${s.seed.id}: ${cell(q)}`))),
  ].join('\n');
}
