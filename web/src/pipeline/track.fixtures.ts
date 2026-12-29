import type { Revision, Row, RunDetail } from '../api/types';

// Hand-written run details for the track tests: the track is built from a run's records alone.

export const row = (step: string, summary = 's', ok = true): Row => ({ step, ok, summary, calls: 1, findings: '-', prompt: 1, completion: 1, reasoning: null, ms: 1 });
export const detail = (over: Partial<RunDetail>): RunDetail => ({
  run: 'r1', state: 'done', phase: 'build', startedAt: null, revision: null, stopped: null, decision: null,
  summary: { rows: [], loop: null }, issues: [], answers: null, model: null, hasSvg: false, findings: [], package: null, openIssues: [], reviews: [], llmReview: null, log: '', job: null,
  ...over,
});
export const ISSUE = { id: 'I1', kind: 'business_gap', requirementIds: ['R1'], summary: 's', affects: 'a', question: 'q?', neededBy: 'component_modelling' };
export const built = detail({
  summary: { loop: null, rows: ['0-input', '1-clarify', '2-workflows', '3-components', '4-mapping', '5-interactions@rev0', '6-characteristics@rev0', '7-restructure@rev0', '5-interactions@rev1', '6-characteristics@rev1', '8-render'].map((s) => row(s, '3 rel, 10 scenarios')) },
  model: { revision: 1, stopped: 'no_issues', openIssueIds: [], components: [], relationships: [] },
  package: { revision: 1, rendered: true, stopped: 'no_issues', openIssueIds: [] },
  hasSvg: true,
});

/** A revision as the run detail lists it: one of the pipeline unless `over` says otherwise. */
export const revision = (n: number, over: Partial<Revision> = {}): Revision => ({
  revision: n, madeBy: 'pipeline', kind: null, actor: null, note: null, at: null, changes: [], source: n === 0 ? null : `7-restructure/rev-${n - 1}`, hasDiagram: false, ...over,
});
/** `built`, and revision 2 made from it by hand. */
export const revised = detail({
  ...built,
  summary: { loop: null, rows: [...built.summary!.rows.filter((r) => r.step !== '8-render'), row('9-review@rev2'), row('5-interactions@rev2', '4 rel, 10 scenarios'), row('6-characteristics@rev2'), row('8-render')] },
  model: { ...built.model!, revision: 2, stopped: 'reviewer' },
  package: { revision: 2, rendered: true, stopped: 'reviewer', openIssueIds: [] },
  revisions: [revision(0), revision(1, { hasDiagram: true }), revision(2, { madeBy: 'reviewer', kind: 'edits', actor: 'An', note: 'Access control stands alone', at: '2026-12-29T03:12:00.000Z', source: '9-review/revision-2', hasDiagram: true })],
});
/** The job that makes a revision from the reviewer's comment. */
export const REVISE = { caseName: 'clinic', runId: 'r1', phase: 'revise', startedAt: '2026-12-29T03:20:00.000Z' } as const;
