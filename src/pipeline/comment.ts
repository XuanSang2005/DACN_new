import type { AnsweredClarification } from '../contracts/clarification.js';
import type { MappingRecord } from '../contracts/mapping.js';
import type { IssueRecord } from '../contracts/restructure.js';
import { buildTargetTable } from '../steps/7-restructure/contract.js';
import { collectIssues } from '../steps/7-restructure/step.js';
import { answerTo, questionKey } from './answers.js';
import type { StoredRevision } from './revision-state.js';

// What a comment of the reviewer says, read against the revision it is on (ADR 0023). The pass of step 7 sees components, operations,
// responsibilities, dependencies and requirements by id. Of everything else on the screens it would get a bare id, so what the
// comment names is said beside it. And what the Solution Architect says in a comment is an answer, for every call and every
// stage after it: to each question the comment names, else to none. Which question is meant is never guessed.

export interface ReadComment {
  /** The comment as the one issue of the pass. */
  issue: IssueRecord;
  /** The records it speaks of, for the recheck to judge again: those it names, and those behind the questions it names. */
  names: string[];
  /** What it says, always in the words of the reviewer. */
  answers: AnsweredClarification[];
}

/** Something a comment can name. */
interface Nameable {
  label: string;
  pattern: RegExp;
  /** What it is, in words; '' for what every call sees by its label. */
  what: string;
  /** How it stands on this revision: said to the pass alone, since those after it are asked how it stands now. */
  stands?: string;
  judge: string[];
  question?: Pick<AnsweredClarification, 'question' | 'requirementIds'>;
}

const quoted = (id: string) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The id on its own: not part of another one, and not followed by `but`. */
const alone = (id: string, but = '') => new RegExp(`(?<![\\w.])${quoted(id)}(?![\\w.]*\\w${but})`);
/** An acceptance criterion as the screens write it (R4 AC1, R4·AC1) and as the prompts do (R4#1). */
const CRITERION = '(?:\\s*[·.]?\\s*[Aa][Cc]\\s*|#)';

/** The targets of the mapping: `M4`, a requirement, or one of its acceptance criteria. */
function targets({ input, analysis, seen: { model, mapping } }: StoredRevision): Nameable[] {
  const table = buildTargetTable(input);
  const said = new Map(model.components.flatMap((c) => c.responsibilities.map((r) => [r.id, r.text])));
  const state = (m: MappingRecord | undefined) => {
    if (m === undefined) return 'not mapped';
    if (m.status === 'covered') return `covered by ${m.primaryResponsibilityIds.map((id) => `"${said.get(id)}"`).join(' and ')}`;
    return `${m.status.replace('_', ' ')}${m.uncovered === null ? '' : `: ${m.uncovered}`}`;
  };
  // An id the pass sees as something else too, a component C1 next to a constraint C1, does not say which one is meant.
  const others = new Set([...model.components.map((c) => c.id), ...said.keys(), ...model.relationships.map((r) => r.id), ...analysis.operations.map((o) => o.id)]);
  return table.keys.flatMap((key): Nameable[] => {
    const { requirementId, criterionIndex } = table.refs.get(key)!;
    const m = mapping.mappings.find((x) => x.target.requirementId === requirementId && x.target.criterionIndex === criterionIndex);
    const judge = m === undefined ? [] : [m.id];
    const byId: Nameable[] = m === undefined ? [] : [{ label: m.id, pattern: alone(m.id), what: `the mapping of ${key}`, stands: state(m), judge }];
    if (criterionIndex !== null) {
      const n = criterionIndex + 1;
      return [...byId, { label: `${requirementId} AC${n}`, pattern: new RegExp(`(?<![\\w.])${quoted(requirementId)}${CRITERION}${n}(?!\\d)`), what: `the acceptance criterion ${key}`, stands: state(m), judge }];
    }
    return others.has(requirementId) ? byId : [...byId, { label: requirementId, pattern: alone(requirementId, `|${CRITERION}\\d`), what: '', stands: state(m), judge }];
  });
}

/** The questions of steps 1, 6 and 7, answered or not. */
function questions({ issues, answers, openQuestions, decided, seen: { characteristics } }: StoredRevision): Nameable[] {
  const same = (a: string, b: string | null) => b !== null && questionKey(a) === questionKey(b);
  const openAs = (question: string) => openQuestions.find((q) => same(q.question, question));
  const asked = (label: string, question: string, requirementIds: string[], judge: string[] = []): Nameable => {
    const open = openAs(question);
    const answer = answerTo(question, answers.answered);
    const stands = open === undefined ? (answer === null ? undefined : `answered: ${answer}`) : `open${open.assumedAnswer === null ? '' : `, assumed: ${open.assumedAnswer}`}`;
    return { label, pattern: alone(label), what: `the question "${question}"`, ...(stands === undefined ? {} : { stands }), judge, question: { question, requirementIds } };
  };
  return [
    ...issues.map((i): Nameable => (i.question === null ? { label: i.id, pattern: alone(i.id), what: `the point "${i.summary}"`, judge: [] } : asked(i.id, i.question, i.requirementIds))),
    ...decided.questions.map((q, n) => {
      const behind = decided.settled.filter((d) => same(q.question, d.question)).map((d) => d.issueId);
      return asked(openAs(q.question)?.id ?? `RQ${n + 1}`, q.question, q.requirementIds ?? [], [...new Set([q.issueId, ...behind])]);
    }),
    ...characteristics.characteristics.map((c): Nameable => {
      const need = { label: c.id, pattern: alone(c.id), what: `the quality need "${c.name}"`, stands: `${c.quality}: ${c.goal}`, judge: [] };
      if (c.question === null) return need;
      const { what, stands, question } = asked(c.id, c.question, c.sourceRequirementIds);
      return { ...need, stands: `${need.stands} It asks ${what}${stands === undefined ? '' : `, ${stands}`}`, question: question! };
    }),
  ];
}

/** The records of steps 2, 5 and 6 and the cycles of the model. */
function records({ analysis, seen: { model, mapping, interactions, characteristics } }: StoredRevision): Nameable[] {
  const record = (label: string, what: string, more: Partial<Nameable> = {}): Nameable => ({ label, pattern: alone(label), what, judge: [label], ...more });
  const seenOnly = { judge: [] };
  return [
    ...interactions.scenarios.map((s) => record(s.id, `the scenario "${s.name}"`, { stands: `${s.status.replace('_', ' ')}: ${s.uncovered ?? s.walkthrough}` })),
    ...collectIssues(analysis, model, mapping, interactions, characteristics).filter((i) => i.source !== 'scenario' && i.source !== 'mapping').map((i) => record(i.id, `the ${i.source} "${i.text}"`)),
    ...analysis.workflows.map((w) => record(w.id, `the workflow "${w.name}"`, seenOnly)),
    ...analysis.data.map((d) => record(d.id, `the data "${d.name}"`, seenOnly)),
    ...analysis.rules.map((r) => record(r.id, `the rule "${r.text}"`, seenOnly)),
  ];
}

export function readComment({ id, base, note }: { id: string; base: number; note: string }, stored: StoredRevision): ReadComment {
  const requirements = new Set([...buildTargetTable(stored.input).refs.values()].map((r) => r.requirementId));
  // Every call sees a requirement by its id, so a record that has the same one is not what is meant.
  const known = [...targets(stored), ...records(stored), ...questions(stored)].filter((n) => n.what === '' || !requirements.has(n.label));
  const named = known.map((n) => ({ ...n, at: note.search(n.pattern) })).filter((n) => n.at !== -1).sort((a, b) => a.at - b.at);
  const inFull = named.map((n) => `${n.label}${n.what === '' ? '' : `, ${n.what}`}${n.stands === undefined ? '' : ` (${n.stands})`}`).join('; ');
  const inShort = named.filter((n) => n.what !== '').map((n) => `${n.label}, ${n.what}`).join('; ');

  const words = note.replace(/\s+/g, ' ').trim();
  const answered = new Map(named.flatMap((n) => (n.question === undefined ? [] : [[questionKey(n.question.question), { ...n.question, answer: words }]])));
  const remark = { question: `What did the Solution Architect say of revision ${base} of the component model, which may have changed since?${inShort === '' ? '' : ` The answer names ${inShort}.`}`, requirementIds: [], answer: words };
  return {
    issue: { id, source: 'reviewer', text: `${note.replace(/\s*\n\s*/g, '\n  ')}${inFull === '' ? '' : `\n  It names ${inFull}.`}` },
    names: [...new Set(named.flatMap((n) => n.judge))],
    answers: answered.size > 0 ? [...answered.values()] : [remark],
  };
}
