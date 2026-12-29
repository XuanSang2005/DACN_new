import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryUserStore } from './memory-user-store.js';
import { databaseUrl } from './pg-run-store.js';
import { PgUserStore } from './pg-user-store.js';
import { UserExistsError, type ModelUse, type NewModelUse, type NewUser, type UserStore } from './user-store.js';

// One contract, two account stores. The PostgreSQL half runs in a schema of its own and is
// skipped when the database of DATABASE_URL cannot be reached, as in run-store.test.ts.

const url = databaseUrl();
const schema = `test_users_${process.pid}_${Date.now()}`;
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

const person = (id: string, more: Partial<NewUser> = {}): NewUser => ({ id, email: `${id}@example.org`, name: id, passwordHash: 'scrypt$1$1$1$a$b', githubId: null, avatarUrl: null, ...more });

/** `again`: the same data as the next server opens it, after a restart or beside the first one. */
function contract(name: string, open: () => Promise<UserStore>, again: (store: UserStore) => Promise<UserStore>, close: () => Promise<void> = async () => {}) {
  describe(name, () => {
    let store: UserStore;
    let later: UserStore;
    beforeAll(async () => {
      store = await open();
      later = await again(store);
    });
    afterAll(async () => {
      await store.close();
      if (later !== store) await later.close();
      await close();
    });

    it('creates users, finds them by id, email and GitHub id, and refuses a taken email or GitHub id', async () => {
      const created = await store.createUser(person('ann'));
      expect(created).toEqual({ ...person('ann'), createdAt: expect.any(String) });
      expect(Number.isNaN(Date.parse(created.createdAt))).toBe(false);
      expect(await store.userById('ann')).toEqual(created);
      expect(await store.userByEmail('ann@example.org')).toEqual(created);
      expect(await store.userByEmail('nobody@example.org')).toBeNull();
      await expect(store.createUser(person('ann2', { email: 'ann@example.org' }))).rejects.toBeInstanceOf(UserExistsError);

      const gh = await store.createUser(person('gh', { email: null, passwordHash: null, githubId: '42', avatarUrl: 'https://a/42' }));
      expect(await store.userByGithubId('42')).toEqual(gh);
      await expect(store.createUser(person('gh2', { email: null, githubId: '42' }))).rejects.toBeInstanceOf(UserExistsError);
      // Many accounts may have no email.
      await store.createUser(person('gh3', { email: null, githubId: '43' }));
      expect((await store.listUsers()).map((u) => u.id)).toEqual(expect.arrayContaining(['ann', 'gh', 'gh3']));
    });

    it('links a GitHub account to a user, keeping the avatar when GitHub has none', async () => {
      await store.createUser(person('bob', { avatarUrl: 'https://a/bob' }));
      await store.linkGithub('bob', '77', null);
      expect(await store.userByGithubId('77')).toMatchObject({ id: 'bob', avatarUrl: 'https://a/bob' });
      await store.createUser(person('cat'));
      await expect(store.linkGithub('cat', '77', null)).rejects.toBeInstanceOf(UserExistsError);
    });

    it('finds the user of a session until it expires, then forgets the session', async () => {
      await store.createUser(person('dan'));
      const now = new Date('2026-11-29T10:00:00Z');
      await store.createSession('hash-1', 'dan', new Date('2026-12-29T10:00:00Z'));
      expect((await store.sessionUser('hash-1', now))?.id).toBe('dan');
      expect(await store.sessionUser('hash-2', now)).toBeNull();
      expect(await store.sessionUser('hash-1', new Date('2026-12-29T10:00:00Z'))).toBeNull();
      expect(await store.sessionUser('hash-1', now)).toBeNull();

      await store.createSession('hash-3', 'dan', new Date('2026-12-29T10:00:00Z'));
      await store.deleteSession('hash-3');
      expect(await store.sessionUser('hash-3', now)).toBeNull();
    });

    it('records the owner of a case once and forgets it on release by that owner only', async () => {
      await store.createUser(person('eve'));
      await store.createUser(person('fay'));
      expect(await store.caseOwner('eve-case')).toBeNull();
      expect(await store.claimCase('eve-case', 'eve')).toBe(true);
      expect(await store.claimCase('eve-case', 'fay')).toBe(false);
      expect(await store.caseOwner('eve-case')).toBe('eve');
      expect((await store.caseOwners()).get('eve-case')).toBe('eve');
      await store.releaseCase('eve-case', 'fay');
      expect(await store.caseOwner('eve-case')).toBe('eve');
      await store.releaseCase('eve-case', 'eve');
      expect(await store.caseOwner('eve-case')).toBeNull();
    });

    const asked = (runId: string, at: string, more: Partial<NewModelUse> = {}): NewModelUse => ({ userId: 'gil', caseName: 'clinic', runId, kind: 'build', calls: 0, counted: true, at: new Date(at), ...more });
    const runsAfter = async (from: UserStore, after: Date) => (await from.usesAfter(after)).map((u) => u.runId);

    it('keeps what was asked of the model, for a server that starts later too, and gives what came after a moment in the order it was asked', async () => {
      const after = new Date('2026-12-01T10:00:00Z');
      const first = asked('m1', '2026-12-01T10:00:00.001Z', { kind: 'clarify' });
      const last = asked('m3', '2026-12-02T09:00:00Z', { userId: 'hal', caseName: 'biking2', kind: 'call', calls: 3, counted: false });
      await store.recordUse(after, () => asked('m0', '2026-12-01T10:00:00Z')); // at that moment, not after it
      const recorded = await store.recordUse(after, () => first);
      const second = await store.recordUse(after, () => asked('m2', '2026-12-01T10:00:00.001Z')); // the same moment: the later one stands behind
      await store.recordUse(after, () => last);
      expect(recorded).toEqual({ ...first, id: expect.any(Number) });
      expect(await runsAfter(later, after)).toEqual(['m1', 'm2', 'm3']);
      expect(await later.usesAfter(new Date('2026-12-02T08:00:00Z'))).toEqual([{ ...last, id: expect.any(Number) }]);

      await later.removeUse(second!.id);
      await later.removeUse(second!.id);
      expect(await runsAfter(store, after)).toEqual(['m1', 'm3']);
    });

    it('shows what is there before a use is recorded, and records one of several asked for at one moment when only one may be', async () => {
      const after = new Date('2026-12-10T00:00:00Z');
      const only = (runId: string) => (uses: ModelUse[]) => (uses.length === 0 ? asked(runId, '2026-12-10T10:00:00Z') : null);
      const answers = await Promise.all([store.recordUse(after, only('n1')), later.recordUse(after, only('n2')), store.recordUse(after, only('n3')), later.recordUse(after, only('n4'))]);
      expect(answers.filter((a) => a !== null)).toHaveLength(1);
      expect(await runsAfter(store, after)).toHaveLength(1);
      // What is older than the moment asked about is not shown.
      expect(await later.recordUse(new Date('2026-12-10T10:00:00Z'), only('n5'))).toMatchObject({ runId: 'n5' });
    });

    it('records nothing when the decision itself fails, and goes on afterwards', async () => {
      const after = new Date('2026-12-20T00:00:00Z');
      await expect(store.recordUse(after, () => { throw new Error('no idea'); })).rejects.toThrow('no idea');
      expect(await store.recordUse(after, () => asked('o2', '2026-12-20T10:00:00Z'))).not.toBeNull();
      expect(await runsAfter(store, after)).toEqual(['o2']);
    });
  });
}

contract('MemoryUserStore', async () => new MemoryUserStore(), async (store) => store);

describe.skipIf(!reachable)('PostgreSQL', () => {
  contract('PgUserStore', async () => {
    await admin((c) => c.query(`create schema "${schema}"`));
    return PgUserStore.open(url, schema);
  }, () => PgUserStore.open(url, schema), async () => {
    await admin((c) => c.query(`drop schema "${schema}" cascade`));
  });
});
