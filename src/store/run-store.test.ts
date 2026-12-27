import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeArtefact } from '../core/artefacts.js';
import { MemoryRunStore } from './memory-run-store.js';
import { databaseUrl, PgRunStore } from './pg-run-store.js';
import { runOf, type RunStore } from './run-store.js';
import { collectArtefacts, Scratch } from './scratch.js';

// One contract, two stores. The PostgreSQL half runs in a schema of its own inside the database
// of DATABASE_URL and is skipped when that database cannot be reached, so `pnpm test` still
// passes on a machine without PostgreSQL.

const url = databaseUrl();
const schema = `test_${process.pid}_${Date.now()}`;
const admin = async <T>(work: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 1500 });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
};
const reachable = await admin(async () => true).catch(() => false);

function contract(name: string, open: () => Promise<RunStore>, close: () => Promise<void> = async () => {}) {
  describe(name, () => {
    let store: RunStore;
    beforeAll(async () => {
      store = await open();
    });
    afterAll(async () => {
      await store.close();
      await close();
    });

    it('creates a run once and lists the runs of a case newest first', async () => {
      expect(await store.hasRun('clinic', '2026-01-01T00-00-00-000Z')).toBe(false);
      await store.ensureRun('clinic', '2026-01-01T00-00-00-000Z');
      await store.ensureRun('clinic', '2026-01-02T00-00-00-000Z');
      await store.ensureRun('clinic', '2026-01-01T00-00-00-000Z');
      await store.ensureRun('other', 'x');
      expect(await store.listRuns('clinic')).toEqual(['2026-01-02T00-00-00-000Z', '2026-01-01T00-00-00-000Z']);
      expect(await store.listRuns('nope')).toEqual([]);
      expect(await store.readSummary('clinic', '2026-01-01T00-00-00-000Z')).toBeNull();
    });

    it('lists the runs of a case by when they started, whatever they are called', async () => {
      const at = (runId: string, startedAt: string) => runOf(store, 'order', runId).writeSummary({ status: 'done', startedAt });
      await store.ensureRun('order', 'zz-first', 'u1');
      await at('zz-first', '2026-01-01T10:00:00.000Z');
      await at('aa-last', '2026-01-03T10:00:00.000Z');
      await at('mm-middle', '2026-01-02T10:00:00.000Z');
      expect(await store.listRuns('order')).toEqual(['aa-last', 'mm-middle', 'zz-first']);
      // Answered later: the run is on again, so it is the latest one.
      await at('zz-first', '2026-01-04T10:00:00.000Z');
      // Created a moment ago, nothing recorded yet.
      await store.ensureRun('order', 'bb-new', 'u1');
      expect(await store.listRuns('order')).toEqual(['bb-new', 'zz-first', 'aa-last', 'mm-middle']);
      expect(await store.listRuns('order', 'u1')).toEqual(['bb-new', 'zz-first']);
    });

    it('keeps the latest summary of a run and finds the runs that say running', async () => {
      const run = runOf(store, 'sum', 'r1');
      await run.writeSummary({ phase: 'clarify', status: 'running', pid: 42, startedAt: '2026-01-01T00:00:00.000Z', rows: [] });
      expect((await store.listRunning()).filter((r) => r.caseName === 'sum')).toEqual([{ caseName: 'sum', runId: 'r1', summary: expect.objectContaining({ pid: 42, status: 'running' }) }]);
      await run.writeSummary({ phase: 'clarify', status: 'done', rows: [{ step: '0-input', ok: true }] });
      expect(await run.summary()).toEqual({ phase: 'clarify', status: 'done', rows: [{ step: '0-input', ok: true }] });
      expect((await store.listRunning()).filter((r) => r.caseName === 'sum')).toEqual([]);
    });

    it('writes, replaces and reads artefacts by path, JSON and text apart', async () => {
      const run = runOf(store, 'art', 'r1');
      expect(await run.json('model.json')).toBeNull();
      expect(await run.json('model.json', { fallback: true })).toEqual({ fallback: true });
      await run.write([
        { path: 'model.json', kind: 'json', value: { z: 1, a: [true, null, 'ế'] } },
        { path: '0-input/output.json', kind: 'json', value: null },
        { path: 'diagram.svg', kind: 'text', value: '<svg>ế</svg>' },
      ]);
      expect(await run.exists()).toBe(true);
      expect(await run.json('model.json')).toEqual({ z: 1, a: [true, null, 'ế'] });
      expect(Object.keys((await run.json('model.json')) as object)).toEqual(['z', 'a']);
      expect(await run.has('0-input/output.json')).toBe(true);
      expect(await store.read('art', 'r1', '0-input/output.json')).toEqual({ path: '0-input/output.json', kind: 'json', value: null });
      expect(await run.text('diagram.svg')).toBe('<svg>ế</svg>');
      expect(await run.text('model.json')).toBeNull();
      expect(await run.raw('diagram.svg')).toBe('<svg>ế</svg>');
      expect(JSON.parse((await run.raw('model.json'))!)).toEqual({ z: 1, a: [true, null, 'ế'] });
      expect(await run.has('nope.json')).toBe(false);

      await run.writeJson('model.json', { revision: 2 });
      expect(await run.json('model.json')).toEqual({ revision: 2 });
      expect(await runOf(store, 'art', 'r2').json('model.json')).toBeNull();
    });

    it('finds artefacts by the end of their path, in path order', async () => {
      const run = runOf(store, 'end', 'r1');
      await run.write([
        { path: '5-interactions/rev-1/findings.json', kind: 'json', value: [1] },
        { path: '1-clarify/findings.json', kind: 'json', value: [] },
        { path: '5-interactions/rev-0/findings.json', kind: 'json', value: [0] },
        { path: '1-clarify/output.json', kind: 'json', value: {} },
      ]);
      expect((await run.ending('/findings.json')).map((a) => a.path)).toEqual(['1-clarify/findings.json', '5-interactions/rev-0/findings.json', '5-interactions/rev-1/findings.json']);
    });

    it('counts the LLM replies steps 1-7 of each run stored, and those that came from the cache', async () => {
      const reply = (path: string, extra = {}) => ({ path, kind: 'json' as const, value: { status: 200, body: '{}', ...extra } });
      await runOf(store, 'replies', 'r1').write([
        reply('1-clarify/raw.json', { cached: true }), reply('5-interactions/rev-0/scenarios/raw.json'), reply('5-interactions/rev-0/scenarios/raw.attempt-1.json'),
        reply('10-llm-review/rev-1/calls/x/iter-1/raw.json'), reply('11-quantum/rev-1/round-1/count/count/raw.json'), { path: '2-workflows/raw.json', kind: 'text', value: '{"cut short' },
      ]);
      await runOf(store, 'replies', 'r2').write([reply('1-clarify/raw.json', { cached: true })]);
      await store.ensureRun('replies', 'r3');
      expect(await store.countReplies('replies')).toEqual(new Map([['r1', { stored: 2, reused: 1 }], ['r2', { stored: 1, reused: 1 }]]));
      expect(await store.countReplies('nope')).toEqual(new Map());
    });

    it('keeps the owner a run was created with, lists runs per owner and gives unowned runs to a user', async () => {
      await store.ensureRun('own', 'r1', 'u1');
      await store.ensureRun('own', 'r2', 'u2');
      await store.ensureRun('own', 'r3');
      // Never changes the owner of a run that exists, nor does writing to it.
      await store.ensureRun('own', 'r1', 'u2');
      await runOf(store, 'own', 'r1').writeSummary({ status: 'done' });
      await runOf(store, 'own', 'r1').appendText('console.log', 'x');
      expect(await store.runOwner('own', 'r1')).toBe('u1');
      expect(await store.runOwner('own', 'r3')).toBeNull();
      expect(await store.runOwner('own', 'missing')).toBeNull();
      expect(await store.listRuns('own', 'u1')).toEqual(['r1']);
      expect(await store.listRuns('own', 'nobody')).toEqual([]);
      expect(await store.listRuns('own')).toEqual(['r3', 'r2', 'r1']);
      expect(await store.claimUnownedRuns('u3')).toBeGreaterThanOrEqual(1);
      expect(await store.runOwner('own', 'r3')).toBe('u3');
      expect(await store.runOwner('own', 'r2')).toBe('u2');
      expect(await store.claimUnownedRuns('u4')).toBe(0);
    });

    it('appends to a text artefact, creating the run and the artefact when needed', async () => {
      const run = runOf(store, 'log', 'r1');
      await run.appendText('console.log', 'one\n');
      await run.appendText('console.log', 'two\n');
      expect(await run.text('console.log')).toBe('one\ntwo\n');
      expect(await run.exists()).toBe(true);
    });
  });
}

contract('MemoryRunStore', async () => new MemoryRunStore());

describe.skipIf(!reachable)('PostgreSQL', () => {
  contract('PgRunStore', async () => {
    await admin((c) => c.query(`create schema "${schema}"`));
    return PgRunStore.open(url, schema);
  }, async () => {
    await admin((c) => c.query(`drop schema "${schema}" cascade`));
  });
});

describe('collectArtefacts', () => {
  it('reads a directory tree into artefacts with paths relative to it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dacn-art-'));
    try {
      writeArtefact(join(dir, '1-clarify'), 'output.json', { issues: [] });
      writeArtefact(join(dir, '5-interactions', 'rev-0', 'relationships'), 'raw.json', { status: 200 });
      mkdirSync(join(dir, '1-clarify'), { recursive: true });
      writeFileSync(join(dir, '1-clarify', 'attempts.jsonl'), '{"a":1}\n{"a":2}\n');
      writeFileSync(join(dir, '1-clarify', 'raw.json'), '{"cut short');
      expect(collectArtefacts(dir)).toEqual([
        { path: '1-clarify/attempts.jsonl', kind: 'text', value: '{"a":1}\n{"a":2}\n' },
        { path: '1-clarify/output.json', kind: 'json', value: { issues: [] } },
        { path: '1-clarify/raw.json', kind: 'text', value: '{"cut short' },
        { path: '5-interactions/rev-0/relationships/raw.json', kind: 'json', value: { status: 200 } },
      ]);
      expect(collectArtefacts(join(dir, '1-clarify'), '1-clarify/').map((a) => a.path)).toEqual(['1-clarify/attempts.jsonl', '1-clarify/output.json', '1-clarify/raw.json']);
      expect(collectArtefacts(join(dir, 'missing'))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Scratch', () => {
  it('stores what a step wrote under its directory, empties itself, and removes itself when disposed', async () => {
    const store = new MemoryRunStore();
    const run = runOf(store, 'clinic', 'r1');
    const scratch = new Scratch(run);
    try {
      await scratch.flush();
      expect(await run.exists()).toBe(false);
      writeArtefact(scratch.dir('2-workflows'), 'output.json', { operations: [] });
      writeArtefact(scratch.root, 'model.json', { revision: 0 });
      await scratch.flush();
      expect(await run.json('2-workflows/output.json')).toEqual({ operations: [] });
      expect(await run.json('model.json')).toEqual({ revision: 0 });
      expect(collectArtefacts(scratch.root)).toEqual([]);
      writeArtefact(scratch.dir('3-components'), 'output.json', { components: [] });
      await scratch.flush();
      expect(await run.has('3-components/output.json')).toBe(true);
    } finally {
      scratch.dispose();
    }
    expect(existsSync(scratch.root)).toBe(false);
  });
});
