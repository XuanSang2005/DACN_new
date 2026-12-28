import type { EventEmitter } from 'node:events';
import pg from 'pg';

// A connection pool whose tables exist: `sql` (only `create ... if not exists` and
// `alter table ... add column if not exists`) runs when the pool opens. No migration tool
// (docs/adr/0002-runs-in-postgresql.md). `schema` keeps a test apart from real data.

/**
 * Key of the advisory lock taken around the DDL. Two processes opening a store at once (two
 * `run-case` started together) otherwise race on the catalog and one gets `deadlock detected`.
 */
export const SCHEMA_LOCK_KEY = 0x44_41_43_4e; // 'DACN'

const DEADLOCK = '40P01';
const isDeadlock = (error: unknown) => (error as { code?: string } | null)?.code === DEADLOCK;

interface SchemaClient {
  query(sql: string, params?: unknown[]): Promise<unknown>;
  release(): void;
}

/**
 * Runs `sql` in one transaction that first takes a transaction-level advisory lock, so the DDL of
 * concurrent openers runs one after the other. A deadlock with some other session is retried
 * `retries` times; any other error is thrown at once.
 */
export async function createSchema(pool: { connect(): Promise<SchemaClient> }, sql: string, retries = 1): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query('select pg_advisory_xact_lock($1)', [SCHEMA_LOCK_KEY]);
      await client.query(sql);
      await client.query('commit');
      return;
    } catch (error) {
      await client.query('rollback').catch(() => {});
      if (!isDeadlock(error) || attempt >= retries) throw error;
    } finally {
      client.release();
    }
  }
}

/** PostgreSQL cannot be used; the message says what to do about it, so a command prints it alone, without a stack. */
export class StoreUnavailable extends Error {}

/** The address of a database without the user, the password and the options in it. */
export function shownUrl(url: string): string {
  try {
    const { protocol, host, pathname } = new URL(url);
    return `${protocol}//${host}${pathname}`;
  } catch {
    return 'the address given';
  }
}

const START = 'Start it (macOS with Homebrew: `brew services start postgresql@16`; Linux: `sudo systemctl start postgresql`) and try again.';

/** Why the database at `url` cannot be used, from the error of a first connection. */
export function unusable(url: string, error: unknown): StoreUnavailable {
  const at = `at ${shownUrl(url)} (DATABASE_URL)`;
  const { code, message, errors } = error as { code?: string; message?: string; errors?: Error[] };
  // Nothing listens at the address, or the socket file of a local server is not there.
  if (code === 'ECONNREFUSED' || code === 'ENOENT') return new StoreUnavailable(`PostgreSQL is not running ${at}. ${START}`);
  if (code === '3D000') return new StoreUnavailable(`PostgreSQL has no database ${at}. Create it with \`pnpm db init\`.`);
  // A name with several addresses fails with one error per address and no message of its own.
  const reason = message || errors?.map((e) => e.message).join('; ') || code || 'no reason was given';
  return new StoreUnavailable(`PostgreSQL cannot be used ${at}: ${reason}.`);
}

/**
 * PostgreSQL closes connections when it restarts, or when a link drops. Each one is an `error` event, and one without a
 * listener ends the process. An idle connection is lost for nothing: the next query opens a new one. One in use (a
 * transaction) fails its query with the same error, which the caller sees. One line per restart, not one per connection.
 */
export function surviveLostConnections(pool: Pick<EventEmitter, 'on'>, log: (line: string) => void = console.error): void {
  let logged = -Infinity;
  pool.on('error', (error: Error) => {
    if (Date.now() - logged < 1000) return;
    logged = Date.now();
    log(`PostgreSQL closed a connection (${error.message}); the next query opens a new one.`);
  });
  // The pool listens to its idle clients only.
  pool.on('connect', (client: EventEmitter) => client.on('error', () => undefined));
}

export async function openPool(url: string, sql: string, schema?: string): Promise<pg.Pool> {
  const pool = new pg.Pool({ connectionString: url, max: 4, ...(schema ? { options: `-c search_path=${schema}` } : {}) });
  surviveLostConnections(pool);
  try {
    await createSchema(pool, sql);
  } catch (error) {
    await pool.end();
    throw unusable(url, error);
  }
  return pool;
}
