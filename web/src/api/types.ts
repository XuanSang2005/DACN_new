// What src/server/app.ts returns about cases and runs. The server hands out what the pipeline
// stored, so screens read every field defensively. The records of the steps are in records.ts;
// runs, revisions of the model, the 4.4 review, 4.5 quantum, 4.6 style, 4.7 integration and 4.8 deployment are in types/, all
// re-exported from here.

import type { Answer, Issue } from './records';
import type { LlmReviewArtifact } from './types/review';
import type { Revision, RevisionFailed } from './types/revision';
import type { Finding, Job, Model, OpenIssue, RunBrief, RunSummary, Review } from './types/run';

export * from './records';
export * from './types/integration';
export * from './types/deployment';
export * from './types/quantum';
export * from './types/review';
export * from './types/revision';
export * from './types/run';
export * from './types/style';

/** Everything one run screen reads. */
export interface RunDetail extends RunBrief {
  summary: RunSummary | null;
  issues: Issue[];
  answers: Answer[] | null;
  model: Model | null;
  hasSvg: boolean;
  findings: { step: string; findings: Finding[] }[];
  package: { revision: number; rendered: boolean; stopped: string; openIssueIds: string[] } | null;
  /** The package's open issues in words. */
  openIssues: OpenIssue[];
  reviews: Review[];
  /** Every revision of the model; absent from an older server, whose revisions are all the pipeline's. */
  revisions?: Revision[];
  revisionFailed?: RevisionFailed | null;
  /** Advisory model output for the exact current revision; never a Human Review decision. */
  llmReview: LlmReviewArtifact | null;
  log: string;
  job: Job | null;
}
