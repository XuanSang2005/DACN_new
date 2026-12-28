import pg from 'pg';
import { readEnvFile } from '../core/env.js';
import { openPool, unusable } from './pg-pool.js';
import type { Artefact, ReplyCount, RunStore, Summary } from './run-store.js';

// The run store on PostgreSQL (docs/adr/0002-runs-in-postgresql.md). Two tables: `runs`, one row per run
// with its summary and the columns a list needs, and `artefacts`, one row per file a run would
// have written. JSON is stored in a `json` column, not `jsonb`: the text is kept as written, so a
// raw LLM response and the key order of a model read back exactly as they went in.
// No migration tool: the schema is created when a store opens and is only ever added to.

export const DEFAULT_DATABASE_URL = 'postgres://localhost:5432/dacn';

const SCHEMA = `
create table if not exists runs (
  case_name   text not null,
  run_id      text not null,
  status      text,
  phase       text,
  pid         integer,
  started_at  timestamptz,
  finished_at timestamptz,
  summary     json,
  created_at  timestamptz not null default now(),
  primary key (case_name, run_id)
);
create table if not exists artefacts (
  case_name  text not null,
  run_id     text not null,
  path       text not null,
  json       json,
  text       text,
  updated_at timestamptz not null default now(),
  primary key (case_name, run_id, path),
  foreign key (case_name, run_id) references runs (case_name, run_id) on delete cascade,
  check ((json is null) <> (text is null))
);
create index if not exists runs_running on runs (status) where status = 'running';
-- The user who started the run from the UI (docs/adr/0004-accounts-and-per-user-data.md); null for a CLI run.
alter table runs add column if not exists owner_id text;
create index if not exists runs_owner on runs (owner_id, case_name);
`;

const ENSURE = 'insert into runs (case_name, run_id) values ($1, $2) on conflict do nothing';
/** By start time; a run that has recorded nothing yet, by when it was created. */
const NEWEST = 'coalesce(started_at, created_at) desc, run_id desc';
const str = (v: unknown) => (typeof v === 'string' ? v : null);
const time = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null);
/** PostgreSQL text cannot hold a NUL character; a log line with one loses it. */
const clean = (s: string) => (s.includes('\u0000') ? s.replaceAll('\u0000', '') : s);

export class PgRunStore implements RunStore {
  private constructor(private readonly pool: pg.Pool) {}

  /** Connects and makes sure the tables exist. `schema` keeps a test apart from real runs. */
  static async open(url: string, schema?: string): Promise<PgRunStore> {
    return new PgRunStore(await openPool(url, SCHEMA, schema));
  }

  async ensureRun(caseName: string, runId: string, ownerId?: string | null) {
    await this.pool.query('insert into runs (case_name, run_id, owner_id) values ($1, $2, $3) on conflict do nothing', [caseName, runId, ownerId ?? null]);
  }
  async hasRun(caseName: string, runId: string) {
    return (await this.pool.query('select 1 from runs where case_name = $1 and run_id = $2', [caseName, runId])).rowCount === 1;
  }
  async listRuns(caseName: string, ownerId?: string) {
    const res = ownerId === undefined
      ? await this.pool.query<{ run_id: string }>(`select run_id from runs where case_name = $1 order by ${NEWEST}`, [caseName])
      : await this.pool.query<{ run_id: string }>(`select run_id from runs where case_name = $1 and owner_id = $2 order by ${NEWEST}`, [caseName, ownerId]);
    return res.rows.map((r) => r.run_id);
  }
  async runOwner(caseName: string, runId: string) {
    const res = await this.pool.query<{ owner_id: string | null }>('select owner_id from runs where case_name = $1 and run_id = $2', [caseName, runId]);
    return res.rows[0]?.owner_id ?? null;
  }
  async claimUnownedRuns(ownerId: string) {
    return (await this.pool.query('update runs set owner_id = $1 where owner_id is null', [ownerId])).rowCount ?? 0;
  }
  async listRunning() {
    const res = await this.pool.query<{ case_name: string; run_id: string; summary: string }>(`select case_name, run_id, summary::text as summary from runs where status = 'running' order by case_name, run_id`);
    return res.rows.map((r) => ({ caseName: r.case_name, runId: r.run_id, summary: JSON.parse(r.summary) as Summary }));
  }
  async readSummary(caseName: string, runId: string) {
    const res = await this.pool.query<{ summary: string | null }>('select summary::text as summary from runs where case_name = $1 and run_id = $2', [caseName, runId]);
    const summary = res.rows[0]?.summary ?? null;
    return summary === null ? null : (JSON.parse(summary) as Summary);
  }
  async writeSummary(caseName: string, runId: string, summary: Summary) {
    await this.pool.query(
      `insert into runs (case_name, run_id, status, phase, pid, started_at, finished_at, summary) values ($1, $2, $3, $4, $5, $6, $7, $8::json)
       on conflict (case_name, run_id) do update set status = excluded.status, phase = excluded.phase, pid = excluded.pid,
         started_at = excluded.started_at, finished_at = excluded.finished_at, summary = excluded.summary`,
      [caseName, runId, str(summary.status), str(summary.phase), Number.isInteger(summary.pid) ? summary.pid : null, time(summary.startedAt), time(summary.finishedAt), JSON.stringify(summary)],
    );
  }
  async write(caseName: string, runId: string, artefacts: Artefact[]) {
    if (artefacts.length === 0) return this.ensureRun(caseName, runId);
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(ENSURE, [caseName, runId]);
      await client.query(
        `insert into artefacts (case_name, run_id, path, json, text)
         select $1, $2, x.path, x.json::json, x.text from unnest($3::text[], $4::text[], $5::text[]) as x(path, json, text)
         on conflict (case_name, run_id, path) do update set json = excluded.json, text = excluded.text, updated_at = now()`,
        [caseName, runId, artefacts.map((a) => a.path), artefacts.map((a) => (a.kind === 'json' ? clean(JSON.stringify(a.value ?? null)) : null)), artefacts.map((a) => (a.kind === 'text' ? clean(a.value) : null))],
      );
      await client.query('commit');
    } catch (error) {
      await client.query('rollback').catch(() => undefined); // a lost connection refuses this too: the first error is the one to report
      throw error;
    } finally {
      client.release();
    }
  }
  private static artefact(row: { path: string; json: string | null; text: string | null }): Artefact {
    return row.json !== null ? { path: row.path, kind: 'json', value: JSON.parse(row.json) } : { path: row.path, kind: 'text', value: row.text ?? '' };
  }
  async read(caseName: string, runId: string, path: string) {
    const res = await this.pool.query<{ path: string; json: string | null; text: string | null }>('select path, json::text as json, text from artefacts where case_name = $1 and run_id = $2 and path = $3', [caseName, runId, path]);
    return res.rows[0] ? PgRunStore.artefact(res.rows[0]) : null;
  }
  async has(caseName: string, runId: string, path: string) {
    return (await this.pool.query('select 1 from artefacts where case_name = $1 and run_id = $2 and path = $3', [caseName, runId, path])).rowCount === 1;
  }
  async readEnding(caseName: string, runId: string, suffix: string) {
    const res = await this.pool.query<{ path: string; json: string | null; text: string | null }>(
      `select path, json::text as json, text from artefacts where case_name = $1 and run_id = $2 and right(path, length($3)) = $3 order by path collate "C"`,
      [caseName, runId, suffix],
    );
    return res.rows.map(PgRunStore.artefact);
  }
  async countReplies(caseName: string) {
    const res = await this.pool.query<ReplyCount & { run_id: string }>(
      `select run_id, count(*)::int as stored, (count(*) filter (where json->>'cached' = 'true'))::int as reused
       from artefacts where case_name = $1 and path ~ '^[1-7]-.*/raw[.]json$' and json is not null group by run_id order by run_id`,
      [caseName],
    );
    return new Map(res.rows.map(({ run_id, stored, reused }) => [run_id, { stored, reused }]));
  }
  async appendText(caseName: string, runId: string, path: string, text: string) {
    await this.pool.query(
      `with run as (insert into runs (case_name, run_id) values ($1, $2) on conflict do nothing)
       insert into artefacts (case_name, run_id, path, text) values ($1, $2, $3, $4)
       on conflict (case_name, run_id, path) do update set text = coalesce(artefacts.text, '') || excluded.text, json = null, updated_at = now()`,
      [caseName, runId, path, clean(text)],
    );
  }
  async close() {
    await this.pool.end();
  }
}

/** DATABASE_URL from the environment, after `.env` of the working directory (variables already set win). */
export function databaseUrl(): string {
  readEnvFile();
  return process.env.DATABASE_URL?.trim() || DEFAULT_DATABASE_URL;
}

/** The store the pipeline and the server use. */
export const openRunStore = (): Promise<PgRunStore> => PgRunStore.open(databaseUrl());

/** Creates the database named in `url` when the server does not have it. Returns whether it was created. */
export async function createDatabase(url: string): Promise<boolean> {
  const target = new URL(url);
  const name = decodeURIComponent(target.pathname.slice(1));
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`Database name "${name}" must be letters, digits and "_".`);
  const admin = new URL(url);
  admin.pathname = '/postgres';
  const client = new pg.Client({ connectionString: admin.toString() });
  try {
    await client.connect();
  } catch (error) {
    throw unusable(url, error);
  }
  try {
    if ((await client.query('select 1 from pg_database where datname = $1', [name])).rowCount === 1) return false;
    await client.query(`create database "${name}"`);
    return true;
  } finally {
    await client.end();
  }
}
