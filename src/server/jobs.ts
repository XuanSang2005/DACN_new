import { spawn, type ChildProcess } from 'node:child_process';
import { readEnvFile } from '../core/env.js';
import { closePhase, describeError, oneLine, STOPPED, type RunEnd } from '../store/run-end.js';
import { runOf, type RunStore } from '../store/run-store.js';

// Runs one pipeline phase as a child process: `run-case <case> --phase <phase> --run <id>` (cli/run-case.ts).
// One job at a time: the provider account allows one request at a time (CLAUDE.md), and a
// process per phase keeps the per-process LLM call budget (LLM_MAX_CALLS) per run.
// stdout and stderr are appended to the run's console.log artefact in the run store.
// A phase that finishes records its own end; when the process ends any other way, the end is recorded here before the job
// is over, so nobody reads a run that says `running` without a process (store/run-end.ts).
// The child inherits the environment, so `.env` is read again first: a run started after an edit has the new LLM settings.

/** `revise`: a comment of the reviewer on the model of a finished run (pipeline/revise.ts, ADR 0023). */
export type JobPhase = 'clarify' | 'build' | 'revise';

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
  /**
   * Throws BusyError when a job is already running. `notBegun` is called when the process ends without having recorded its phase,
   * which it does before it asks the model anything: it could not be started, or run-case refused to go on.
   */
  start(spec: JobSpec, notBegun?: () => Promise<void>): ActiveJob;
  /** Kills the active job; false when there is none. */
  stop(): boolean;
}

export class BusyError extends Error {
  constructor(readonly job: ActiveJob) {
    super(`A job is already running: ${job.caseName}/${job.runId} (${job.phase}).`);
  }
}

/** `TypeError: …`, `Error [ERR_X]: …`, `Refused [Error]: …`: how Node prints an error. */
const ERROR_LINE = /^(?:Uncaught )?(?:\w*Error(?: \[\w+\])?|\w+ \[Error\]):/;
/** How much of stderr is kept to find the reason in. */
const TAIL = 8000;

/**
 * Why a process ended, from what it wrote to stderr: the last error it printed, with the rest of its message (an indented line
 * is part of a stack, or a cause inside it). Without an error, its last line: run-case says in one why it cannot start.
 */
export function reasonOf(stderr: string): string | null {
  const lines = stderr.split('\n');
  const at = lines.map((line) => ERROR_LINE.test(line)).lastIndexOf(true);
  if (at === -1) return oneLine(lines.filter((line) => line.trim() !== '').at(-1) ?? '') || null;
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((line) => line.trim() === '' || /^\s+at /.test(line));
  return oneLine([lines[at], ...rest.slice(0, end === -1 ? rest.length : end)].join(' '));
}

const STOP_SIGNALS = new Set(['SIGTERM', 'SIGINT', 'SIGHUP']);

interface Running {
  job: ActiveJob;
  child: ChildProcess | null;
  /** The user has asked for it to stop. */
  stopping: boolean;
}

export function createJobRunner(root: string, store: RunStore, readEnv: () => void = readEnvFile): JobRunner {
  let current: Running | null = null;

  return {
    active: () => current?.job ?? null,
    start(spec, notBegun) {
      if (current) throw new BusyError(current.job);
      const name = `${spec.caseName}/${spec.runId}`;
      // Output is gathered for a moment and appended in order: one write per burst, not per chunk.
      let pending = '';
      let writing: Promise<void> = Promise.resolve();
      let timer: NodeJS.Timeout | null = null;
      const flush = () => {
        timer = null;
        const text = pending;
        pending = '';
        if (text) writing = writing.then(() => store.appendText(spec.caseName, spec.runId, 'console.log', text)).catch((error: Error) => console.error(`console.log of ${name}: ${error.message}`));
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
      const job: ActiveJob = { ...spec, startedAt: new Date().toISOString() };
      const mine: Running = { job, child: null, stopping: false };
      current = mine;

      let stderr = '';
      /** Why the process could not be started, when it could not. */
      let notStarted: string | null = null;
      const endOf = (code: number | null, signal: NodeJS.Signals | null): RunEnd => {
        if (notStarted !== null) return { status: 'failed', error: oneLine(`It could not be started: ${notStarted}`) };
        if (mine.stopping || (signal !== null && STOP_SIGNALS.has(signal))) return { status: 'stopped', error: STOPPED };
        if (signal !== null) return { status: 'failed', error: `run-case was killed (${signal}).` };
        return { status: 'failed', error: reasonOf(stderr) ?? `run-case ended without a result (exit code ${code}).` };
      };
      /** The process is over: its log is stored, then how it ended, then the next job may start. */
      const close = async (code: number | null, signal: NodeJS.Signals | null) => {
        log(`\n[exit ${notStarted === null ? code ?? signal : 'not started'}]\n`);
        if (timer) clearTimeout(timer);
        flush();
        await writing;
        const started = { phase: spec.phase, pid: mine.child?.pid ?? null, startedAt: job.startedAt, useCache: spec.useCache };
        const run = runOf(store, spec.caseName, spec.runId);
        try {
          // A comment marks its run before its process starts; the process then records its number (pipeline/revise.ts).
          const marked = spec.phase === 'revise' ? await run.summary() : null;
          await closePhase(run, started, endOf(code, signal));
          // For the other phases closePhase writes this start, but only when the process never recorded one of its own.
          const begun = spec.phase === 'revise' ? marked?.status !== 'running' || marked.pid !== null : (await run.summary())?.startedAt !== job.startedAt;
          if (notBegun && !begun) await notBegun();
        } catch (error) {
          console.error(`end of ${name} not recorded: ${describeError(error)}`);
        }
        if (current === mine) current = null;
      };

      log(`\n$ run-case ${args.slice(3).join(' ')}  (${job.startedAt})\n`);
      try {
        readEnv();
        const child = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
        mine.child = child;
        child.stdout.setEncoding('utf8').on('data', log);
        child.stderr.setEncoding('utf8').on('data', (text: string) => {
          stderr = (stderr + text).slice(-TAIL);
          log(text);
        });
        // Without a listener an error of the child ends the server. One that never started has no pid; `close` follows either way.
        child.on('error', (error) => {
          console.error(`run-case of ${name}: ${error.message}`);
          if (child.pid === undefined) notStarted = error.message;
        });
        child.on('close', (code, signal) => void close(code, signal));
      } catch (error) {
        notStarted = (error as Error).message;
        void close(null, null);
      }
      return job;
    },
    stop() {
      if (!current) return false;
      current.stopping = true;
      current.child?.kill('SIGTERM');
      return true;
    },
  };
}
