import type { Finding } from './run';

// The advisory LLM review of stage 4.4 (src/pipeline/llm-review.ts), as the run detail carries it.

export interface ReviewGateIssue {
  code: string;
  level: 'hard' | 'soft';
  findingIndex: number | null;
  message: string;
}

export interface ReviewGuardFlag {
  code: string;
  severity: 'block' | 'warn' | 'info';
  message: string;
  recordIds: string[];
}

export interface ReviewInputGuard {
  flags: ReviewGuardFlag[];
  approxTokens: number;
  budgetTokens: number;
  compaction: string;
}

export interface LlmReviewIteration {
  index: number;
  status: 'PROPOSED' | 'UNAVAILABLE' | 'INVALID_OUTPUT';
  issues: ReviewGateIssue[];
  score: number | null;
  findings: number;
  attempts: number;
  latencyMs: number;
}

/** src/pipeline/llm-review.ts: an advisory loop of LLM calls, checked by code. */
export interface LlmReviewArtifact {
  schemaVersion: '1.0.0' | '1.1.0';
  status: 'PROPOSED' | 'UNAVAILABLE' | 'INVALID_OUTPUT';
  caseId: string;
  runId: string;
  revision: number;
  callId: string;
  createdAt: string;
  provenance: 'LLM_PROPOSAL' | 'NONE';
  model: string | null;
  recommendation: 'no_issue_identified' | 'revision_recommended' | 'insufficient_evidence' | null;
  summary: string | null;
  findings: {
    category: string;
    severity: 'high' | 'medium' | 'low';
    summary: string;
    rationale: string;
    affectedRecordIds: string[];
    citedSourceIds: string[];
    suggestedAction: string;
  }[];
  sourceAudit: {
    unknownSourceIds: string[];
    duplicateSourceIds: string[];
    unknownRecordIds: string[];
    droppedReferences?: { findingIndex: number; sourceIds: string[]; recordIds: string[] }[];
    entailment: 'NOT_MEASURED';
  };
  call: { attempts: number; latencyMs: number; cached: boolean; usage: Record<string, number | null> } | null;
  providerFindings: Finding[];
  /** Absent on 1.0.0 artefacts recorded before the loop existed. */
  loop?: {
    maxIterations: number;
    iterations: LlmReviewIteration[];
    selectedIteration: number | null;
    stopReason: 'converged' | 'no_progress' | 'max_iterations' | 'unavailable' | 'context_budget';
    gate: 'PASSED' | 'PASSED_WITH_WARNINGS' | 'FAILED' | 'NOT_RUN';
    remainingIssues: ReviewGateIssue[];
  };
  inputGuard?: ReviewInputGuard;
  prechecks?: { code: string; recordIds: string[]; message: string }[];
  humanDecision: null;
}
