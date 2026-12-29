import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { envReader } from '../core/env.js';
import { MemoryRunStore } from '../store/memory-run-store.js';
import { revisingSummary } from '../store/run-end.js';
import { runOf } from '../store/run-store.js';
import { createJobRunner, reasonOf, type JobRunner, type JobSpec } from './jobs.js';

// The job runner with real child processes: each test writes its own src/cli/run-case.ts into a temporary root. The children
// record nothing themselves (the store is in the memory of this process), as one that dies at once does.

const NAME = 'LLM_JOBS_TEST_KEY';
const SPEC: JobSpec = { caseName: 'clinic', runId: 'r1', phase: 'clarify', useCache: true };
let root: string;
let store: MemoryRunStore;
let jobs: JobRunner;
const script = (body: string) => writeFileSync(join(root, 'src/cli/run-case.ts'), body);
const summary = (runId = 'r1') => runOf(store, 'clinic', runId).summary();
const log = async (runId = 'r1') => ((await store.read('clinic', runId, 'console.log'))?.value as string | undefined) ?? '';
const over = () => expect.poll(() => jobs.active(), { timeout: 15_000 }).toBeNull();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'jobs-'));
  mkdirSync(join(root, 'src/cli'), { recursive: true });
  symlinkSync(join(process.cwd(), 'node_modules'), join(root, 'node_modules'));
  store = new MemoryRunStore();
  jobs = createJobRunner(root, store, () => undefined);
});
afterEach(() => {
  delete process.env[NAME];
  rmSync(root, { recursive: true, force: true });
});

it('a run started after .env was edited gets the new setting, without restarting the server', async () => {
  script(`console.log('key is', process.env.${NAME});`);
  const file = join(root, '.env');
  const readEnv = envReader(file, process.env);
  jobs = createJobRunner(root, store, readEnv);
  const run = async (runId: string, key: string) => {
    writeFileSync(file, `${NAME}=${key}\n`);
    jobs.start({ ...SPEC, runId });
    await over();
    return log(runId);
  };
  readEnv(); // the server read the file when it started
  expect(await run('r1', 'old')).toContain('key is old');
  expect(await run('r2', 'new')).toContain('key is new');
}, 40_000);

describe('how a job ended is recorded before the job is over', () => {
  it('a crash: failed, with the time and the error line, not a line of its stack', async () => {
    script(`function deep() { throw new TypeError('cannot read the input', { cause: new Error('a cause') }); }\ndeep();`);
    jobs.start(SPEC);
    await over();
    expect(await summary()).toMatchObject({
      phase: 'clarify', status: 'failed', pid: expect.any(Number), startedAt: expect.any(String), finishedAt: expect.any(String), rows: [], error: 'TypeError: cannot read the input',
    });
    expect(await log()).toContain('[exit 1]');
  }, 20_000);

  it('a build that dies at once: failed, and the questions of the clarify phase stay', async () => {
    const clarified = { case: 'clinic', phase: 'clarify', status: 'done', startedAt: '2026-01-01T00:00:00.000Z', useCache: false, rows: [{ step: '1-clarify', ok: true }] };
    await runOf(store, 'clinic', 'r1').writeSummary(clarified);
    script('this is not typescript(;');
    jobs.start({ ...SPEC, phase: 'build', useCache: false });
    await over();
    const ended = await summary();
    expect(ended).toMatchObject({ phase: 'build', status: 'failed', useCache: false, rows: clarified.rows });
    expect(ended?.error).toMatch(/Expected ";"/);
  }, 20_000);

  it('a start that run-case refuses: failed, with the line it gave as the reason', async () => {
    script(`console.log('reading the settings'); console.error('Missing required environment variable(s): LLM_API_KEY.'); process.exitCode = 1;`);
    jobs.start(SPEC);
    await over();
    expect(await summary()).toMatchObject({ phase: 'clarify', status: 'failed', rows: [], error: 'Missing required environment variable(s): LLM_API_KEY.' });
  }, 20_000);

  it('a stop: stopped, also when the process never got to record it', async () => {
    script(`console.log('up'); setInterval(() => undefined, 1000);`);
    jobs.start(SPEC);
    await expect.poll(() => log(), { timeout: 15_000 }).toContain('up');
    expect(jobs.stop()).toBe(true);
    await over();
    expect(await summary()).toMatchObject({ status: 'stopped', finishedAt: expect.any(String), error: 'The run was stopped.' });
    expect(jobs.stop()).toBe(false);
  }, 20_000);

  it('a process killed from outside: failed, with the signal', async () => {
    script(`process.kill(process.pid, 'SIGKILL');`);
    jobs.start(SPEC);
    await over();
    expect(await summary()).toMatchObject({ status: 'failed', error: 'run-case was killed (SIGKILL).' });
  }, 20_000);

  it('a program that is not there any more: the server goes on, the run is failed and the next one can start', async () => {
    const { execPath } = process;
    process.execPath = '/no/such/bin/node';
    try {
      jobs.start(SPEC);
      await over();
    } finally {
      process.execPath = execPath;
    }
    expect(await summary()).toMatchObject({ status: 'failed', pid: null, error: 'It could not be started: spawn /no/such/bin/node ENOENT' });
    script(`console.log('fine');`);
    jobs.start({ ...SPEC, runId: 'r2' });
    await over();
    expect(await log('r2')).toContain('fine');
  }, 20_000);

  it('settings that cannot be read do not keep the job open', async () => {
    let broken = true;
    jobs = createJobRunner(root, store, () => { if (broken) throw new Error('EACCES: permission denied, open .env'); });
    script(`console.log('fine');`);
    jobs.start(SPEC);
    await over();
    expect(await summary()).toMatchObject({ status: 'failed', error: 'It could not be started: EACCES: permission denied, open .env' });
    broken = false;
    jobs.start({ ...SPEC, runId: 'r2' });
    await over();
    expect(await log('r2')).toContain('fine');
  }, 20_000);

  it('a phase that never began is told to whoever started it; one that was stopped or failed later is not', async () => {
    const told: string[] = [];
    const start = (runId: string) => jobs.start({ ...SPEC, runId }, async () => void told.push(runId));
    script(`console.error('Missing required environment variable(s): LLM_API_KEY.'); process.exitCode = 1;`);
    start('refused');
    await over();
    const { execPath } = process;
    process.execPath = '/no/such/bin/node';
    try {
      start('no-program');
      await over();
    } finally {
      process.execPath = execPath;
    }
    expect(told).toEqual(['refused', 'no-program']);

    // run-case records its phase before its first step (pipeline/progress.ts); here the test does it for the child, which waits for it.
    script(`import { existsSync } from 'node:fs'; console.log('up'); setInterval(() => { if (existsSync('go')) process.exit(1); }, 20);`);
    for (const runId of ['stopped', 'failed']) {
      start(runId);
      await expect.poll(() => log(runId), { timeout: 15_000 }).toContain('up');
      await runOf(store, 'clinic', runId).writeSummary({ phase: 'clarify', status: 'running', startedAt: new Date().toISOString(), rows: [] });
      if (runId === 'stopped') jobs.stop();
      else writeFileSync(join(root, 'go'), '');
      await over();
      expect((await summary(runId))?.status).toBe(runId);
    }
    expect(told).toEqual(['refused', 'no-program']);
  }, 40_000);

  it('a store that fails does not keep the job open', async () => {
    store.writeSummary = async () => { throw new Error('PostgreSQL is away'); };
    script(`console.log('x');`);
    jobs.start(SPEC);
    await over();
  }, 20_000);

  it('nor does whoever started it, when telling them fails', async () => {
    script('process.exitCode = 1;');
    jobs.start(SPEC, async () => { throw new Error('PostgreSQL is away'); });
    await over();
    expect(await summary()).toMatchObject({ status: 'failed' });
  }, 20_000);
});

describe('a job that carries out a comment of the reviewer never costs the run (ADR 0023)', () => {
  const BUILT = { case: 'clinic', phase: 'build', status: 'done', pid: 3, startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:13:00.000Z', useCache: true, rows: [{ step: '8-render', ok: true }] };
  /** The run as the server leaves it just before it starts the job. */
  const asked = async () => {
    const run = runOf(store, 'clinic', 'r1');
    await run.writeSummary(revisingSummary(BUILT, 3, '2026-01-02T00:00:00.000Z'));
    await run.writeJson('model.json', { revision: 2 });
  };
  const REVISE: JobSpec = { ...SPEC, phase: 'revise' };
  const failed = (error: string) => ({ ...BUILT, revisionFailed: { revision: 3, error, at: expect.any(String) } });

  it('stopped, also when the process never got to record it', async () => {
    await asked();
    script(`console.log('up', process.argv.slice(2).join(' ')); setInterval(() => undefined, 1000);`);
    jobs.start(REVISE);
    await expect.poll(() => log(), { timeout: 15_000 }).toContain('up clinic --phase revise --run r1');
    expect(jobs.stop()).toBe(true);
    await over();
    expect(await summary()).toEqual(failed('It was stopped.'));
  }, 20_000);

  it('crashed, killed or never started', async () => {
    await asked();
    script(`throw new TypeError('cannot read the model');`);
    jobs.start(REVISE);
    await over();
    expect(await summary()).toEqual(failed('TypeError: cannot read the model'));

    await asked();
    script(`process.kill(process.pid, 'SIGKILL');`);
    jobs.start(REVISE);
    await over();
    expect(await summary()).toEqual(failed('run-case was killed (SIGKILL).'));

    await asked();
    jobs = createJobRunner(root, store, () => { throw new Error('EACCES: permission denied, open .env'); });
    jobs.start(REVISE);
    await over();
    expect(await summary()).toEqual(failed('It could not be started: EACCES: permission denied, open .env'));
  }, 40_000);

  it('one that never began is told to whoever started it, one that had begun is not', async () => {
    const told: string[] = [];
    const over = async (name: string) => {
      jobs.start(REVISE, async () => void told.push(name));
      await expect.poll(() => jobs.active(), { timeout: 15_000 }).toBeNull();
    };
    await asked();
    script(`throw new TypeError('cannot read the settings');`);
    await over('crashed at once');
    expect(told).toEqual(['crashed at once']);

    // run-case records its number before it asks the model anything (carryOut in pipeline/revise.ts); here the test does it for the child, which waits for it.
    await asked();
    script(`import { existsSync } from 'node:fs'; console.log('up'); setInterval(() => { if (existsSync('go')) process.exit(1); }, 20);`);
    const ended = over('failed later');
    await expect.poll(() => log(), { timeout: 15_000 }).toContain('up');
    await runOf(store, 'clinic', 'r1').writeSummary({ ...(await summary())!, pid: 7 });
    writeFileSync(join(root, 'go'), '');
    await ended;
    expect(await summary()).toEqual(failed('run-case ended without a result (exit code 1).'));
    expect(told).toEqual(['crashed at once']);
  }, 40_000);
});

describe('reasonOf', () => {
  it('takes the last line that starts with an error, never an indented one, with the rest of its message', () => {
    const stack = 'Error: the first\n    at a (x.ts:1:1)\n\nTypeError: the last\n    at b (y.ts:2:2) {\n  [cause]: Error: the cause\n      at c (z.ts:3:3)\n}\n\nNode.js v26\n';
    expect(reasonOf(stack)).toBe('TypeError: the last');
    expect(reasonOf('Error [TransformError]: Transform failed with 1 error:\n/a/run.ts:3:5: ERROR: Expected ";" but found "is"\n    at x')).toBe('Error [TransformError]: Transform failed with 1 error: /a/run.ts:3:5: ERROR: Expected ";" but found "is"');
    expect(reasonOf('LlmReviewUnavailable [Error]: no key\n    at x')).toBe('LlmReviewUnavailable [Error]: no key');
  });

  it('takes the last line when none of them is an error: run-case says in one line why it cannot start', () => {
    expect(reasonOf('(node:1) Warning: x\nThere is no case "x": cases/x/input.json does not exist.\n\n')).toBe('There is no case "x": cases/x/input.json does not exist.');
    expect(reasonOf('\n  \n')).toBeNull();
  });
});
