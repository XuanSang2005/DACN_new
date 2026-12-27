import { spawn, type ChildProcess } from 'node:child_process';
import { readEnvFile } from '../core/env.js';
import type { RunStore } from '../store/run-store.js';

// Runs one pipeline phase as a child process: `run-case <case> --phase <phase> --run <id>` (cli/run-case.ts).
// One job at a time: the provider account allows one request at a time (CLAUDE.md), and a
// process per phase keeps the per-process LLM call budget (LLM_MAX_CALLS) per run.
// stdout and stderr are appended to the run's console.log artefact in the run store.
// The child inherits the environment, so `.env` is read again first: a run started after an edit has the new LLM settings.

export type JobPhase = 'clarify' | 'build';

export interface JobSpec {
  caseName: string;
  runId: string;
  phase: JobPhase;
  /** False: run-case --fresh, every LLM call is new. True: cached responses are replayed. */
  useCache: boolean;
}

export interface ActiveJob extends JobSpec {
  startedAt: string;
}

export interface JobRunner {
  active(): ActiveJob | null;
  /** Throws BusyError when a job is already running. */
  start(spec: JobSpec): ActiveJob;
  /** Kills the active job; false when there is none. */
  stop(): boolean;
}

export class BusyError extends Error {
  constructor(readonly job: ActiveJob) {
    super(`A job is already running: ${job.caseName}/${job.runId} (${job.phase}).`);
  }
}

export function createJobRunner(root: string, store: RunStore, readEnv: () => void = readEnvFile): JobRunner {
  let current: { job: ActiveJob; child: ChildProcess } | null = null;

  return {
    active: () => current?.job ?? null,
    start(spec) {
      if (current) throw new BusyError(current.job);
      // Output is gathered for a moment and appended in order: one write per burst, not per chunk.
      let pending = '';
      let writing: Promise<void> = Promise.resolve();
      let timer: NodeJS.Timeout | null = null;
      const flush = () => {
        timer = null;
        const text = pending;
        pending = '';
        if (text) writing = writing.then(() => store.appendText(spec.caseName, spec.runId, 'console.log', text)).catch((error: Error) => console.error(`console.log of ${spec.caseName}/${spec.runId}: ${error.message}`));
      };
      const log = (text: string) => {
        pending += text;
        timer ??= setTimeout(flush, 400);
      };

      const args = [
        '--import', 'tsx', 'src/cli/run-case.ts', spec.caseName,
        '--phase', spec.phase, '--run', spec.runId,
        ...(spec.useCache ? [] : ['--fresh']),
      ];
      log(`\n$ run-case ${args.slice(3).join(' ')}  (${new Date().toISOString()})\n`);
      readEnv();
      const child = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout?.setEncoding('utf8').on('data', log);
      child.stderr?.setEncoding('utf8').on('data', log);
      const job: ActiveJob = { ...spec, startedAt: new Date().toISOString() };
      current = { job, child };
      child.on('close', (code, signal) => {
        log(`\n[exit ${code ?? signal}]\n`);
        if (timer) clearTimeout(timer);
        flush();
        if (current?.child === child) current = null;
      });
      return job;
    },
    stop() {
      if (!current) return false;
      current.child.kill('SIGTERM');
      return true;
    },
  };
}
