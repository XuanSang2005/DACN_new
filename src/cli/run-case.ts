import { fileURLToPath } from 'node:url';
import { PHASES, type Phase } from '../pipeline/progress.js';
import { carryOut, setAside } from '../pipeline/revise.js';
import { runCase } from '../pipeline/run.js';
import { StoreUnavailable } from '../store/pg-pool.js';
import { openRunStore } from '../store/pg-run-store.js';
import { closeRun, describeError, type RunEnd, STOPPED } from '../store/run-end.js';
import { runOf } from '../store/run-store.js';
import { Scratch } from '../store/scratch.js';

// pnpm run-case <case> [--fresh] [--phase all|clarify|build] [--run <id>] [--answers <file>]
// Runs a case through the pipeline (pipeline/run.ts) and keeps the run in PostgreSQL (DATABASE_URL).
// LLM responses are replayed from .cache/llm/ when the call is the same (model, messages, schema,
// parameters, sample); a changed input or answer is a new call. --fresh calls the LLM for every step.
// A run is built once: one that has a model is refused. A run that is stopped or crashes says so in its summary (store/run-end.ts).
// The UI server starts this same command as a child process, one phase at a time (server/jobs.ts). So it does for a comment of
// the reviewer on the model of a finished run, which it has left in the run: --phase revise --run <id> carries that one out
// (pipeline/revise.ts, docs/adr/0023). Stopped or crashed, that one leaves the run as it was.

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
  const phase = valueOf('--phase') ?? 'all';
  const revising = phase === 'revise';
  const runId = valueOf('--run') ?? new Date().toISOString().replace(/[:.]/g, '-');
  const answersFile = valueOf('--answers');
  if (!caseName || !NAME.test(caseName) || !([...PHASES, 'revise'] as string[]).includes(phase) || !NAME.test(runId)) {
    console.error(USAGE);
    return 2;
  }

  process.chdir(fileURLToPath(ROOT));
  const store = await openRunStore();
  const run = runOf(store, caseName, runId);
  const scratch = new Scratch(run);
  // What the steps wrote and nobody has stored yet. Of a comment that made no revision it is kept apart from the revision the next one makes.
  const keep = () => (revising ? setAside(run, scratch) : scratch.flush());
  // How the run ended. A comment this process has not begun on is for whoever started it to close, who then knows that no model was asked (server/jobs.ts).
  const close = async (end: RunEnd) => {
    if (revising && (await run.summary())?.pid !== process.pid) return;
    await closeRun(run, end);
  };
  // Whichever comes first: a stop, or the revision of a comment being stored, which is a matter of a moment and is not cut in two.
  let decided: 'stopped' | 'storing' | null = null;
  const onStoring = () => {
    if (decided === 'stopped') throw new Error(STOPPED);
    decided = 'storing';
  };
  // Stopped, from the UI or with Ctrl-C: keep what the step in flight has written (its request, a raw response) and say so.
  const stop = async (exitCode: number) => {
    if (decided === 'storing') return;
    decided = 'stopped';
    await keep().catch(() => undefined);
    await close({ status: 'stopped', error: STOPPED }).catch(() => undefined);
    scratch.dispose();
    process.exit(exitCode);
  };
  process.once('SIGTERM', () => void stop(143));
  process.once('SIGINT', () => void stop(130));
  try {
    const useCache = !args.includes('--fresh');
    if (revising) return await carryOut(run, scratch, { useCache, onStoring });
    // A model that was built, and what was decided on it, is never overwritten.
    if (await run.has('model.json')) {
      console.error(`Run ${caseName}/${runId} already has a model, and it stays as it is: start a new run (another --run, or none).`);
      return 1;
    }
    return await runCase({ caseName, phase: phase as Phase, useCache, root: ROOT, ...(answersFile === undefined ? {} : { answersFile }) }, run, scratch);
  } catch (error) {
    console.error(error);
    // Also after a crash: what the failing step wrote is the first thing to look at.
    await keep().catch((e: Error) => console.error(`could not store the last artefacts: ${e.message}`));
    await close({ status: 'failed', error: describeError(error) }).catch((e: Error) => console.error(`could not record how the run ended: ${e.message}`));
    return 1;
  } finally {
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
