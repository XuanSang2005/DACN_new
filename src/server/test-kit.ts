import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryRunStore } from '../store/memory-run-store.js';
import { MemoryUserStore } from '../store/memory-user-store.js';
import { createApp, type AppOptions } from './app.js';
import { BusyError, type ActiveJob, type JobRunner, type JobSpec } from './jobs.js';

// What the server tests share: the API on a temporary root with the shipped example inputs,
// stores in memory, a fake job runner instead of child processes, and a client that keeps a
// session cookie. No LLM, no PlantUML, no database.

const REPO = fileURLToPath(new URL('../../', import.meta.url));

export class FakeJobs implements JobRunner {
  started: JobSpec[] = [];
  current: ActiveJob | null = null;
  private notBegun: (() => Promise<void>) | undefined;
  active = () => this.current;
  start(spec: JobSpec, notBegun?: () => Promise<void>) {
    if (this.current) throw new BusyError(this.current);
    this.started.push(spec);
    this.notBegun = notBegun;
    this.current = { ...spec, startedAt: 'now' };
    return this.current;
  }
  /** The process of the job is over and never recorded its phase. */
  async endUnbegun() {
    this.current = null;
    await this.notBegun?.();
  }
  stop() {
    const had = this.current !== null;
    this.current = null;
    return had;
  }
}

export interface Request {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

/** The cookie a response sets, as `name=value`; null when it sets none or clears it. */
export function cookieOf(res: Response, name = 'cms_session'): string | null {
  const line = res.headers.getSetCookie().find((l) => l.startsWith(`${name}=`));
  const pair = line?.split(';')[0] ?? '';
  return pair === `${name}=` || pair === '' ? null : pair;
}

/** `data`: the stores of another server, for one that is started again, or a second one beside it. */
export function testServer(examples: string[] = ['clinic'], auth: AppOptions = {}, data: { store?: MemoryRunStore; users?: MemoryUserStore } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dacn-ui-'));
  for (const name of examples) cpSync(join(REPO, `cases/${name}/input.json`), join(root, `cases/${name}/input.json`));
  const jobs = new FakeJobs();
  const { store = new MemoryRunStore(), users = new MemoryUserStore() } = data;
  const app = createApp(root, jobs, store, users, auth);

  /** A request as a browser of this site sends it: JSON body, and the session cookie when given. */
  const call = (path: string, init: Request = {}, cookie?: string | null) => {
    const headers: Record<string, string> = { ...(cookie ? { Cookie: cookie } : {}), ...init.headers };
    const method = init.method ?? (init.body === undefined ? 'GET' : 'POST');
    if (init.body !== undefined && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
    return app.request(path, { method, headers, ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }) });
  };

  /** Signs up a new account, with the invitation code when the server asks for one, and returns its session cookie. */
  const signUp = async (email: string, password = 'correct horse', name?: string) => {
    const res = await call('/api/auth/signup', { body: { email, password, ...(name ? { name } : {}), ...(auth.signupCode ? { code: auth.signupCode } : {}) } });
    if (res.status !== 201) throw new Error(`sign-up of ${email}: ${res.status} ${await res.text()}`);
    return cookieOf(res)!;
  };

  return { root, jobs, store, users, app, call, signUp };
}
