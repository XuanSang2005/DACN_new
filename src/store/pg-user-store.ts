import type pg from 'pg';
import { databaseUrl } from './pg-run-store.js';
import { openPool } from './pg-pool.js';
import { UserExistsError, type ModelUse, type NewModelUse, type NewUser, type User, type UserStore } from './user-store.js';

// Accounts on PostgreSQL (docs/adr/0004-accounts-and-per-user-data.md): users, sessions (SHA-256
// of the token only), case_owners (cases created from the UI; a case without a row is an
// example every user sees) and model_uses (what the daily limits count, docs/adr/0022-invitation-code-and-daily-limits.md).
// Created when the store opens and only ever added to.

const SCHEMA = `
create table if not exists users (
  id            text primary key,
  email         text unique,
  name          text not null,
  password_hash text,
  github_id     text unique,
  avatar_url    text,
  created_at    timestamptz not null default now()
);
create table if not exists sessions (
  token_hash text primary key,
  user_id    text not null references users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists sessions_user on sessions (user_id);
create table if not exists case_owners (
  case_name  text primary key,
  owner_id   text not null references users (id),
  created_at timestamptz not null default now()
);
-- No reference to users: what a deleted account asked for still counts for the whole server.
create table if not exists model_uses (
  id        integer generated always as identity primary key,
  user_id   text not null,
  case_name text not null,
  run_id    text not null,
  kind      text not null,
  calls     integer not null,
  counted   boolean not null,
  asked_at  timestamptz not null
);
create index if not exists model_uses_asked_at on model_uses (asked_at);
`;

type Row = { id: string; email: string | null; name: string; password_hash: string | null; github_id: string | null; avatar_url: string | null; created_at: Date };
const COLUMNS = 'id, email, name, password_hash, github_id, avatar_url, created_at';
const user = (r: Row): User => ({ id: r.id, email: r.email, name: r.name, passwordHash: r.password_hash, githubId: r.github_id, avatarUrl: r.avatar_url, createdAt: r.created_at.toISOString() });
const unique = (error: unknown) => (error as { code?: string }).code === '23505';

type UseRow = { id: number; user_id: string; case_name: string; run_id: string; kind: string; calls: number; counted: boolean; asked_at: Date };
const askedAfter = async (db: Pick<pg.ClientBase, 'query'>, after: Date): Promise<ModelUse[]> => {
  const res = await db.query<UseRow>('select id, user_id, case_name, run_id, kind, calls, counted, asked_at from model_uses where asked_at > $1 order by id', [after]);
  return res.rows.map((r) => ({ id: r.id, userId: r.user_id, caseName: r.case_name, runId: r.run_id, kind: r.kind, calls: r.calls, counted: r.counted, at: r.asked_at }));
};

export class PgUserStore implements UserStore {
  private constructor(private readonly pool: pg.Pool) {}

  static async open(url: string, schema?: string): Promise<PgUserStore> {
    return new PgUserStore(await openPool(url, SCHEMA, schema));
  }

  private async one(sql: string, params: unknown[]) {
    const row = (await this.pool.query<Row>(sql, params)).rows[0];
    return row ? user(row) : null;
  }

  async createUser(u: NewUser) {
    try {
      return (await this.one(
        `insert into users (id, email, name, password_hash, github_id, avatar_url) values ($1, $2, $3, $4, $5, $6) returning ${COLUMNS}`,
        [u.id, u.email, u.name, u.passwordHash, u.githubId, u.avatarUrl],
      ))!;
    } catch (error) {
      if (unique(error)) throw new UserExistsError();
      throw error;
    }
  }
  userById(id: string) {
    return this.one(`select ${COLUMNS} from users where id = $1`, [id]);
  }
  userByEmail(email: string) {
    return this.one(`select ${COLUMNS} from users where email = $1`, [email]);
  }
  userByGithubId(githubId: string) {
    return this.one(`select ${COLUMNS} from users where github_id = $1`, [githubId]);
  }
  async linkGithub(userId: string, githubId: string, avatarUrl: string | null) {
    try {
      await this.pool.query('update users set github_id = $2, avatar_url = coalesce($3, avatar_url) where id = $1', [userId, githubId, avatarUrl]);
    } catch (error) {
      if (unique(error)) throw new UserExistsError();
      throw error;
    }
  }
  async listUsers() {
    return (await this.pool.query<Row>(`select ${COLUMNS} from users order by created_at, id`)).rows.map(user);
  }

  async createSession(tokenHash: string, userId: string, expiresAt: Date) {
    await this.pool.query('insert into sessions (token_hash, user_id, expires_at) values ($1, $2, $3)', [tokenHash, userId, expiresAt]);
  }
  async sessionUser(tokenHash: string, now: Date) {
    const res = await this.pool.query<Row & { expires_at: Date }>(
      `select ${COLUMNS.split(', ').map((c) => `u.${c}`).join(', ')}, s.expires_at from sessions s join users u on u.id = s.user_id where s.token_hash = $1`,
      [tokenHash],
    );
    const row = res.rows[0];
    if (!row) return null;
    if (row.expires_at.getTime() <= now.getTime()) {
      await this.deleteSession(tokenHash);
      return null;
    }
    return user(row);
  }
  async deleteSession(tokenHash: string) {
    await this.pool.query('delete from sessions where token_hash = $1', [tokenHash]);
  }

  async caseOwners() {
    const res = await this.pool.query<{ case_name: string; owner_id: string }>('select case_name, owner_id from case_owners');
    return new Map(res.rows.map((r) => [r.case_name, r.owner_id]));
  }
  async caseOwner(caseName: string) {
    return (await this.pool.query<{ owner_id: string }>('select owner_id from case_owners where case_name = $1', [caseName])).rows[0]?.owner_id ?? null;
  }
  async claimCase(caseName: string, ownerId: string) {
    return (await this.pool.query('insert into case_owners (case_name, owner_id) values ($1, $2) on conflict do nothing', [caseName, ownerId])).rowCount === 1;
  }
  async releaseCase(caseName: string, ownerId: string) {
    await this.pool.query('delete from case_owners where case_name = $1 and owner_id = $2', [caseName, ownerId]);
  }

  usesAfter(after: Date) {
    return askedAfter(this.pool, after);
  }
  async recordUse(after: Date, decide: (uses: ModelUse[]) => NewModelUse | null) {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      // Until the commit no other transaction records a use, so what is read here is all there is.
      await client.query('lock table model_uses in share row exclusive mode');
      const use = decide(await askedAfter(client, after));
      const recorded = use && { ...use, id: (await client.query<{ id: number }>(
        'insert into model_uses (user_id, case_name, run_id, kind, calls, counted, asked_at) values ($1, $2, $3, $4, $5, $6, $7) returning id',
        [use.userId, use.caseName, use.runId, use.kind, use.calls, use.counted, use.at],
      )).rows[0]!.id };
      await client.query('commit');
      return recorded;
    } catch (error) {
      await client.query('rollback').catch(() => undefined); // a lost connection refuses this too: the first error is the one to report
      throw error;
    } finally {
      client.release();
    }
  }
  async removeUse(id: number) {
    await this.pool.query('delete from model_uses where id = $1', [id]);
  }
  async close() {
    await this.pool.end();
  }
}

/** The account store the server and `pnpm user` use. */
export const openUserStore = (): Promise<PgUserStore> => PgUserStore.open(databaseUrl());
