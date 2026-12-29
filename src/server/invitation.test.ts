import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signupCodeFromEnv } from './invitation.js';
import { LoginLimiter } from './rate-limit.js';
import { cookieOf, testServer } from './test-kit.js';

// The invitation code of SIGNUP_CODE (docs/adr/0022-invitation-code-and-daily-limits.md): a new account needs it, by email and
// with GitHub; an account that exists signs in without it, and the code is in no address, cookie, answer or log.

const CODE = 'blue-Heron-41';
const GITHUB = { clientId: 'client-1', clientSecret: 'secret-1' };
const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;

let server: ReturnType<typeof testServer>;
const logged: string[] = [];
const open = (options: Parameters<typeof testServer>[1] = {}) => (server = testServer(['clinic'], { signupCode: CODE, ...options }));
beforeEach(() => {
  logged.length = 0;
  for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.map(String).join(' ')));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(server.root, { recursive: true, force: true });
  expect(logged.join('\n')).not.toContain(CODE);
});

describe('signing up by email', () => {
  const signUp = (body: Record<string, unknown>) => server.call('/api/auth/signup', { body: { email: 'ann@example.org', password: 'correct horse', ...body } });

  it('tells the sign-up page that a code is needed, not which', async () => {
    const { call } = open();
    const res = await call('/api/auth/providers');
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ password: true, github: false, invitation: true });
    expect(text).not.toContain(CODE);
  });

  it('is refused without the code or with another one, under its field, and works with it', async () => {
    const { users } = open();
    for (const code of [undefined, '', '  ', 42, null]) {
      const res = await signUp({ code });
      expect([res.status, await json(res)], String(code)).toEqual([400, { error: 'Enter the invitation code.', field: 'code' }]);
    }
    for (const code of ['blue-heron-41', `${CODE}x`, CODE.slice(1), 'x'.repeat(100_000)]) {
      const res = await signUp({ code });
      expect([res.status, await json(res)], code.slice(0, 20)).toEqual([400, { error: 'This is not the invitation code of this server.', field: 'code' }]);
      expect(cookieOf(res)).toBeNull();
    }
    expect(await users.listUsers()).toEqual([]);
    const res = await signUp({ code: ` ${CODE}\n` });
    expect(res.status).toBe(201);
    expect(cookieOf(res)).not.toBeNull();
    expect(JSON.stringify([...res.headers])).not.toContain(CODE);
  });

  it('says nothing about the accounts there are to somebody without the code', async () => {
    const { signUp: account } = open();
    await account('ann@example.org');
    expect(await json(signUp({ code: 'guess' }))).toMatchObject({ field: 'code' });
    expect((await signUp({ code: CODE })).status).toBe(409);
    // The other fields are looked at once the code is right.
    expect(await json(signUp({ email: 'x', code: 'guess' }))).toMatchObject({ field: 'code' });
    expect(await json(signUp({ email: 'x', code: CODE }))).toMatchObject({ field: 'email' });
  });

  it('lets an account that exists sign in without it', async () => {
    const { signUp: account, call } = open();
    await account('ann@example.org');
    expect((await call('/api/auth/login', { body: { email: 'ann@example.org', password: 'correct horse' } })).status).toBe(200);
  });

  it('is blocked for an address after too many wrong codes, for the rest of 15 minutes; signing in is not', async () => {
    let t = 0;
    const { signUp: account, call } = open({ ipLimiter: new LoginLimiter(3, 15 * 60 * 1000, () => t) });
    await account('ann@example.org');
    for (let i = 0; i < 5; i += 1) expect((await signUp({ email: 'bob@example.org' })).status).toBe(400); // no code is no guess
    for (let i = 0; i < 3; i += 1) expect((await signUp({ email: 'bob@example.org', code: `guess ${i}` })).status).toBe(400);
    t = 14 * 60 * 1000;
    const blocked = await signUp({ email: 'bob@example.org', code: CODE });
    expect([blocked.status, await json(blocked)]).toEqual([429, { error: 'Too many wrong invitation codes. Try again in 15 minutes.' }]);
    expect((await call('/api/auth/github', { body: { code: CODE } })).status).toBe(404); // GitHub is not set up here
    expect((await call('/api/auth/login', { body: { email: 'ann@example.org', password: 'correct horse' } })).status).toBe(200);
    t = 15 * 60 * 1000 + 1;
    expect((await signUp({ email: 'bob@example.org', code: CODE })).status).toBe(201);
  });

  it('stays open, and says nothing of a code, without SIGNUP_CODE', async () => {
    const { call } = open({ signupCode: null });
    expect(await json(call('/api/auth/providers'))).toEqual({ password: true, github: false });
    expect((await signUp({})).status).toBe(201);
    expect((await signUp({ email: 'bob@example.org', code: 'whatever' })).status).toBe(201);
    for (const value of [undefined, '', '  ']) expect(signupCodeFromEnv({ SIGNUP_CODE: value })).toBeNull();
    expect(signupCodeFromEnv({ SIGNUP_CODE: ` ${CODE} ` })).toBe(CODE);
  });

  it('turns off the demo sign-in, which makes an account without a code', async () => {
    const { call, users } = open({ localDemoAuth: true });
    expect((await call('/api/auth/demo')).status).toBe(404);
    expect(await users.listUsers()).toEqual([]);
  });
});

describe('signing up with GitHub', () => {
  const COOKIE = 'cms_oauth_state';
  /** GitHub's answers for the account `id`, whose email is ann@example.org. */
  const withGithub = (id = 42, options: Parameters<typeof testServer>[1] = {}) => open({
    github: GITHUB,
    fetch: (async (url: string) => Response.json(String(url).endsWith('/access_token') ? { access_token: 'gho_1' }
      : String(url).endsWith('/emails') ? [{ email: 'ann@example.org', primary: true, verified: true }] : { id, login: 'ann' })) as unknown as typeof fetch,
    ...options,
  });
  const sendCode = (code: unknown) => server.call('/api/auth/github', { body: { code } });
  /** GitHub sends the browser back; `cookie` is what it kept, `state` what GitHub was given. */
  const comeBack = (cookie: string | null, state: string) => server.call(`/api/auth/github/callback?code=c0de&state=${state}`, {}, cookie);
  const stateOf = (address: string) => new URL(address).searchParams.get('state')!;
  /** From the plain link of the sign-in page. */
  const fromLink = async () => {
    const res = await server.call('/api/auth/github');
    return comeBack(cookieOf(res, COOKIE), stateOf(res.headers.get('location')!));
  };

  it('goes on to GitHub once the code is right, and back to a new account', async () => {
    const { users, call } = withGithub();
    const res = await sendCode(` ${CODE} `);
    expect(res.status).toBe(200);
    const { url } = await json(res);
    expect(url).toMatch(/^https:\/\/github\.com\/login\/oauth\/authorize\?client_id=client-1&/);
    const line = res.headers.getSetCookie().find((l) => l.startsWith(`${COOKIE}=`))!;
    for (const part of ['HttpOnly', 'SameSite=Lax', 'Path=/api/auth/github', 'Max-Age=600']) expect(line).toContain(part);
    for (const text of [url, line, decodeURIComponent(line)]) expect(text).not.toContain(CODE);

    const back = await comeBack(cookieOf(res, COOKIE), stateOf(url));
    expect(back.headers.get('location')).toBe('/#/');
    expect(await json(call('/api/auth/me', {}, cookieOf(back)))).toMatchObject({ user: { email: 'ann@example.org' } });
    expect(await users.listUsers()).toHaveLength(1);
    // From now on the account exists: the link signs it in.
    expect((await fromLink()).headers.get('location')).toBe('/#/');
    expect(await users.listUsers()).toHaveLength(1);
  });

  it('makes no account for somebody who has none and gave no code, and sends them to the sign-up page', async () => {
    const { users } = withGithub();
    const back = await fromLink();
    expect(back.status).toBe(302);
    expect(back.headers.get('location')).toBe('/#/signup?error=github-invitation');
    expect(cookieOf(back)).toBeNull();
    expect(await users.listUsers()).toEqual([]);
  });

  it('signs in an account that exists without a code: by its GitHub id, or linked by its email when it has no password', async () => {
    const { users } = withGithub();
    await users.createUser({ id: 'u1', email: 'ann@example.org', name: 'Ann', passwordHash: null, githubId: null, avatarUrl: null });
    expect((await fromLink()).headers.get('location')).toBe('/#/');
    expect((await users.userById('u1'))?.githubId).toBe('42');
    expect((await fromLink()).headers.get('location')).toBe('/#/');
    expect(await users.listUsers()).toHaveLength(1);
  });

  it('refuses a wrong code before GitHub is asked, and counts it with those of the email form', async () => {
    withGithub(42, { ipLimiter: new LoginLimiter(3) });
    expect(await json(sendCode(''))).toEqual({ error: 'Enter the invitation code.', field: 'code' });
    for (const code of ['one', 'two']) {
      const res = await sendCode(code);
      expect([res.status, (await json(res)).field, cookieOf(res, COOKIE)]).toEqual([400, 'code', null]);
    }
    expect((await server.call('/api/auth/signup', { body: { email: 'bob@example.org', password: 'correct horse', code: 'three' } })).status).toBe(400);
    expect((await sendCode(CODE)).status).toBe(429);
    expect((await server.call('/api/auth/github')).status).toBe(302); // signing in goes on
  });

  it('takes the proof only from the browser the code was given in, for that sign-in, and from this server', async () => {
    const { users } = withGithub();
    const good = await sendCode(CODE);
    const [name, value] = cookieOf(good, COOKIE)!.split('=') as [string, string];
    const [state, mark] = value.split('.') as [string, string];
    expect(mark).toBeTruthy();
    const link = await server.call('/api/auth/github');
    const other = stateOf(link.headers.get('location')!);
    const NO_CODE = '/#/signup?error=github-invitation';
    // The proof of one sign-in put to another, none, one made up, and one from before a restart.
    for (const forged of [`${other}.${mark}`, `${other}.`, `${other}.${'A'.repeat(mark.length)}`, `${other}.${mark}.x`]) {
      expect((await comeBack(`${name}=${forged}`, other)).headers.get('location'), forged).toBe(NO_CODE);
    }
    const before = { store: server.store, users };
    rmSync(server.root, { recursive: true, force: true });
    server = testServer(['clinic'], { signupCode: CODE, github: GITHUB, fetch: (async (url: string) => Response.json(String(url).endsWith('/access_token') ? { access_token: 'x' } : { id: 7, login: 'x' })) as unknown as typeof fetch }, before);
    expect((await comeBack(`${name}=${value}`, state)).headers.get('location')).toBe(NO_CODE);
    // Not the state GitHub was given: no sign-in at all, as without a code.
    expect((await comeBack(`${name}=${value}`, other)).headers.get('location')).toBe('/#/login?error=github');
    expect(await users.listUsers()).toEqual([]);
  });

  it('needs no code without SIGNUP_CODE: the link makes the account, and the state is all the cookie holds', async () => {
    const { users, call } = withGithub(42, { signupCode: null });
    const res = await call('/api/auth/github');
    expect(cookieOf(res, COOKIE)).toBe(`${COOKIE}=${stateOf(res.headers.get('location')!)}`);
    expect((await fromLink()).headers.get('location')).toBe('/#/');
    expect(await users.listUsers()).toHaveLength(1);
  });
});
