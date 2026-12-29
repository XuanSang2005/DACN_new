import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { MemoryRunStore } from '../store/memory-run-store.js';
import { revisingSummary } from '../store/run-end.js';
import { runOf } from '../store/run-store.js';
import { closeDeadRuns, commandOf, isRunning, type CommandOf } from './run-process.js';

const FROM_SERVER = ['/usr/bin/node', '--import', 'tsx', 'src/cli/run-case.ts', 'clinic', '--phase', 'build', '--run', 'r1'];
const FROM_CLI = ['/usr/bin/node', '--import', 'file:///x/loader.mjs', 'src/cli/run-case.ts', 'clinic', '--fresh'];
const says = (command: string[] | null | undefined): CommandOf => async () => command;
const going = (runId = 'r1') => ({ caseName: 'clinic', runId, summary: { status: 'running', pid: 77 } });

describe('isRunning', () => {
  it('takes the process for the run only when it is run-case on that run', async () => {
    expect(await isRunning(going(), says(FROM_SERVER))).toBe(true);
    expect(await isRunning(going('r2'), says(FROM_SERVER))).toBe(false);
    // Started from the command line without --run: the case is all it names.
    expect(await isRunning(going('2026-12-27T10-00-00-000Z'), says(FROM_CLI))).toBe(true);
    expect(await isRunning({ ...going(), caseName: 'biking2' }, says(FROM_CLI))).toBe(false);
  });

  it('does not take another program that was given the same number, or no process at all', async () => {
    expect(await isRunning(going(), says(['/usr/sbin/cupsd', '-l']))).toBe(false);
    expect(await isRunning(going(), says(null))).toBe(false);
    for (const summary of [{}, { pid: null }, { pid: 0 }, { pid: -1 }, { pid: 1.5 }, { pid: '77' }]) {
      expect(await isRunning({ ...going(), summary }, says(FROM_SERVER)), JSON.stringify(summary)).toBe(false);
    }
  });

  it('keeps the run open on a system that does not say what a process is', async () => {
    expect(await isRunning(going(), says(undefined))).toBe(true);
  });
});

describe('commandOf', () => {
  it('reads the command line of a real process, whole, and null once it is gone', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)', 'src/cli/run-case.ts', 'clinic', '--phase', 'clarify', '--run', `r-${'x'.repeat(200)}`]);
    const run = { caseName: 'clinic', runId: `r-${'x'.repeat(200)}`, summary: { pid: child.pid } };
    await expect.poll(() => isRunning(run)).toBe(true);
    expect(await isRunning({ ...run, runId: 'r2' })).toBe(false);
    const gone = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await gone;
    expect(await commandOf(child.pid!)).toBeNull();
    expect(await isRunning(run)).toBe(false);
  });
});

describe('closeDeadRuns', () => {
  it('closes the runs whose process is gone and leaves the one that outlived the server open', async () => {
    const store = new MemoryRunStore();
    const write = (runId: string, summary: Record<string, unknown>) => runOf(store, 'clinic', runId).writeSummary({ startedAt: '2026-12-20T10:00:00.000Z', ...summary });
    await write('r1', { status: 'running', pid: 77 });
    await write('dead', { status: 'running', pid: 78 });
    await write('taken', { status: 'running', pid: 79 });
    await write('done', { status: 'done', pid: 78 });
    const processes: Record<number, string[]> = { 77: FROM_SERVER, 79: ['/sbin/launchd'] };
    expect(await closeDeadRuns(store, async (pid) => processes[pid] ?? null)).toEqual(['clinic/dead', 'clinic/taken']);

    expect((await store.listRunning()).map((r) => r.runId)).toEqual(['r1']);
    const dead = await runOf(store, 'clinic', 'dead').summary();
    expect(dead).toMatchObject({ status: 'stopped', error: expect.stringContaining('process is gone') });
    // Nobody saw when it ended: no time is made up, or the history would say that it took days.
    expect(dead).not.toHaveProperty('finishedAt');
    expect(await runOf(store, 'clinic', 'done').summary()).toMatchObject({ status: 'done' });
  });

  it('a run a comment was being carried out on is what it was before, and says what became of the comment (ADR 0023)', async () => {
    const store = new MemoryRunStore();
    const run = runOf(store, 'clinic', 'r1');
    const built = { phase: 'build', status: 'done', startedAt: '2026-12-20T10:00:00.000Z', rows: [] };
    await run.writeSummary({ ...revisingSummary(built, 3, '2026-12-29T09:00:00.000Z'), pid: 78 });
    await run.writeJson('model.json', { revision: 2 });
    expect(await closeDeadRuns(store, async () => null)).toEqual(['clinic/r1']);
    expect(await run.summary()).toEqual({ ...built, revisionFailed: { revision: 3, error: expect.stringContaining('process is gone'), at: '2026-12-29T09:00:00.000Z' } });
  });
});
