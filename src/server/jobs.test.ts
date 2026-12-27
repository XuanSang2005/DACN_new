import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { envReader } from '../core/env.js';
import { MemoryRunStore } from '../store/memory-run-store.js';
import { createJobRunner } from './jobs.js';

const NAME = 'LLM_JOBS_TEST_KEY';
afterEach(() => { delete process.env[NAME]; });

it('a run started after .env was edited gets the new setting, without restarting the server', async () => {
  const root = mkdtempSync(join(tmpdir(), 'jobs-'));
  mkdirSync(join(root, 'src/cli'), { recursive: true });
  symlinkSync(join(process.cwd(), 'node_modules'), join(root, 'node_modules'));
  writeFileSync(join(root, 'src/cli/run-case.ts'), `console.log('key is', process.env.${NAME});`);
  const file = join(root, '.env');
  const store = new MemoryRunStore();
  const readEnv = envReader(file, process.env);
  const jobs = createJobRunner(root, store, readEnv);
  const run = async (runId: string, key: string) => {
    writeFileSync(file, `${NAME}=${key}\n`);
    jobs.start({ caseName: 'clinic', runId, phase: 'clarify', useCache: true });
    const log = async () => (await store.read('clinic', runId, 'console.log'))?.value as string ?? '';
    await expect.poll(log, { timeout: 15_000 }).toContain('[exit 0]');
    return log();
  };
  readEnv(); // the server read the file when it started
  expect(await run('r1', 'old')).toContain('key is old');
  expect(await run('r2', 'new')).toContain('key is new');
}, 40_000);
