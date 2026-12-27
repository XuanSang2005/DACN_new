import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { envReader } from './env.js';

let file: string;
let env: NodeJS.ProcessEnv;
let read: () => void;
const write = (...lines: string[]) => writeFileSync(file, `${lines.join('\n')}\n`);

beforeEach(() => {
  file = join(mkdtempSync(join(tmpdir(), 'env-')), '.env');
  env = {};
  read = envReader(file, env);
});

describe('.env', () => {
  it('fills in what the environment lacks; a variable set outside the file wins', () => {
    env.LLM_MODEL = 'set outside';
    write('# comment', 'LLM_MODEL=from the file', 'LLM_API_KEY="old key"', 'DATABASE_URL=postgres://a');
    read();
    expect(env).toEqual({ LLM_MODEL: 'set outside', LLM_API_KEY: 'old key', DATABASE_URL: 'postgres://a' });
  });

  it('an LLM setting edited later replaces the earlier one without a restart, unless it is set outside the file', () => {
    env.LLM_MODEL = 'set outside';
    write('LLM_API_KEY=old', 'LLM_MODEL=a');
    read();
    write('LLM_API_KEY=new', 'LLM_MODEL=b', 'LLM_TIMEOUT_MS=5');
    read();
    expect(env).toEqual({ LLM_API_KEY: 'new', LLM_MODEL: 'set outside', LLM_TIMEOUT_MS: '5' });
  });

  it('an LLM setting taken out of the file is gone; a missing file takes nothing away from the environment', () => {
    env.LLM_MODEL = 'set outside';
    write('LLM_API_KEY=old', 'LLM_REASONING_EFFORT=low');
    read();
    write('LLM_API_KEY=old');
    read();
    expect(env).toEqual({ LLM_MODEL: 'set outside', LLM_API_KEY: 'old' });
    rmSync(file);
    read();
    expect(env).toEqual({ LLM_MODEL: 'set outside' });
  });

  it('the other settings are read once: the server keeps the database it opened', () => {
    write('DATABASE_URL=postgres://a');
    read();
    write('DATABASE_URL=postgres://b');
    read();
    expect(env.DATABASE_URL).toBe('postgres://a');
  });
});
