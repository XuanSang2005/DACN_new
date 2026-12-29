import type { Component, Relationship } from '../records';

// Cases, runs and their progress as src/server/app.ts lists them; the run detail is in ../types.ts.

export type RunState = 'running' | 'awaiting_answers' | 'done' | 'failed' | 'interrupted';
export type Severity = 'blocking' | 'warning' | 'info';

export interface Job {
  caseName: string;
  runId: string;
  /** `revise`: another revision of a model that is there, from the reviewer's comment. */
  phase: 'clarify' | 'build' | 'revise';
  startedAt: string;
}
/** `owned` false: a shared example case, not the user's own. Absent from older servers. */
export interface CaseBrief { name: string; title: string; requirements: number; runs: number; owned?: boolean }

/** The signed-in user (/api/auth/me). */
export interface User { id: string; email: string | null; name: string; avatarUrl: string | null }
/** The ways to sign in the server offers (/api/auth/providers). `invitation`: a new account needs the invitation code; absent when it does not. */
export interface Providers { password: boolean; github: boolean; invitation?: boolean }
/** What is left of the runs of a day (/api/quota): of the user's own limit, or of the whole server's when that is nearer. */
export interface Quota {
  of: 'user' | 'server';
  limit: number;
  left: number;
  /** When the next run can start; null when it can now. */
  nextAt: string | null;
}
export interface RunBrief {
  run: string;
  state: RunState;
  phase: string;
  startedAt: string | null;
  revision: number | null;
  stopped: string | null;
  decision: 'accept' | 'reject' | null;
}

/** A run on the history screen: its list line plus when it ended, what it cost and what it produced. */
export interface RunHistory extends RunBrief {
  finishedAt: string | null;
  /** false: every LLM call was new; true: cached responses were replayed; null: not recorded. */
  useCache: boolean | null;
  /** The model step 1 called; null when the run has no step 1 request. */
  llmModel: string | null;
  cost: { calls: number; tokens: number; ms: number };
  /** Null until the run has a model. */
  result: { components: number; relationships: number; openQuestions: number; assumed: number } | null;
}

export interface Row {
  step: string;
  ok: boolean;
  summary: string;
  calls: number;
  findings: string;
  prompt: number;
  completion: number;
  reasoning: number | null;
  ms: number;
}
export interface Finding {
  ruleId: string;
  severity: Severity;
  path: string;
  message: string;
  recordId?: string;
}

export interface OpenQuestion {
  /** I1, ... from step 1, RQ1, ... from step 7 (Q1, ... in runs stored before 2026-12-27), CH1, ... from the step 6 characteristic that asks it. */
  id: string;
  requirementIds: string[];
  question: string;
  /** The recommended option the pipeline went on with, not confirmed by the Solution Architect; null or absent when nothing was assumed. */
  assumedAnswer?: string | null;
  /** Answers worded for another question that may answer this one too (src/pipeline/answers.ts). */
  possiblyAnswered?: string[];
  neededBy: string;
  componentIds: string[];
  responsibilityIds: string[];
  relationshipIds: string[];
}
/** An issue the restructure loop left open on the drawn revision (src/pipeline/open-issues.ts). */
export interface OpenIssue { id: string; kind: string; text: string; componentIds: string[] }
/** openQuestions is absent from runs made before it was written. */
export interface Model {
  revision: number;
  stopped: string;
  openIssueIds: string[];
  openQuestions?: OpenQuestion[];
  components: Component[];
  relationships: Relationship[];
}
export interface Review {
  id: string;
  revision: number;
  decision: 'accept' | 'reject';
  comment: string | null;
  reviewedAt: string;
  stopped: string;
  openIssueIds: string[];
}

/** The progress of a run, rewritten by run-case after every step. */
export interface RunSummary {
  phase?: string;
  status?: string;
  useCache?: boolean;
  /** Why the run ended without a result, in one line (src/store/run-end.ts); absent when it finished. */
  error?: string;
  rows: Row[];
  loop: { stopped: string; revision: number; openIssueIds: string[] } | null;
}
