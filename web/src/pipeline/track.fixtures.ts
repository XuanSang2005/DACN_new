import type { Row, RunDetail } from '../api/types';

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
