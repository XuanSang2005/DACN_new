import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { closeRun } from '../store/run-end.js';
import { runOf, type RunStore, type Summary } from '../store/run-store.js';

// Is the process a run's summary names still the one that runs it? Its number does not say: the system gives the number of a
// process that has ended to another program. Its command line does: only run-case carries a run on (cli/run-case.ts), and one
// started by the server names its run.

/** The command line of a process, by argument; null when there is no such process, undefined when this system cannot tell. */
export type CommandOf = (pid: number) => Promise<string[] | null | undefined>;

const execute = promisify(execFile);
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

export const commandOf: CommandOf = async (pid) => {
  try {
    process.kill(pid, 0); // sends nothing: only asks whether it exists (EPERM: it does, and is somebody else's)
  } catch (error) {
    if (codeOf(error) !== 'EPERM') return null;
  }
  // A container has /proc and often no `ps`.
  if (process.platform === 'linux') return (await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => null))?.split('\0').filter(Boolean) ?? null;
  try {
    // `ww`: the whole line, not as much as fits a terminal.
    return (await execute('ps', ['-ww', '-o', 'command=', '-p', String(pid)])).stdout.trim().split(/\s+/);
  } catch (error) {
    return codeOf(error) === 'ENOENT' ? undefined : null;
  }
};

export interface RunningRun {
  caseName: string;
  runId: string;
  summary: Summary;
}

/** True while the process of a run that says `running` runs it. */
export async function isRunning({ caseName, runId, summary: { pid } }: RunningRun, command: CommandOf = commandOf): Promise<boolean> {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  const args = await command(pid);
  if (args === undefined) return true;
  const at = args?.findIndex((arg) => /^run-case(\.\w+)?$/.test(basename(arg))) ?? -1;
  if (!args || at === -1) return false;
  const given = args.slice(at + 1);
  return given.includes('--run') ? given[given.indexOf('--run') + 1] === runId : given.includes(caseName);
}

/**
 * When the server starts: closes every run that says `running` but whose process is gone (killed, or the computer went down).
 * A run that outlived the server that started it stays open. Returns the runs it closed, as `<case>/<run>`.
 */
export async function closeDeadRuns(store: RunStore, command: CommandOf = commandOf): Promise<string[]> {
  const closed: string[] = [];
  for (const run of await store.listRunning()) {
    if (await isRunning(run, command)) continue;
    const error = 'Its process is gone: it was killed, or the computer or the server went down.';
    if (await closeRun(runOf(store, run.caseName, run.runId), { status: 'stopped', error, at: null })) closed.push(`${run.caseName}/${run.runId}`);
  }
  return closed;
}
