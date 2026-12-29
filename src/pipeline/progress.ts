import type { Finding } from '../contracts/finding.js';
import type { Usage } from '../llm/structured.js';
import type { RunHandle } from '../store/run-store.js';
import type { Scratch } from '../store/scratch.js';

// The progress of one run: a row per finished step, and the run's summary rewritten after every
// step so a reader (the UI) can follow the run while it goes.

export const PHASES = ['all', 'clarify', 'build'] as const;
export type Phase = (typeof PHASES)[number];

/** One line of the progress table: a step, or a step on a revision (`5-interactions@rev1`). */
export interface Row {
  step: string;
  ok: boolean;
  summary: string;
  calls: number;
  /** Findings counted by severity and rule: `warning:STEP2-NO-ACTOR=2`. */
  findings: string;
  prompt: number;
  completion: number;
  reasoning: number | null;
  ms: number;
}

export interface StepOutcome {
  step: string;
  ok: boolean;
  summary: string;
  findings: Finding[];
  /** LLM calls, their tokens and time; left out by steps that are code only. */
  llm?: { calls: number; usage: Usage; latencyMs: number };
}

export interface LoopSummary {
  stopped: string;
  revision: number;
  openIssueIds: string[];
}

const countRules = (findings: Finding[]): string => {
  const counts: Record<string, number> = {};
  for (const f of findings) counts[`${f.severity}:${f.ruleId}`] = (counts[`${f.severity}:${f.ruleId}`] ?? 0) + 1;
  return Object.entries(counts).map(([k, n]) => `${k}=${n}`).join(' ') || '-';
};

/** The line of a finished step. */
export const rowOf = ({ step, ok, summary, findings, llm }: StepOutcome): Row => ({
  step,
  ok,
  summary,
  calls: llm?.calls ?? 0,
  findings: countRules(findings),
  prompt: llm?.usage.promptTokens ?? 0,
  completion: llm?.usage.completionTokens ?? 0,
  reasoning: llm?.usage.reasoningTokens ?? null,
  ms: llm?.latencyMs ?? 0,
});

export class RunProgress {
  readonly rows: Row[] = [];
  /** How the 7 → 5-6 loop ended; set once it has. */
  loop: LoopSummary | null = null;
  private readonly findings: { step: string; findings: Finding[] }[] = [];
  private readonly startedAt = new Date().toISOString();

  constructor(
    private readonly run: RunHandle,
    private readonly scratch: Scratch,
    private readonly meta: { caseName: string; phase: Phase; useCache: boolean; reasoningEffort: string },
  ) {}

  /** The run exists and says `running` before its first step. */
  start(): Promise<void> {
    return this.writeSummary('running');
  }

  /** A step finished: its artefacts go to the store, then its row to the summary. */
  async add(outcome: StepOutcome): Promise<void> {
    this.findings.push({ step: outcome.step, findings: outcome.findings });
    await this.addRow(rowOf(outcome));
  }

  /** The 7 → 5-6 loop has ended: a reader knows at once that the diagram comes next, not another pass. */
  async endLoop(loop: LoopSummary): Promise<void> {
    this.loop = loop;
    await this.writeSummary('running');
  }

  /** A row taken over as it is, e.g. step 1's from the clarify phase of the same run. */
  async addRow(row: Row): Promise<void> {
    this.rows.push(row);
    await this.scratch.flush();
    await this.writeSummary('running');
  }

  /** Prints the table and every finding, stores the last artefacts and the final status. Returns `code`. */
  async finish(code: number): Promise<number> {
    console.table(this.rows);
    for (const { step, findings } of this.findings) {
      for (const f of findings) console.log(`  ${step} [${f.severity}] ${f.ruleId} ${f.path ?? ''}: ${f.message}`);
    }
    await this.scratch.flush();
    await this.writeSummary(code === 0 ? 'done' : 'failed');
    console.log(`run ${this.run.caseName}/${this.run.runId} stored in PostgreSQL`);
    return code;
  }

  totals(): { calls: number; ms: number; tokens: number } {
    return this.rows.reduce((t, r) => ({ calls: t.calls + r.calls, ms: t.ms + r.ms, tokens: t.tokens + r.prompt + r.completion }), { calls: 0, ms: 0, tokens: 0 });
  }

  private writeSummary(status: 'running' | 'done' | 'failed'): Promise<void> {
    return this.run.writeSummary({
      case: this.meta.caseName,
      phase: this.meta.phase,
      status,
      // Lets a reader (the UI server) tell a run still going from one whose process died.
      pid: process.pid,
      startedAt: this.startedAt,
      ...(status === 'running' ? {} : { finishedAt: new Date().toISOString() }),
      useCache: this.meta.useCache,
      reasoningEffort: this.meta.reasoningEffort,
      loop: this.loop,
      rows: this.rows,
    });
  }
}
