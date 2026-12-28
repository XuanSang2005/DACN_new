import { describe, expect, it } from 'vitest';
import { combine, fileProblems, normalize, quoteFound, score, section, withSection } from './judge-score.js';
import type { Task } from './judge-units.js';

const task: Task = {
  task: 'C1',
  criterion: {
    id: 'C1', name: 'Citation', question: 'Supported?', unit: 'One record.', definitions: [],
    levels: { yes: 'y', partial: 'p', no: 'n', cannot_judge: 'c' },
    issues: { adds_detail: { level: 'partial', text: '' }, not_supported: { level: 'no', text: '' }, other: { level: 'no', text: '' } },
    boundaries: [], examples: [],
  },
  rules: [],
  shared: [],
  sources: { 'requirement:L2': 'A loan lasts 14 days;  the member gets a reminder 2 days before the due date.' },
  units: [
    { id: 'U1', record: 'Responsibility U1: Remind the member.', see: ['requirement:L2'] },
    { id: 'U2', record: 'Responsibility U2: Record a fine.', see: ['requirement:L2'] },
  ],
};
const [u1] = task.units as [Task['units'][number], Task['units'][number]];
const quote = { source: 'requirement:L2', quote: 'the member gets a reminder' };
const v = (unit: string, verdict: string, extra: Record<string, unknown> = {}) => ({ unit, verdict, issue: null, evidence: [quote], note: '', confidence: 'high', ...extra });

describe('judge score', () => {
  it('finds a quote whatever its case, spacing and quote marks, in the named source or the unit', () => {
    expect(quoteFound(task, u1, 'requirement:L2', '“A loan lasts 14 days; the member gets a reminder”')).toBe(true);
    expect(quoteFound(task, u1, 'unit', 'remind the member.')).toBe(true);
    expect(quoteFound(task, u1, 'requirement:L2', 'the member gets an email')).toBe(false);
    expect(quoteFound(task, u1, 'requirement:L9', 'A loan lasts 14 days')).toBe(false);
  });

  it('normalizes a verdict and flags what does not hold', () => {
    expect(normalize(task, u1, v('U1', ' Yes ', { issue: 'adds_detail' }))).toMatchObject({ verdict: 'yes', issue: null, flags: [] });
    expect(normalize(task, u1, v('U1', 'cannot judge'))?.verdict).toBe('cannot_judge');
    expect(normalize(task, u1, v('U1', 'maybe'))).toBeNull();
    expect(normalize(task, u1, v('U1', 'partial'))?.flags).toEqual(['JUDGE-ISSUE-MISSING']);
    expect(normalize(task, u1, v('U1', 'partial', { issue: 'made_up' }))).toMatchObject({ issue: 'other', flags: ['JUDGE-ISSUE-UNKNOWN'] });
    expect(normalize(task, u1, v('U1', 'partial', { issue: 'not_supported' }))?.flags).toEqual(['JUDGE-ISSUE-LEVEL']);
    expect(normalize(task, u1, v('U1', 'partial', { issue: 'other' }))?.flags).toEqual(['JUDGE-ISSUE-OTHER']);
    expect(normalize(task, u1, v('U1', 'yes', { evidence: [] }))?.flags).toEqual(['JUDGE-NO-EVIDENCE']);
    expect(normalize(task, u1, v('U1', 'yes', { evidence: [{ source: 'requirement:L2', quote: 'a fine per day' }] }))?.flags).toEqual(['JUDGE-QUOTE-NOT-FOUND']);
    expect(normalize(task, u1, v('U1', 'no', { issue: 'not_supported', evidence: [], confidence: 'LOW' }))).toMatchObject({ flags: [], lowConfidence: true });
  });

  it('takes the majority, calls a split disputed and a unit nobody answered missing', () => {
    const no = v('U2', 'no', { issue: 'not_supported', note: 'L2 has no fines.' });
    const results = combine(task, [
      { verdicts: [v('U1', 'yes'), no] },
      { verdicts: [v('U1', 'partial', { issue: 'adds_detail' }), no] },
      { verdicts: [v('U1', 'yes'), v('U2', 'yes')] },
    ]);
    expect(results.map((r) => [r.unit, r.verdict, r.issue, r.review])).toEqual([['U1', 'yes', null, []], ['U2', 'no', 'not_supported', []]]);
    expect(results[1]!.note).toBe('L2 has no fines.');
    expect(combine(task, [{ verdicts: [v('U1', 'yes')] }, { verdicts: [v('U1', 'no', { issue: 'not_supported' })] }, null])[0]).toMatchObject({ verdict: 'disputed', review: ['no majority'] });
    expect(combine(task, [null, { verdicts: 'nothing' }])[1]).toMatchObject({ verdict: 'missing', review: ['no verdict'] });
  });

  it('sends low confidence and flagged majorities to review', () => {
    const low = (unit: string) => v(unit, 'yes', { confidence: 'low' });
    expect(combine(task, [{ verdicts: [low('U1')] }, { verdicts: [low('U1')] }, { verdicts: [v('U1', 'yes')] }])[0]!.review).toEqual(['low confidence']);
    expect(combine(task, [{ verdicts: [low('U1')] }, { verdicts: [v('U1', 'yes')] }, { verdicts: [v('U1', 'yes')] }])[0]!.review).toEqual([]);
    expect(combine(task, [{ verdicts: [low('U1')] }])[0]!.review).toEqual(['low confidence']);
    expect(combine(task, [{ verdicts: [v('U1', 'yes', { evidence: [] })] }])[0]!.review).toEqual(['JUDGE-NO-EVIDENCE']);
  });

  it('reports what a run file lacks', () => {
    expect(fileProblems(task, { verdicts: [v('U1', 'yes'), v('U9', 'yes'), v('U2', 'fine')] })).toEqual(['verdict for unknown unit U9', 'verdict of U2 is not one of yes, partial, no, cannot_judge']);
    expect(fileProblems(task, { verdicts: [v('U1', 'yes')] })).toEqual(['no verdict for U2']);
    expect(fileProblems(task, {})).toEqual(['no `verdicts` list']);
  });

  it('scores a criterion and writes its section', () => {
    const results = combine(task, [
      { verdicts: [v('U1', 'partial', { issue: 'adds_detail' }), v('U2', 'no', { issue: 'not_supported', note: 'No | fines.' })] },
      { verdicts: [v('U1', 'partial', { issue: 'adds_detail' }), v('U2', 'yes')] },
      { verdicts: [v('U1', 'partial', { issue: 'adds_detail' }), v('U2', 'no', { issue: 'not_supported' })] },
    ]);
    const s = score('C1', 'Citation', results);
    expect(s).toMatchObject({ units: 2, yes: 0, partial: 1, no: 1, score: 0.25, agreement: 0.5, issues: { adds_detail: 1, not_supported: 1 }, review: 0 });
    const md = section({ key: 'library/run-1', judgedOn: '2026-12-06', judge: 'a model', runs: 3, problems: [] }, [s], results);
    expect(md).toContain('| C1 Citation | 2 | 0 | 1 | 1 | 0 | 0 | 25 % | 50 % | 0 |');
    expect(md).toContain('| C1 | U2 | not_supported | No \\| fines. |');
    expect(md).not.toContain('To review by hand');
  });

  it('replaces the section of a run and keeps the others', () => {
    const first = withSection(null, 'a/1', '## a/1\n\nold\n');
    const both = withSection(first, 'b/2', '## b/2\n\nother\n');
    const again = withSection(both, 'a/1', '## a/1\n\nnew\n');
    expect(first.startsWith('# LLM judge results\n\n')).toBe(true);
    expect(again).toContain('## b/2\n\nother\n\n## a/1\n\nnew\n');
    expect(again).not.toContain('old');
  });
});
