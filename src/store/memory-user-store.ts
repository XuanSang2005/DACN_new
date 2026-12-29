import { UserExistsError, type ModelUse, type NewModelUse, type NewUser, type User, type UserStore } from './user-store.js';

/** Accounts in the process: the same behaviour as PostgreSQL, for tests. */
export class MemoryUserStore implements UserStore {
  private readonly users = new Map<string, User>();
  private readonly sessions = new Map<string, { userId: string; expiresAt: number }>();
  private readonly owners = new Map<string, string>();
  private uses: ModelUse[] = [];
  private lastUse = 0;
  private readonly copy = (u: User | undefined) => (u ? { ...u } : null);

  async createUser(user: NewUser) {
    const taken = [...this.users.values()].some((u) => (user.email !== null && u.email === user.email) || (user.githubId !== null && u.githubId === user.githubId));
    if (taken || this.users.has(user.id)) throw new UserExistsError();
    const created = { ...user, createdAt: new Date().toISOString() };
    this.users.set(user.id, created);
    return { ...created };
  }
  async userById(id: string) {
    return this.copy(this.users.get(id));
  }
  async userByEmail(email: string) {
    return this.copy([...this.users.values()].find((u) => u.email === email));
  }
  async userByGithubId(githubId: string) {
    return this.copy([...this.users.values()].find((u) => u.githubId === githubId));
  }
  async linkGithub(userId: string, githubId: string, avatarUrl: string | null) {
    const user = this.users.get(userId);
    if (!user) return;
    if ([...this.users.values()].some((u) => u.id !== userId && u.githubId === githubId)) throw new UserExistsError();
    user.githubId = githubId;
    user.avatarUrl = avatarUrl ?? user.avatarUrl;
  }
  async listUsers() {
    return [...this.users.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((u) => ({ ...u }));
  }

  async createSession(tokenHash: string, userId: string, expiresAt: Date) {
    this.sessions.set(tokenHash, { userId, expiresAt: expiresAt.getTime() });
  }
  async sessionUser(tokenHash: string, now: Date) {
    const session = this.sessions.get(tokenHash);
    if (!session) return null;
    if (session.expiresAt <= now.getTime()) {
      this.sessions.delete(tokenHash);
      return null;
    }
    return this.copy(this.users.get(session.userId));
  }
  async deleteSession(tokenHash: string) {
    this.sessions.delete(tokenHash);
  }

  async caseOwners() {
    return new Map(this.owners);
  }
  async caseOwner(caseName: string) {
    return this.owners.get(caseName) ?? null;
  }
  async claimCase(caseName: string, ownerId: string) {
    if (this.owners.has(caseName)) return false;
    this.owners.set(caseName, ownerId);
    return true;
  }
  async releaseCase(caseName: string, ownerId: string) {
    if (this.owners.get(caseName) === ownerId) this.owners.delete(caseName);
  }

  async usesAfter(after: Date) {
    return this.uses.filter((u) => u.at > after).map((u) => ({ ...u }));
  }
  /** Nothing is awaited between the look and the record. */
  async recordUse(after: Date, decide: (uses: ModelUse[]) => NewModelUse | null) {
    const use = decide(this.uses.filter((u) => u.at > after).map((u) => ({ ...u })));
    if (use === null) return null;
    const recorded = { ...use, id: (this.lastUse += 1) };
    this.uses.push(recorded);
    return { ...recorded };
  }
  async removeUse(id: number) {
    this.uses = this.uses.filter((u) => u.id !== id);
  }
  async close() {}
}
