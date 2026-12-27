import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { MAX_NAME, normalizeEmail } from '../core/account.js';
import type { User, UserStore } from '../store/user-store.js';
import { isHttps, newToken, startSession, type AppEnv } from './session.js';

// Sign-in with GitHub, an OAuth App (docs/adr/0004-accounts-and-per-user-data.md). Enabled only when
// GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are set. The callback finds the user by GitHub id, else by GitHub's primary
// verified email: an account without a password is linked, one with a password never is. Nobody checked the address when that
// account was registered, so whoever registered it first would keep access to what its real owner does here. Else it creates a user.

export interface GithubConfig {
  clientId: string;
  clientSecret: string;
}

export interface GithubDeps {
  users: UserStore;
  github: GithubConfig | null;
  /** Public address of the app, e.g. https://cms.example.org; default: the request's origin. */
  appUrl?: string | undefined;
  fetch: typeof fetch;
  now: () => Date;
}

const STATE_COOKIE = 'cms_oauth_state';
const STATE_PATH = '/api/auth/github';
const AUTHORIZE = 'https://github.com/login/oauth/authorize';
const TOKEN = 'https://github.com/login/oauth/access_token';
const API = 'https://api.github.com';

/** GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET from the environment, or null when either is missing. */
export function githubFromEnv(env: NodeJS.ProcessEnv = process.env): GithubConfig | null {
  const clientId = env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = env.GITHUB_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** The email of the GitHub account belongs to an account here that has a password. */
class PasswordAccount extends Error {}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function githubRoutes(app: Hono<AppEnv>, deps: GithubDeps): void {
  const { users, github, fetch, now } = deps;
  const callbackUrl = (c: Context) => `${(deps.appUrl ?? new URL(c.req.url).origin).replace(/\/+$/, '')}${STATE_PATH}/callback`;

  app.get(STATE_PATH, (c) => {
    if (!github) return c.json({ error: 'Sign-in with GitHub is not available.' }, 404);
    const state = newToken(16);
    setCookie(c, STATE_COOKIE, state, { httpOnly: true, sameSite: 'Lax', path: STATE_PATH, secure: isHttps(c), maxAge: 600 });
    const url = new URL(AUTHORIZE);
    url.search = new URLSearchParams({ client_id: github.clientId, redirect_uri: callbackUrl(c), scope: 'read:user user:email', state }).toString();
    return c.redirect(url.toString(), 302);
  });

  app.get(`${STATE_PATH}/callback`, async (c) => {
    const expected = getCookie(c, STATE_COOKIE);
    deleteCookie(c, STATE_COOKIE, { path: STATE_PATH, secure: isHttps(c), httpOnly: true, sameSite: 'Lax' });
    const state = c.req.query('state');
    const code = c.req.query('code');
    try {
      if (!github || !expected || !state || !code || !same(state, expected)) throw new Error('bad state');
      const user = await signIn(await profileOf(github, code, callbackUrl(c)));
      await startSession(c, users, user, now());
      return c.redirect('/#/', 302);
    } catch (error) {
      console.error(`GitHub sign-in failed: ${(error as Error).message}`);
      // The sign-in page says what happened (web/src/screens/auth/messages.ts).
      return c.redirect(`/#/login?error=${error instanceof PasswordAccount ? 'github-email' : 'github'}`, 302);
    }
  });

  const getJson = async (url: string, init: RequestInit): Promise<any> => {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    return res.json();
  };

  /** Code → access token → the GitHub user and its primary verified email. */
  async function profileOf(config: GithubConfig, code: string, redirectUri: string) {
    const token = await getJson(TOKEN, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, code, redirect_uri: redirectUri }).toString(),
    });
    if (typeof token?.access_token !== 'string') throw new Error(`no access token (${typeof token?.error === 'string' ? token.error : 'no error given'})`);
    const headers = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token.access_token}`, 'User-Agent': 'component-model-studio' };
    const profile = await getJson(`${API}/user`, { headers });
    if (typeof profile?.id !== 'number' && typeof profile?.id !== 'string') throw new Error('GitHub user has no id');
    const emails: unknown = await getJson(`${API}/user/emails`, { headers }).catch(() => []);
    const primary = Array.isArray(emails) ? emails.find((e) => e?.primary === true && e?.verified === true && typeof e?.email === 'string') : undefined;
    const name = [profile.name, profile.login].find((v) => typeof v === 'string' && v.trim() !== '') as string | undefined;
    return {
      githubId: String(profile.id),
      email: primary ? normalizeEmail(primary.email) : null,
      name: (name?.trim() ?? 'GitHub user').slice(0, MAX_NAME),
      avatarUrl: typeof profile.avatar_url === 'string' ? profile.avatar_url : null,
    };
  }

  async function signIn(p: { githubId: string; email: string | null; name: string; avatarUrl: string | null }): Promise<User> {
    const known = await users.userByGithubId(p.githubId);
    if (known) return known;
    const byEmail = p.email ? await users.userByEmail(p.email) : null;
    if (byEmail) {
      if (byEmail.passwordHash !== null) throw new PasswordAccount('the account with this email has a password');
      if (byEmail.githubId !== null) throw new Error('the account with this email is linked to another GitHub account');
      await users.linkGithub(byEmail.id, p.githubId, p.avatarUrl);
      return (await users.userById(byEmail.id))!;
    }
    return users.createUser({ id: randomUUID(), email: p.email, name: p.name, passwordHash: null, githubId: p.githubId, avatarUrl: p.avatarUrl });
  }
}
