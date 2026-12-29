import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { checkSignup, MAX_PASSWORD, normalizeEmail } from '../core/account.js';
import { dummyHash, hashPassword, verifyPassword } from '../core/password.js';
import { publicUser, UserExistsError, type UserStore } from '../store/user-store.js';
import type { Invitation } from './invitation.js';
import { clientIp, type LoginLimiter } from './rate-limit.js';
import { endSession, sessionUser, startSession, type AppEnv } from './session.js';

// /api/auth: sign-up, sign-in with email and password, sign-out, and who is signed in
// (docs/adr/0004-accounts-and-per-user-data.md). GitHub sign-in is in github.ts.

export interface AuthDeps {
  users: UserStore;
  /** Failed sign-ins per email: 5 in 15 minutes. */
  limiter: LoginLimiter;
  /**
   * Failed sign-ins per address, with a wide limit: on a local install or behind a proxy every
   * browser shares one address, so a tight limit here would lock everyone out.
   */
  ipLimiter: LoginLimiter;
  now: () => Date;
  githubEnabled: boolean;
  invitation: Invitation;
}

const EXISTS = 'An account with this email already exists.';
const WRONG = 'Wrong email or password.';

export function authRoutes(app: Hono<AppEnv>, { users, limiter, ipLimiter, now, githubEnabled, invitation }: AuthDeps): void {
  app.get('/api/auth/providers', (c) => c.json({ password: true, github: githubEnabled, ...(invitation.needed ? { invitation: true } : {}) }));

  app.get('/api/auth/me', async (c) => {
    const user = await sessionUser(c, users, now());
    return user ? c.json({ user: publicUser(user) }) : c.json({ error: 'not signed in' }, 401);
  });

  app.post('/api/auth/signup', async (c) => {
    const body = await c.req.json().catch(() => null);
    // Before anything else: without the code nobody learns which emails have an account.
    const refused = invitation.refusal(c, body?.code);
    if (refused) return refused;
    const checked = checkSignup(body && typeof body === 'object' ? body : {});
    if (!checked.ok) return c.json({ error: checked.error, field: checked.field }, 400);
    const { email, password, name } = checked.value;
    if (await users.userByEmail(email)) return c.json({ error: EXISTS }, 409);
    try {
      const user = await users.createUser({ id: randomUUID(), email, name, passwordHash: await hashPassword(password), githubId: null, avatarUrl: null });
      await startSession(c, users, user, now());
      return c.json({ user: publicUser(user) }, 201);
    } catch (error) {
      if (error instanceof UserExistsError) return c.json({ error: EXISTS }, 409);
      throw error;
    }
  });

  app.post('/api/auth/login', async (c) => {
    const body = await c.req.json().catch(() => null);
    const email = typeof body?.email === 'string' ? normalizeEmail(body.email) : '';
    const password = typeof body?.password === 'string' ? body.password.slice(0, MAX_PASSWORD + 1) : '';
    const keys = [`email:${email}`];
    const ip = [`ip:${clientIp(c)}`];
    if (limiter.blocked(keys) || ipLimiter.blocked(ip)) return c.json({ error: 'Too many failed sign-in attempts. Try again in 15 minutes.' }, 429);
    const user = email ? await users.userByEmail(email) : null;
    // An unknown email costs one scrypt too, so the answer time does not tell which emails exist.
    const ok = await verifyPassword(password, user?.passwordHash ?? (await dummyHash())) && user?.passwordHash != null;
    if (!user || !ok) {
      limiter.fail(keys);
      ipLimiter.fail(ip);
      return c.json({ error: WRONG }, 401);
    }
    limiter.clear(keys[0]!);
    await startSession(c, users, user, now());
    return c.json({ user: publicUser(user) });
  });

  app.post('/api/auth/logout', async (c) => {
    await endSession(c, users);
    return c.json({ ok: true });
  });
}
