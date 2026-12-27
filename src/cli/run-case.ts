import { fileURLToPath } from 'node:url';
import { PHASES, type Phase } from '../pipeline/progress.js';
import { runCase } from '../pipeline/run.js';
import { StoreUnavailable } from '../store/pg-pool.js';
import { openRunStore } from '../store/pg-run-store.js';
import { closeRun, describeError, STOPPED } from '../store/run-end.js';
import { runOf } from '../store/run-store.js';
import { Scratch } from '../store/scratch.js';

// pnpm run-case <case> [--fresh] [--phase all|clarify|build] [--run <id>] [--answers <file>]
// Runs a case through the pipeline (pipeline/run.ts) and keeps the run in PostgreSQL (DATABASE_URL).
// LLM responses are replayed from .cache/llm/ when the call is the same (model, messages, schema,
// parameters, sample); a changed input or answer is a new call. --fresh calls the LLM for every step.
// A run is built once: one that has a model is refused. A run that is stopped or crashes says so in its summary (store/run-end.ts).
// The UI server starts this same command as a child process, one phase at a time (server/jobs.ts).

const ROOT = new URL('../../', import.meta.url);
const NAME = /^[\w-]+$/;
const USAGE = 'Usage: pnpm run-case <case> [--fresh] [--phase all|clarify|build] [--run <id>] [--answers <file>]';

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const valueOf = (flag: string) => {
    const at = args.indexOf(flag);
    return at === -1 ? undefined : args[at + 1];
  };
  const flagValues = new Set(['--phase', '--run', '--answers'].map(valueOf));
  const caseName = args.find((a) => !a.startsWith('--') && !flagValues.has(a));
  const phase = (valueOf('--phase') ?? 'all') as Phase;
  const runId = valueOf('--run') ?? new Date().toISOString().replace(/[:.]/g, '-');
  const answersFile = valueOf('--answers');
  if (!caseName || !NAME.test(caseName) || !PHASES.includes(phase) || !NAME.test(runId)) {
    console.error(USAGE);
    return 2;
  }

  process.chdir(fileURLToPath(ROOT));
  const store = await openRunStore();
  const run = runOf(store, caseName, runId);
  const scratch = new Scratch(run);
  // Stopped, from the UI or with Ctrl-C: keep what the step in flight has written (its request, a raw response) and say so.
  const stop = async (exitCode: number) => {
    await scratch.flush().catch(() => undefined);
    await closeRun(run, { status: 'stopped', error: STOPPED }).catch(() => undefined);
    scratch.dispose();
    process.exit(exitCode);
  };
  process.once('SIGTERM', () => void stop(143));
  process.once('SIGINT', () => void stop(130));
  try {
    // A model that was built, and what was decided on it, is never overwritten.
    if (await run.has('model.json')) {
      console.error(`Run ${caseName}/${runId} already has a model, and it stays as it is: start a new run (another --run, or none).`);
      return 1;
    }
    return await runCase({ caseName, phase, useCache: !args.includes('--fresh'), root: ROOT, ...(answersFile === undefined ? {} : { answersFile }) }, run, scratch);
  } catch (error) {
    console.error(error);
    await closeRun(run, { status: 'failed', error: describeError(error) }).catch((e: Error) => console.error(`could not record how the run ended: ${e.message}`));
    return 1;
  } finally {
    // Also after a crash: what the failing step wrote is the first thing to look at.
    await scratch.flush().catch((error: Error) => console.error(`could not store the last artefacts: ${error.message}`));
    scratch.dispose();
    await store.close();
  }
}

process.exitCode = await main().catch((error: unknown) => {
  if (!(error instanceof StoreUnavailable)) throw error;
  console.error(error.message);
  return 1;
});
