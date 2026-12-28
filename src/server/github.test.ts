import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { githubFromEnv } from './github.js';
import { cookieOf, testServer } from './test-kit.js';

// Sign-in with GitHub against a fake fetch: GitHub's token endpoint, /user and /user/emails.

const GITHUB = { clientId: 'client-1', clientSecret: 'secret-1' };
type Emails = { email: string; primary: boolean; verified: boolean }[];

function fakeGithub(profile: Record<string, unknown>, emails: Emails, token: Record<string, unknown> = { access_token: 'gho_1' }) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const body = url.startsWith('https://github.com/login/oauth/access_token') ? token : url === 'https://api.github.com/user' ? profile : url === 'https://api.github.com/user/emails' ? emails : null;
    return body === null ? new Response('not found', { status: 404 }) : Response.json(body);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

let server: ReturnType<typeof testServer>;
afterEach(() => rmSync(server.root, { recursive: true, force: true }));

/** Starts the flow, then comes back from GitHub with `code`; returns the callback response. */
async function signInWithGithub(state?: string) {
  const start = await server.call('/api/auth/github');
  const stateCookie = cookieOf(start, 'cms_oauth_state')!;
  const sent = new URL(start.headers.get('location')!).searchParams.get('state')!;
  return server.call(`/api/auth/github/callback?code=c0de&state=${state ?? sent}`, {}, stateCookie);
}

describe('GitHub sign-in', () => {
  it('is not offered when GITHUB_CLIENT_ID or GITHUB_CLIENT_SECRET is missing', async () => {
    server = testServer();
    const res = await server.call('/api/auth/github');
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBeTruthy();
    const back = await server.call('/api/auth/github/callback?code=x&state=y');
    expect(back.status).toBe(302);
    expect(back.headers.get('location')).toBe('/#/login?error=github');
    expect(githubFromEnv({ GITHUB_CLIENT_ID: 'a' })).toBeNull();
    expect(githubFromEnv({ GITHUB_CLIENT_ID: 'a', GITHUB_CLIENT_SECRET: ' b ' })).toEqual({ clientId: 'a', clientSecret: 'b' });
  });

  it('sends the browser to GitHub with a state kept in a short-lived httpOnly cookie', async () => {
    server = testServer(['clinic'], { github: GITHUB, appUrl: 'https://cms.example.org/' });
    const res = await server.call('/api/auth/github');
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get('location')!);
    expect(`${to.origin}${to.pathname}`).toBe('https://github.com/login/oauth/authorize');
    expect(Object.fromEntries(to.searchParams)).toEqual({ client_id: 'client-1', redirect_uri: 'https://cms.example.org/api/auth/github/callback', scope: 'read:user user:email', state: expect.any(String) });
    const line = res.headers.getSetCookie().find((l) => l.startsWith('cms_oauth_state='))!;
    expect(line).toContain(`cms_oauth_state=${to.searchParams.get('state')}`);
    expect(line).toMatch(/HttpOnly/);
    expect(line).toMatch(/Max-Age=600/);
  });

  it('creates a user on the first sign-in and finds it again by GitHub id', async () => {
    const github = fakeGithub({ id: 42, login: 'octo', name: 'Octo Cat', avatar_url: 'https://avatars.example/42' }, [
      { email: 'old@example.org', primary: false, verified: true },
      { email: 'Octo@Example.org', primary: true, verified: true },
    ]);
    server = testServer(['clinic'], { github: GITHUB, fetch: github.fetch });
    const res = await signInWithGithub();
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/#/');
    const { user } = await (await server.call('/api/auth/me', {}, cookieOf(res))).json();
    expect(user).toEqual({ id: expect.any(String), email: 'octo@example.org', name: 'Octo Cat', avatarUrl: 'https://avatars.example/42' });

    const exchange = github.calls[0]!;
    expect(exchange.url).toBe('https://github.com/login/oauth/access_token');
    expect(new Headers(exchange.init?.headers).get('accept')).toBe('application/json');
    expect(Object.fromEntries(new URLSearchParams(String(exchange.init?.body)))).toEqual({ client_id: 'client-1', client_secret: 'secret-1', code: 'c0de', redirect_uri: 'http://localhost/api/auth/github/callback' });
    expect(new Headers(github.calls[1]!.init?.headers).get('authorization')).toBe('Bearer gho_1');

    const again = await signInWithGithub();
    expect((await (await server.call('/api/auth/me', {}, cookieOf(again))).json()).user.id).toBe(user.id);
    expect(await server.users.listUsers()).toHaveLength(1);
  });

  it('does not link an account that has a password: whoever registered the address first would keep access to it', async () => {
    const github = fakeGithub({ id: 7, login: 'dev', name: null, avatar_url: null }, [{ email: 'Dev@example.org', primary: true, verified: true }]);
    server = testServer(['clinic'], { github: GITHUB, fetch: github.fetch });
    const cookie = await server.signUp('dev@example.org', 'correct horse', 'Dev'); // nobody checked that the address is theirs
    const { user } = await (await server.call('/api/auth/me', {}, cookie)).json();
    const res = await signInWithGithub();
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/#/login?error=github-email');
    expect(cookieOf(res)).toBeNull();
    expect(await server.users.userById(user.id)).toMatchObject({ githubId: null, avatarUrl: null });
    expect(await server.users.listUsers()).toHaveLength(1);
    // The password still signs in, and to that account only.
    expect((await server.call('/api/auth/login', { body: { email: 'dev@example.org', password: 'correct horse' } })).status).toBe(200);
  });

  it('links an account without a password whose email is the primary verified GitHub email', async () => {
    const github = fakeGithub({ id: 7, login: 'dev', name: null, avatar_url: null }, [{ email: 'dev@example.org', primary: true, verified: true }]);
    server = testServer(['clinic'], { github: GITHUB, fetch: github.fetch });
    await server.users.createUser({ id: 'u1', email: 'dev@example.org', name: 'Dev', passwordHash: null, githubId: null, avatarUrl: null });
    const res = await signInWithGithub();
    expect(res.headers.get('location')).toBe('/#/');
    expect((await (await server.call('/api/auth/me', {}, cookieOf(res))).json()).user).toMatchObject({ id: 'u1', name: 'Dev' });
    expect((await server.users.userById('u1'))?.githubId).toBe('7');
  });

  it('signs in to an account that was linked before, also when it has a password', async () => {
    const github = fakeGithub({ id: 7, login: 'dev' }, [{ email: 'dev@example.org', primary: true, verified: true }]);
    server = testServer(['clinic'], { github: GITHUB, fetch: github.fetch });
    await server.users.createUser({ id: 'u1', email: 'dev@example.org', name: 'Dev', passwordHash: 'scrypt$x', githubId: '7', avatarUrl: null });
    expect((await (await server.call('/api/auth/me', {}, cookieOf(await signInWithGithub()))).json()).user).toMatchObject({ id: 'u1' });
  });

  it('does not link by an unverified email: a new account without email', async () => {
    const github = fakeGithub({ id: 8, login: 'sneaky' }, [{ email: 'dev@example.org', primary: true, verified: false }]);
    server = testServer(['clinic'], { github: GITHUB, fetch: github.fetch });
    await server.signUp('dev@example.org');
    const res = await signInWithGithub();
    const { user } = await (await server.call('/api/auth/me', {}, cookieOf(res))).json();
    expect(user).toMatchObject({ email: null, name: 'sneaky' });
    expect(await server.users.listUsers()).toHaveLength(2);
  });

  it('goes back to the login screen on a state mismatch or a refused code', async () => {
    const github = fakeGithub({ id: 9, login: 'x' }, []);
    server = testServer(['clinic'], { github: GITHUB, fetch: github.fetch });
    const mismatch = await signInWithGithub('forged');
    expect(mismatch.headers.get('location')).toBe('/#/login?error=github');
    expect(cookieOf(mismatch)).toBeNull();
    expect(github.calls).toEqual([]);
    // No state cookie at all (another browser).
    expect((await server.call('/api/auth/github/callback?code=c&state=s')).headers.get('location')).toBe('/#/login?error=github');

    const refused = fakeGithub({ id: 9, login: 'x' }, [], { error: 'bad_verification_code' });
    rmSync(server.root, { recursive: true, force: true });
    server = testServer(['clinic'], { github: GITHUB, fetch: refused.fetch });
    const res = await signInWithGithub();
    expect(res.headers.get('location')).toBe('/#/login?error=github');
    expect(cookieOf(res)).toBeNull();
    expect(await server.users.listUsers()).toEqual([]);
  });
});
