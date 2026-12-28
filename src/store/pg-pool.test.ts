import { EventEmitter } from 'node:events';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createSchema, openPool, shownUrl, StoreUnavailable, surviveLostConnections, unusable } from './pg-pool.js';
import { databaseUrl, PgRunStore } from './pg-run-store.js';
import { PgUserStore } from './pg-user-store.js';

/** A pool whose clients record every statement as `<attempt>:<sql>`; `fail` may throw instead. */
function fakePool(fail: (sql: string, attempt: number) => Error | undefined = () => undefined) {
  const log: string[] = [];
  let attempt = -1;
  let released = 0;
  const pool = {
    connect: async () => {
      const mine = ++attempt;
      return {
        query: async (sql: string) => {
          log.push(`${mine}:${sql}`);
          const error = fail(sql, mine);
          if (error) throw error;
        },
        release: () => void released++,
      };
    },
  };
  return { pool, log, released: () => released };
}
const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' });
const LOCK = 'select pg_advisory_xact_lock($1)';

describe('createSchema', () => {
  it('runs the DDL in one transaction after taking the advisory lock', async () => {
    const { pool, log, released } = fakePool();
    await createSchema(pool, 'create t');
    expect(log).toEqual(['0:begin', `0:${LOCK}`, '0:create t', '0:commit']);
    expect(released()).toBe(1);
  });

  it('rolls back and retries once on a deadlock', async () => {
    const { pool, log, released } = fakePool((sql, attempt) => (attempt === 0 && sql === 'create t' ? deadlock : undefined));
    await createSchema(pool, 'create t');
    expect(log).toEqual(['0:begin', `0:${LOCK}`, '0:create t', '0:rollback', '1:begin', `1:${LOCK}`, '1:create t', '1:commit']);
    expect(released()).toBe(2);
  });

  it('gives up after the retry, and throws any other error at once', async () => {
    const again = fakePool((sql) => (sql === 'create t' ? deadlock : undefined));
    await expect(createSchema(again.pool, 'create t')).rejects.toBe(deadlock);
    expect(again.log.filter((l) => l.endsWith('create t'))).toHaveLength(2);
    expect(again.released()).toBe(2);

    const denied = Object.assign(new Error('permission denied'), { code: '42501' });
    const once = fakePool((sql) => (sql === 'create t' ? denied : undefined));
    await expect(createSchema(once.pool, 'create t')).rejects.toBe(denied);
    expect(once.log).toEqual(['0:begin', `0:${LOCK}`, '0:create t', '0:rollback']);
  });
});

describe('surviveLostConnections', () => {
  it('logs one line when PostgreSQL drops its connections, idle ones and one in use, and goes on', () => {
    const pool = new EventEmitter();
    const client = new EventEmitter();
    const log: string[] = [];
    surviveLostConnections(pool, (line) => log.push(line));
    pool.emit('connect', client);
    // An `error` event nobody listens to is thrown, and ends the process.
    expect(() => client.emit('error', new Error('terminated'))).not.toThrow();
    for (let i = 0; i < 4; i++) expect(() => pool.emit('error', new Error('terminating connection due to administrator command'))).not.toThrow();
    expect(log).toEqual(['PostgreSQL closed a connection (terminating connection due to administrator command); the next query opens a new one.']);
  });
});

describe('unusable', () => {
  const URL_WITH_PASSWORD = 'postgres://ba:s3cret%40x@db.example.org:5433/dacn?sslmode=require';

  it('says that PostgreSQL is not running and how to start it', () => {
    // What Node gives for a name with two addresses: no message at all.
    const refused = Object.assign(new AggregateError([new Error('connect ECONNREFUSED ::1:5432'), new Error('connect ECONNREFUSED 127.0.0.1:5432')]), { code: 'ECONNREFUSED' });
    const { message } = unusable('postgres://localhost:5432/dacn', refused);
    expect(message).toMatch(/^PostgreSQL is not running at postgres:\/\/localhost:5432\/dacn \(DATABASE_URL\)\. Start it/);
    expect(message).toContain('brew services start');
    expect(message).toContain('systemctl start postgresql');
    expect(message).not.toContain('pnpm db init');
  });

  it('tells a missing database from other trouble, and never shows the password', () => {
    const missing = unusable(URL_WITH_PASSWORD, Object.assign(new Error('database "dacn" does not exist'), { code: '3D000' }));
    expect(missing.message).toBe('PostgreSQL has no database at postgres://db.example.org:5433/dacn (DATABASE_URL). Create it with `pnpm db init`.');
    const other = unusable(URL_WITH_PASSWORD, Object.assign(new Error('password authentication failed for user "ba"'), { code: '28P01' }));
    expect(other.message).toBe('PostgreSQL cannot be used at postgres://db.example.org:5433/dacn (DATABASE_URL): password authentication failed for user "ba".');
    expect(unusable(URL_WITH_PASSWORD, new AggregateError([new Error('one'), new Error('two')])).message).toContain(': one; two.');
    for (const e of [missing, other]) expect(e).toBeInstanceOf(StoreUnavailable);
  });

  it('shows an address without its user, password and options', () => {
    expect(shownUrl(URL_WITH_PASSWORD)).toBe('postgres://db.example.org:5433/dacn');
    expect(shownUrl('not an address')).toBe('the address given');
  });

  it('is what opening a pool on a closed port throws', async () => {
    await expect(openPool('postgres://localhost:1/dacn', 'select 1')).rejects.toThrow(/^PostgreSQL is not running at postgres:\/\/localhost:1\/dacn/);
  });
});

// Against the database of DATABASE_URL, in a schema of its own; skipped when it cannot be reached.
const url = databaseUrl();
const schema = `test_pool_${process.pid}_${Date.now()}`;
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

describe.skipIf(!reachable)('openPool on PostgreSQL', () => {
  afterAll(async () => {
    await admin((c) => c.query(`drop schema if exists "${schema}" cascade`));
  });

  it('opens several stores at once on an empty schema without a deadlock', async () => {
    await admin((c) => c.query(`create schema "${schema}"`));
    const stores = await Promise.all([
      PgRunStore.open(url, schema), PgRunStore.open(url, schema), PgRunStore.open(url, schema),
      PgUserStore.open(url, schema), PgUserStore.open(url, schema),
    ]);
    try {
      const [first, second] = stores;
      await first.ensureRun('clinic', 'r1');
      expect(await second.hasRun('clinic', 'r1')).toBe(true);
    } finally {
      await Promise.all(stores.map((s) => s.close()));
    }
  });

  it('goes on after the server closed its connections: an idle one, and one in the middle of a transaction', async () => {
    const pool = await openPool(url, 'select 1');
    const terminate = (pid: number) => admin((c) => c.query('select pg_terminate_backend($1)', [pid]));
    const pidOf = async (client: { query: pg.Pool['query'] }) => (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!.pid;
    try {
      const idle = await pidOf(pool);
      const lost = new Promise((resolve) => pool.once('error', resolve));
      await terminate(idle);
      await lost;
      expect(await pidOf(pool)).not.toBe(idle);

      const client = await pool.connect();
      await client.query('begin');
      const gone = new Promise((resolve) => client.once('end', () => resolve(null)));
      await terminate(await pidOf(client as never));
      await gone;
      await expect(client.query('select 1')).rejects.toThrow();
      client.release();
      expect((await pool.query('select 1 as one')).rows).toEqual([{ one: 1 }]);
    } finally {
      await pool.end();
    }
  });
});
