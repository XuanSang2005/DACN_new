import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono, type Context } from 'hono';
import { BadSetting } from '../llm/config.js';
import { prepareCase, checkInput, writeCase, type AddCaseResult } from '../pipeline/add-case.js';
import {
  computeDeployment, decideDeployment, DeploymentBadRequest, type DeploymentDeps, DeploymentLlmFailed, DeploymentRefused, deploymentDiagram, deploymentStatus,
  editPlacement, reviewFact,
} from '../pipeline/deployment-run.js';
import { reviewRun } from '../pipeline/review-run.js';
import { checkComment, leaveComment, reviseByHand, type ReviseDeps, RevisionNotDrawn, RevisionRefused } from '../pipeline/revise.js';
import { drawingOf } from '../pipeline/revision-artefacts.js';
import { answerStyleCards, computeStyle, decideStyle, StyleProfileRefused, styleStatus } from '../pipeline/style-run.js';
import {
  computeIntegration, decideIntegration, IntegrationBadRequest, IntegrationRefused, integrationStatus, resolveFinding, systemDiagram,
} from '../pipeline/integration-run.js';
import { DEFAULT_REVIEW_ITERATIONS, LlmReviewBlocked, LlmReviewUnavailable, runLlmReview, type LlmReviewArtifact } from '../pipeline/llm-review.js';
import {
  checkPartition, confirmPartition, QuantumBadRequest, QuantumLlmFailed, QuantumRefused, quantumStatus, recordRound, runCount, runPartitions, runSurfaces,
  startNextRound, type QuantumDeps,
} from '../pipeline/quantum-run.js';
import { closeRun, GONE } from '../store/run-end.js';
import { runOf, type RunStore } from '../store/run-store.js';
import type { PublicUser, UserStore } from '../store/user-store.js';
import { authRoutes } from './auth-routes.js';
import { githubRoutes, type GithubConfig } from './github.js';
import { csrfGuard, requireUser } from './guard.js';
import { Invitation } from './invitation.js';
import type { JobRunner, JobSpec, ActiveJob } from './jobs.js';
import { NO_LIMITS, RunQuota, type Limits, type Use } from './quota.js';
import { LoginLimiter } from './rate-limit.js';
import {
  AnswersLimits, bodySizeGuard, InFlight, IntegrationComputeRequest, IntegrationDecisionRequest, IntegrationResolutionRequest,
  LlmReviewRequest, parseBody, QuantumCallRequest, QuantumGuardRequest, QuantumNextRoundRequest, DeploymentComputeRequest,
  DeploymentDecisionRequest, DeploymentFactRequest, DeploymentPlacementRequest,
  QuantumRoundRequest, QuantumSelectionRequest, ReviewLimits, RevisionCommentRequest, RevisionEditsRequest, StyleAnswersLimits, StyleDecisionLimits, StyleRequest,
} from './input-guard.js';
import { RunLocks } from './run-lock.js';
import type { CommandOf } from './run-process.js';
import { createRunView } from './run-view.js';
import { startSession, type AppEnv } from './session.js';

// The HTTP API of the UI (README "UI"): the routes and what each may do. Cases are files
// (cases/<case>/input.json); runs are in the run store and are shown through run-view.ts.
// The pipeline itself runs in a child process (jobs.ts). This file writes three things only:
// a new case (pipeline/add-case.ts), the Solution Architect's answers of a run, and what the reviewer
// decides or changes in step 9 (pipeline/review-run.ts, pipeline/revise.ts).
// Every route but /api/auth/* and /api/health needs a session, and a user sees only their own
// cases and runs plus the shipped example cases (docs/adr/0004-accounts-and-per-user-data.md);
// anything else answers 404, as if it did not exist.

const NAME = /^[\w-]+$/;
/** One path segment of an artefact: a plain name, never '..'. */
const SEGMENT = /^[\w-]+(\.[\w-]+)*$/;
const REQUIREMENT_LISTS = ['functional_requirements', 'non_functional_requirements', 'constraints'];
/** One talk with the provider at a time on the whole server; the message never names another user's case or run. */
const BUSY = 'Another run is in progress. Try again when it has finished.';
const HAS_MODEL = 'This run already has a model, and it is built once. Change the model in its review, or start a new run with its answers to build another one.';
/** Failed sign-ins per address before it is blocked for 15 minutes (per email it is 5). */
const IP_MAX_FAILURES = 50;
const readJson = (path: string): any => JSON.parse(readFileSync(path, 'utf8'));
/**
 * Headers of a drawing served on its own. Opened directly in the browser an SVG is a document of this
 * origin: the policy lets it draw (inline styles, data: images) and run nothing, nor load anything.
 */
export const SVG_HEADERS = {
  'Content-Type': 'image/svg+xml; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
  'X-Content-Type-Options': 'nosniff',
} as const;

/** True when APP_URL is unset or its host is a loopback name or address; false for anything else, including a bad URL. */
export function isLocalAppUrl(appUrl: string | undefined): boolean {
  if (appUrl === undefined || appUrl.trim() === '') return true;
  try {
    const host = new URL(appUrl).hostname.toLowerCase();
    return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);
  } catch {
    return false;
  }
}
/** A case or run name that is not a plain name; answered with 400 before anything is read. */
class BadName extends Error {}
/** The answer when a stage's model call broke off (no key, no network, a fault of ours). Without a key the model was not asked. */
const callFailed = async (c: Context, error: unknown, giveBack: () => Promise<void>) => {
  if (error instanceof BadSetting) await giveBack();
  console.error(error);
  const message = error instanceof Error && error.message ? error.message : 'unknown error';
  return c.json({ error: `The model call could not be completed: ${message}`, status: 'UNAVAILABLE' }, 503);
};

export interface AuthOptions {
  /** Sign-in with GitHub; null or absent: only email and password. */
  github?: GithubConfig | null;
  /** SIGNUP_CODE: the invitation code a new account needs (invitation.ts); null or absent: anyone may sign up. */
  signupCode?: string | null;
  /**
   * LOCAL_DEMO_AUTH=1: GET /api/auth/demo signs anyone in as demo@local.test without a password.
   * Honoured only while APP_URL is unset or points at this machine (isLocalAppUrl), so a server
   * with a public address never offers it, whatever the environment says; nor does one that asks for an invitation code.
   */
  localDemoAuth?: boolean;
  /** APP_URL: the public address, for the GitHub callback and the Origin check. */
  appUrl?: string | undefined;
  fetch?: typeof fetch;
  now?: () => Date;
  limiter?: LoginLimiter;
  ipLimiter?: LoginLimiter;
}

export interface AppOptions extends AuthOptions {
  /** MAX_RUNS_PER_DAY and MAX_RUNS_PER_DAY_TOTAL (quota.ts); absent: no limit. */
  limits?: Limits;
  /** Test seam for the local advisory review. Production uses the configured Ollama-compatible provider. */
  runLlmReview?: (input: { root: string; run: ReturnType<typeof runOf>; revision: number; maxIterations?: number }) => Promise<LlmReviewArtifact>;
  /** Test seam for the two LLM calls of stage 4.5 (default: steps/11-quantum/step.ts). */
  quantumDeps?: Partial<QuantumDeps>;
  /** Test seam for stage 4.8: the facts call and the build (default: steps/14-deployment/step.ts). */
  deploymentDeps?: Partial<DeploymentDeps>;
  /** Test seam for the reviewer's revisions: the renderer (default: steps/8-render/step.ts). */
  reviseDeps?: Pick<ReviseDeps, 'render'>;
  /** Minimum gap between two model calls (4.4 review, 4.5 partitions or count) started by one user; default 5 s. */
  reviewGapMs?: number;
  /** Test seam: what process has this number (default: run-process.ts, which asks the system). */
  commandOf?: CommandOf;
}

export function createApp(root: string, jobs: JobRunner, store: RunStore, users: UserStore, auth: AppOptions = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const now = auth.now ?? (() => new Date());
  const view = createRunView(store, jobs, auth.commandOf);
  const checked = (name: string) => {
    if (!NAME.test(name)) throw new BadName(`bad name: ${name}`);
    return name;
  };
  const caseDir = (name: string) => join(root, 'cases', checked(name));
  /** The run a request names; the middleware below has checked it is the user's. */
  const runOf = (c: Context) => view.of(checked(c.req.param('case')!), checked(c.req.param('run')!));
  /** The active job when it is this user's run; someone else's job is only `busy`. */
  const visibleJob = async (user: PublicUser): Promise<ActiveJob | null> => {
    const job = jobs.active();
    return job && (await store.runOwner(job.caseName, job.runId)) === user.id ? job : null;
  };
  // The provider takes one request at a time (docs/adr/0004, 7): the job of a run, or one of the calls the stages 4.4, 4.5 and 4.8
  // make in this process, never both. Those calls are also not made twice in a row by one user.
  const calls = new InFlight(auth.reviewGapMs ?? 5000, 1);
  /** A start was accepted and its job is not active yet. */
  let starting = false;
  const jobIsOn = () => starting || jobs.active() !== null;
  const busy = async () => jobIsOn() || calls.busy || (await view.external()) !== null;
  // One change at a time per run: the POST routes below read a log of the run, append and write it back (run-lock.ts).
  const locks = new RunLocks();
  const locked = <T,>(run: ReturnType<typeof runOf>, work: () => Promise<T>) => locks.run(`${run.caseName}/${run.runId}`, work);

  const quota = new RunQuota(users, auth.limits ?? NO_LIMITS, now);
  /**
   * Counts what `work` asks of the model against the daily limits (quota.ts), or answers 429. What never reached the model is
   * given back: `work` throws, or answers that it refused (4xx). A provider that gave nothing usable was asked.
   */
  const counted = async (c: Context<AppEnv>, use: Use, work: (giveBack: () => Promise<void>) => Promise<Response>): Promise<Response> => {
    const taken = await quota.take(c.get('user').id, use);
    if (taken.refused !== null) return c.json({ error: taken.refused }, 429);
    try {
      const res = await work(taken.giveBack);
      if (res.status >= 400 && res.status < 500) await taken.giveBack();
      return res;
    } catch (error) {
      if (!(error instanceof QuantumLlmFailed || error instanceof DeploymentLlmFailed)) await taken.giveBack();
      throw error;
    }
  };

  /** Starts a job; `before` runs once the start is accepted, so one that is refused leaves nothing behind. */
  const startJob = async (c: Context<AppEnv>, spec: JobSpec, ok: (job: ActiveJob) => Response, before?: () => Promise<void>) => {
    const user = c.get('user');
    const outside = await view.external();
    // Nothing is awaited between this check and `starting`: of two starts at one moment, one gets through.
    if (outside !== null || jobIsOn() || calls.busy) return c.json({ error: BUSY, job: await visibleJob(user) }, 409);
    starting = true;
    try {
      return await counted(c, { caseName: spec.caseName, runId: spec.runId, kind: spec.phase }, async (giveBack) => {
        // The run exists from here on, with its owner, so it is visible before run-case has stored anything.
        await store.ensureRun(spec.caseName, spec.runId, user.id);
        await before?.();
        return ok(jobs.start(spec, giveBack));
      });
    } finally {
      starting = false;
    }
  };

  /** Runs one of the stages' own model calls (`most`: how many it may make of them), and frees the provider when it is over. */
  const modelCall = async (c: Context<AppEnv>, key: string, what: string, work: (giveBack: () => Promise<void>) => Promise<Response>, most = 1): Promise<Response> => {
    const outside = await view.external();
    if (outside !== null || jobIsOn()) return c.json({ error: BUSY }, 409);
    const refused = calls.begin(key, c.get('user').id, what);
    if (refused) return c.json({ error: refused.error }, refused.status);
    try {
      const { caseName, runId } = runOf(c);
      return await counted(c, { caseName, runId, kind: 'call', calls: most }, work);
    } finally {
      calls.end(key);
    }
  };

  // ------------------------------------------------------------------ sessions

  app.use('/api/*', bodySizeGuard());
  app.use('/api/*', csrfGuard(auth.appUrl));
  app.use('/api/*', requireUser(users, now));
  app.get('/api/health', (c) => c.json({ ok: true }));
  const ipLimiter = auth.ipLimiter ?? new LoginLimiter(IP_MAX_FAILURES);
  const invitation = new Invitation(auth.signupCode ?? null, ipLimiter);
  app.get('/api/auth/demo', async (c) => {
    if (!auth.localDemoAuth || !isLocalAppUrl(auth.appUrl) || invitation.needed) return c.json({ error: 'not found' }, 404);
    const email = 'demo@local.test';
    const existing = await users.userByEmail(email);
    const demoUser = existing ?? await users.createUser({
      id: 'local-demo', email, name: 'Local demo', passwordHash: null, githubId: null, avatarUrl: null,
    });
    await startSession(c, users, demoUser, now());
    return c.redirect('/');
  });
  authRoutes(app, { users, limiter: auth.limiter ?? new LoginLimiter(), ipLimiter, now, githubEnabled: Boolean(auth.github), invitation });
  githubRoutes(app, { users, github: auth.github ?? null, appUrl: auth.appUrl, fetch: auth.fetch ?? fetch, now, invitation });

  // ------------------------------------------------------------------ cases

  // A case exists for this user when its input.json does and it is an example or theirs.
  app.use('/api/cases/:case/*', async (c, next) => {
    const caseName = c.req.param('case');
    const found = existsSync(join(caseDir(caseName), 'input.json')) && [null, c.get('user').id].includes(await users.caseOwner(caseName));
    if (!found) return c.json({ error: `case ${caseName} not found` }, 404);
    await next();
  });
  // A run exists for this user when it is theirs. Runs without an owner (from the CLI) are nobody's until `pnpm user claim`.
  app.use('/api/cases/:case/runs/:run/*', async (c, next) => {
    const owner = await store.runOwner(checked(c.req.param('case')), checked(c.req.param('run')));
    if (owner === null || owner !== c.get('user').id) return c.json({ error: 'run not found' }, 404);
    await next();
  });

  app.get('/api/cases', async (c) => {
    const user = c.get('user');
    const owners = await users.caseOwners();
    const dir = join(root, 'cases');
    const names = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && NAME.test(e.name) && existsSync(join(dir, e.name, 'input.json')))
      .map((e) => e.name)
      .filter((name) => [undefined, user.id].includes(owners.get(name)));
    const cases = await Promise.all(names.map(async (name) => {
      const input = readJson(join(dir, name, 'input.json'));
      return {
        name,
        title: typeof input?.title === 'string' ? input.title : name,
        requirements: REQUIREMENT_LISTS.reduce((n, k) => n + (Array.isArray(input?.[k]) ? input[k].length : 0), 0),
        owned: owners.get(name) === user.id,
        runs: (await store.listRuns(name, user.id)).length,
      };
    }));
    // `external` used to name a CLI run; it is never named now, `busy` says that something runs.
    return c.json({ cases, job: await visibleJob(user), external: null, busy: await busy() });
  });

  // Step 0 on a candidate input (a dropped file, pasted JSON, or a case's input), nothing written.
  app.post('/api/check-input', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (body === null || typeof body !== 'object' || !('input' in body)) return c.json({ error: 'Send the input JSON in the `input` field.', field: 'input' }, 400);
    return c.json(checkInput(body.input));
  });

  // A new case: cases/<name>/input.json, written once after step 0 passes, owned by the user.
  // One at a time, so two requests for one name cannot both pass the check before either writes.
  let adding: Promise<unknown> = Promise.resolve();
  app.post('/api/cases', async (c) => {
    const body = await c.req.json().catch(() => null);
    const name = typeof body?.name === 'string' ? body.name : '';
    const owner = c.get('user').id;
    const work = adding.then(async (): Promise<AddCaseResult> => {
      const prepared = prepareCase(root, name, body?.input);
      if (!prepared.ok) return prepared;
      // The owner is recorded before the file exists: the case is never listed as an example.
      if (!(await users.claimCase(name, owner))) return { ok: false, reason: 'exists', message: `Case ${name} already exists; its input.json is not overwritten.`, findings: [] };
      try {
        writeCase(root, name, body?.input);
      } catch (error) {
        await users.releaseCase(name, owner);
        throw error;
      }
      return prepared;
    });
    adding = work.catch(() => undefined);
    const result = await work;
    if (result.ok) return c.json({ name: result.name, findings: result.findings }, 201);
    const status = result.reason === 'exists' ? 409 : result.reason === 'bad_name' ? 400 : 422;
    return c.json({ error: result.message, findings: result.findings }, status);
  });

  app.get('/api/cases/:case/input', (c) => c.json(readJson(join(caseDir(c.req.param('case')), 'input.json'))));

  // ------------------------------------------------------------------ runs: reading

  /** The user's runs of the request's case. */
  const ownRuns = async (c: Context<AppEnv>) => (await store.listRuns(c.req.param('case')!, c.get('user').id)).filter((id) => NAME.test(id));

  app.get('/api/cases/:case/runs', async (c) => {
    const caseName = c.req.param('case');
    return c.json({ runs: await Promise.all((await ownRuns(c)).map((id) => view.brief(view.of(caseName, id)))) });
  });

  // The history screen: every run of the case with its cost and what it produced.
  app.get('/api/cases/:case/history', async (c) => {
    const caseName = c.req.param('case');
    const [ids, replies] = await Promise.all([ownRuns(c), store.countReplies(caseName)]);
    return c.json({ runs: await Promise.all(ids.map((id) => view.history(view.of(caseName, id), replies.get(id)))) });
  });

  app.get('/api/cases/:case/runs/:run', async (c) => {
    const run = runOf(c);
    if (!(await view.exists(run))) return c.json({ error: 'run not found' }, 404);
    return c.json(await view.detail(run, await visibleJob(c.get('user'))));
  });

  // One artefact of the run, by the path it was stored under, e.g. files/5-interactions/rev-1/output.json or files/console.log.
  // Text is served as plain text whatever it holds: a drawing or a reply of the LLM is read here, not run.
  app.get('/api/cases/:case/runs/:run/files/:path{.+}', async (c) => {
    const segments = c.req.param('path').split('/');
    if (segments.some((s) => !SEGMENT.test(s))) return c.json({ error: 'bad path' }, 400);
    const artefact = await store.read(checked(c.req.param('case')), checked(c.req.param('run')), segments.join('/'));
    if (artefact === null) return c.json({ error: 'not found' }, 404);
    if (artefact.kind === 'text') return c.body(artefact.value, 200, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    return c.body(JSON.stringify(artefact.value, null, 2) + '\n', 200, { 'Content-Type': 'application/json; charset=utf-8' });
  });

  app.get('/api/cases/:case/runs/:run/diagram.svg', async (c) => {
    const svg = await runOf(c).text('diagram.svg');
    if (svg === null) return c.text('no diagram', 404);
    return c.body(svg, 200, SVG_HEADERS);
  });

  app.get('/api/cases/:case/runs/:run/diagram.puml', async (c) => {
    const puml = await runOf(c).text('diagram.puml');
    return puml === null ? c.text('no diagram', 404) : c.text(puml);
  });

  // ------------------------------------------------------------------ runs: starting, answering, reviewing

  // What the user has left of the runs of a day; null without a limit.
  app.get('/api/quota', async (c) => c.json({ quota: await quota.left(c.get('user').id) }));

  // Stops the active job when it is the user's own run.
  app.post('/api/job/stop', async (c) => c.json({ stopped: (await visibleJob(c.get('user'))) !== null && jobs.stop() }));

  // Starts a run: steps 0-1, then the run waits for answers. Cached LLM responses are replayed
  // unless the body says `useCache: false`, so the same case with the same answers gives the same model.
  app.post('/api/cases/:case/runs', async (c) => {
    const caseName = c.req.param('case');
    const body = await c.req.json().catch(() => ({}));
    const runId = new Date().toISOString().replace(/[:.]/g, '-');
    return startJob(c, { caseName, runId, phase: 'clarify', useCache: body?.useCache !== false }, (job) => c.json({ run: runId, job }, 201));
  });

  // The Solution Architect's answers to step 1, then steps 2-8 with them. Blank answers are left out:
  // that question stays unanswered, as if the Solution Architect skipped it.
  app.post('/api/cases/:case/runs/:run/answers', async (c) => {
    const run = runOf(c);
    if (!(await view.exists(run))) return c.json({ error: 'run not found' }, 404);
    return locked(run, () => answer(c, run));
  });
  const answer = async (c: Context<AppEnv>, run: ReturnType<typeof runOf>) => {
    const limits = await parseBody(c, AnswersLimits);
    if (!limits.ok) return limits.response;
    if (await run.has('model.json')) return c.json({ error: HAS_MODEL }, 409);
    const state = await view.state(run);
    const summary = await run.summary();
    const canBuild = state === 'awaiting_answers' || (summary?.phase === 'build' && (state === 'failed' || state === 'interrupted'));
    if (!canBuild) return c.json({ error: state === 'running' ? 'This run is already running with the answers it was sent; these were not taken.' : 'This run does not take answers: they are taken once step 1 has asked its questions.' }, 409);

    const body = await c.req.json().catch(() => null);
    const given: any[] = Array.isArray(body?.answers) ? body.answers : [];
    const issues: any[] = (await run.json('1-clarify/output.json'))?.issues ?? [];
    const asked = new Map(issues.filter((i) => typeof i?.question === 'string').map((i) => [i.id, i]));
    const picked = given.flatMap((g) => {
      const issue = asked.get(g?.issueId);
      const answer = typeof g?.answer === 'string' ? g.answer.trim() : '';
      return issue && answer !== '' ? [{ issueId: issue.id as string, answer: { question: issue.question, requirementIds: issue.requirementIds ?? [], answer } }] : [];
    });
    const answers = picked.map((p) => p.answer);
    // run-case reads the run's answers.json in the build phase, which replays or calls fresh as the clarify phase did.
    // `issueIds[i]` is the issue `answers[i]` answers: two issues may ask the same question (the UI shows each its own answer).
    const file = { note: `Answered in the UI at ${new Date().toISOString()}.`, answers, issueIds: picked.map((p) => p.issueId) };
    const spec: JobSpec = { caseName: run.caseName, runId: run.runId, phase: 'build', useCache: summary?.useCache !== false };
    return startJob(c, spec, (job) => c.json({ answers: answers.length, job }, 202), () => run.writeJson('answers.json', file));
  };

  app.post('/api/cases/:case/runs/:run/reviews', async (c) => {
    const run = runOf(c);
    if (!(await view.exists(run))) return c.json({ error: 'run not found' }, 404);
    return locked(run, async () => {
      if ((await view.state(run)) === 'running') return c.json({ error: 'run is still running' }, 409);
      const limits = await parseBody(c, ReviewLimits);
      if (!limits.ok) return limits.response;
      const result = await reviewRun(run, await c.req.json().catch(() => null));
      return c.json(result, result.ok ? 201 : 422);
    });
  });

  // The reviewer changes the model, which makes the next revision of the run (pipeline/revise.ts, docs/adr/0023): by hand inside the
  // request, without a model call, or with a comment, which starts a job like a build. 409 with the reason when there is no model or
  // it is not the revision they looked at; 422 with a finding per edit that does not fit; 503 when it could not be drawn.
  const revisionRoute = (handler: (run: ReturnType<typeof runOf>, c: Context<AppEnv>, actor: string) => Promise<Response>) => async (c: Context<AppEnv>) => {
    const run = runOf(c);
    if (!(await view.exists(run))) return c.json({ error: 'run not found' }, 404);
    return locked(run, async () => {
      if ((await view.state(run)) === 'running') return c.json({ error: 'run is still running' }, 409);
      // It may still say so when its process went down unseen: the change starts from the run as it was.
      await closeRun(run, { status: 'stopped', error: GONE, at: null });
      const { id, email, name } = c.get('user');
      try {
        return await handler(run, c, name || email || id);
      } catch (error) {
        if (error instanceof RevisionRefused) return c.json({ error: error.message }, 409);
        if (error instanceof RevisionNotDrawn) return c.json({ error: error.message }, 503);
        throw error;
      }
    });
  };

  app.post('/api/cases/:case/runs/:run/revisions', revisionRoute(async (run, c, actor) => {
    const body = await parseBody(c, RevisionEditsRequest);
    if (!body.ok) return body.response;
    const result = await reviseByHand(run, { ...body.data, actor }, now(), auth.reviseDeps);
    if (!result.ok) return c.json({ error: result.error, findings: result.findings }, 422);
    return c.json({ revision: result.revision, changes: result.changes, findings: result.findings }, 201);
  }));

  app.post('/api/cases/:case/runs/:run/revisions/comment', revisionRoute(async (run, c, actor) => {
    const body = await parseBody(c, RevisionCommentRequest);
    if (!body.ok) return body.response;
    await checkComment(run, body.data.base);
    // A comment replays or calls fresh as the run did.
    const spec: JobSpec = { caseName: run.caseName, runId: run.runId, phase: 'revise', useCache: (await run.summary())?.useCache !== false };
    return startJob(c, spec, (job) => c.json({ revision: body.data.base + 1, job }, 202), () => leaveComment(run, { ...body.data, actor }, now()));
  }));

  app.get('/api/cases/:case/runs/:run/revisions/:rev/diagram.svg', async (c) => {
    const rev = c.req.param('rev');
    const svg = /^\d{1,4}$/.test(rev) ? await drawingOf(runOf(c), Number(rev)) : null;
    if (svg === null) return c.text('no diagram', 404);
    return c.body(svg, 200, SVG_HEADERS);
  });

  // Stage 4.4: the advisory review loop of LLM calls. Refused before any call when the body,
  // the revision or the input guard says no; never writes a Human Review decision.
  app.post('/api/cases/:case/runs/:run/llm-review', async (c) => {
    const run = runOf(c);
    if (!(await view.exists(run))) return c.json({ error: 'run not found' }, 404);
    if ((await view.state(run)) === 'running') return c.json({ error: 'run is still running' }, 409);
    const body = await parseBody(c, LlmReviewRequest);
    if (!body.ok) return body.response;
    const { revision, maxIterations } = body.data;
    const model = await run.json('model.json');
    if (!model || model.revision !== revision) return c.json({ error: 'revision is not the current component model' }, 409);
    return modelCall(c, `${run.caseName}/${run.runId}`, 'model review', async (giveBack) => {
      try {
        const artifact = await (auth.runLlmReview ?? runLlmReview)({ root, run, revision, ...(maxIterations ? { maxIterations } : {}) });
        const shown = `10-llm-review/rev-${revision}/output.json`;
        await run.writeJson(`10-llm-review/rev-${revision}/calls/${artifact.callId}/output.json`, artifact);
        // A try that gave no review does not take the place of one that did.
        if (artifact.status === 'PROPOSED' || (await run.json(shown))?.status !== 'PROPOSED') await run.writeJson(shown, artifact);
        if (artifact.status !== 'PROPOSED') {
          // Stored as evidence, but the review did not happen: say so with an error status.
          const cause = artifact.providerFindings.at(-1)?.message ?? artifact.loop.iterations.at(-1)?.issues[0]?.message;
          const error = `The model gave no usable review (${artifact.status}, ${artifact.loop.stopReason})${cause ? `: ${cause}` : '.'}`;
          return c.json({ error, status: artifact.status, artifact }, 502);
        }
        return c.json({ artifact });
      } catch (error) {
        if (error instanceof LlmReviewBlocked) return c.json({ error: error.message, status: 'BLOCKED_BY_INPUT_GUARD', inputGuard: error.inputGuard }, 422);
        const message = error instanceof LlmReviewUnavailable ? error.message : 'The LLM review could not be completed.';
        if (error instanceof LlmReviewUnavailable) await giveBack();
        else console.error(error);
        return c.json({ error: message, status: 'UNAVAILABLE', provenance: 'NONE' }, 503);
      }
    }, maxIterations ?? DEFAULT_REVIEW_ITERATIONS);
  });

  // Stage 4.5: quantum identification on the accepted revision (pipeline/quantum-run.ts). A refusal (no accepted
  // revision, round already recorded, nothing computed yet, stale guard) is 409 with the reason; a body naming
  // things that do not exist is 400; a provider that gives no usable answer is 502 and nothing is recorded.
  const quantumRoute = (handler: (run: ReturnType<typeof runOf>, c: Context<AppEnv>) => Promise<Response>, lock = true) =>
    async (c: Context<AppEnv>) => {
      const run = runOf(c);
      if (!(await view.exists(run))) return c.json({ error: 'run not found' }, 404);
      if ((await view.state(run)) === 'running') return c.json({ error: 'run is still running' }, 409);
      try {
        return await (lock ? locked(run, () => handler(run, c)) : handler(run, c));
      } catch (error) {
        if (error instanceof QuantumRefused) return c.json({ error: error.message }, 409);
        if (error instanceof QuantumBadRequest) return c.json({ error: error.message }, 400);
        if (error instanceof QuantumLlmFailed) return c.json({ error: error.message, findings: error.findings }, 502);
        throw error;
      }
    };

  /** One of the LLM calls, in-process like the 4.4 review: one model call at a time, provider errors as JSON. */
  const quantumCall = (call: typeof runPartitions) => quantumRoute(async (run, c) => {
    const body = await parseBody(c, QuantumCallRequest);
    if (!body.ok) return body.response;
    return modelCall(c, `${run.caseName}/${run.runId}/quantum`, 'quantum model call', async (giveBack) => {
      try {
        const useCache = (await run.summary())?.useCache !== false;
        return c.json(await locked(run, () => call(run, { useCache, deps: auth.quantumDeps })));
      } catch (error) {
        if (error instanceof QuantumRefused || error instanceof QuantumBadRequest || error instanceof QuantumLlmFailed) throw error;
        return callFailed(c, error, giveBack);
      }
    });
  }, false);

  app.get('/api/cases/:case/runs/:run/quantum', async (c) => {
    const run = runOf(c);
    if (!(await view.exists(run))) return c.json({ error: 'run not found' }, 404);
    return c.json(await quantumStatus(run));
  });

  app.post('/api/cases/:case/runs/:run/quantum/rounds', quantumRoute(async (run, c) => {
    const body = await parseBody(c, QuantumRoundRequest);
    if (!body.ok) return body.response;
    return c.json(await recordRound(run, body.data), 201);
  }));

  app.post('/api/cases/:case/runs/:run/quantum/partitions', quantumCall(runPartitions));
  app.post('/api/cases/:case/runs/:run/quantum/count', quantumCall(runCount));
  app.post('/api/cases/:case/runs/:run/quantum/surfaces', quantumCall(runSurfaces));

  app.post('/api/cases/:case/runs/:run/quantum/guard', quantumRoute(async (run, c) => {
    const body = await parseBody(c, QuantumGuardRequest);
    if (!body.ok) return body.response;
    return c.json(await checkPartition(run, body.data));
  }));

  app.post('/api/cases/:case/runs/:run/quantum/selection', quantumRoute(async (run, c) => {
    const body = await parseBody(c, QuantumSelectionRequest);
    if (!body.ok) return body.response;
    return c.json(await confirmPartition(run, body.data), 201);
  }));

  app.post('/api/cases/:case/runs/:run/quantum/next-round', quantumRoute(async (run, c) => {
    const body = await parseBody(c, QuantumNextRoundRequest);
    if (!body.ok) return body.response;
    return c.json(await startNextRound(run, body.data.feedback), 201);
  }));

  // Stage 4.6: style recommendation on the accepted revision (code only, no LLM). A refusal (no accepted
  // revision, no confirmed or a STALE 4.5 selection, nothing computed yet) is 409 with the reason.
  const styleRoute = (handler: (run: ReturnType<typeof runOf>, c: Context<AppEnv>) => Promise<Response>, lock = true) =>
    async (c: Context<AppEnv>) => {
      const run = runOf(c);
      if (!(await view.exists(run))) return c.json({ error: 'run not found' }, 404);
      if ((await view.state(run)) === 'running') return c.json({ error: 'run is still running' }, 409);
      try {
        return await (lock ? locked(run, () => handler(run, c)) : handler(run, c));
      } catch (error) {
        if (error instanceof StyleProfileRefused) return c.json({ error: error.message }, 409);
        throw error;
      }
    };

  app.get('/api/cases/:case/runs/:run/style', async (c) => {
    const run = runOf(c);
    if (!(await view.exists(run))) return c.json({ error: 'run not found' }, 404);
    return c.json(await styleStatus(run));
  });

  app.post('/api/cases/:case/runs/:run/style', styleRoute(async (run, c) => {
    const body = await parseBody(c, StyleRequest);
    if (!body.ok) return body.response;
    return c.json(await computeStyle(run, body.data), 201);
  }));

  app.post('/api/cases/:case/runs/:run/style/answers', styleRoute(async (run, c) => {
    const body = await parseBody(c, StyleAnswersLimits);
    if (!body.ok) return body.response;
    return c.json(await answerStyleCards(run, body.data.answers));
  }));

  app.post('/api/cases/:case/runs/:run/style/decision', styleRoute(async (run, c) => {
    const limits = await parseBody(c, StyleDecisionLimits);
    if (!limits.ok) return limits.response;
    const result = await decideStyle(run, await c.req.json().catch(() => null));
    return c.json(result, result.ok ? 201 : 422);
  }));

  // Stage 4.7: integration of the accepted revision (code only, no LLM). A refusal (no accepted revision, no
  // CURRENT 4.5 selection, nothing computed yet, a STALE result, blocking findings or open warnings at approval)
  // is 409 with the reason; a body that does not fit, or names a finding that does not exist, is 400.
  const integrationRoute = (handler: (run: ReturnType<typeof runOf>, c: Context<AppEnv>) => Promise<Response>, lock = true) =>
    async (c: Context<AppEnv>) => {
      const run = runOf(c);
      if (!(await view.exists(run))) return c.json({ error: 'run not found' }, 404);
      if ((await view.state(run)) === 'running') return c.json({ error: 'run is still running' }, 409);
      try {
        return await (lock ? locked(run, () => handler(run, c)) : handler(run, c));
      } catch (error) {
        if (error instanceof IntegrationRefused) return c.json({ error: error.message }, 409);
        if (error instanceof IntegrationBadRequest) return c.json({ error: error.message }, 400);
        throw error;
      }
    };

  app.get('/api/cases/:case/runs/:run/integration', async (c) => {
    const run = runOf(c);
    if (!(await view.exists(run))) return c.json({ error: 'run not found' }, 404);
    return c.json(await integrationStatus(run));
  });

  app.get('/api/cases/:case/runs/:run/integration/system.svg', async (c) => {
    const svg = await systemDiagram(runOf(c), 'svg');
    if (svg === null) return c.text('no system diagram', 404);
    return c.body(svg, 200, SVG_HEADERS);
  });

  app.get('/api/cases/:case/runs/:run/integration/system.puml', async (c) => {
    const puml = await systemDiagram(runOf(c), 'puml');
    return puml === null ? c.text('no system diagram', 404) : c.text(puml);
  });

  app.post('/api/cases/:case/runs/:run/integration', integrationRoute(async (run, c) => {
    const body = await parseBody(c, IntegrationComputeRequest);
    if (!body.ok) return body.response;
    return c.json(await computeIntegration(run), 201);
  }));

  app.post('/api/cases/:case/runs/:run/integration/resolutions', integrationRoute(async (run, c) => {
    const body = await parseBody(c, IntegrationResolutionRequest);
    if (!body.ok) return body.response;
    return c.json(await resolveFinding(run, body.data), 201);
  }));

  app.post('/api/cases/:case/runs/:run/integration/decision', integrationRoute(async (run, c) => {
    const body = await parseBody(c, IntegrationDecisionRequest);
    if (!body.ok) return body.response;
    return c.json(await decideIntegration(run, body.data), 201);
  }));

  // Stage 4.8: the deployment model on the accepted revision (pipeline/deployment-run.ts). A refusal (no accepted
  // revision, no 4.7 output, nothing computed, STALE model) is 409 with the reason; a body naming things that do not
  // exist is 400; a provider that gives no usable answer is 502 and nothing is recorded.
  const deploymentRoute = (handler: (run: ReturnType<typeof runOf>, c: Context<AppEnv>) => Promise<Response>, lock = true) =>
    async (c: Context<AppEnv>) => {
      const run = runOf(c);
      if (!(await view.exists(run))) return c.json({ error: 'run not found' }, 404);
      if ((await view.state(run)) === 'running') return c.json({ error: 'run is still running' }, 409);
      try {
        return await (lock ? locked(run, () => handler(run, c)) : handler(run, c));
      } catch (error) {
        if (error instanceof DeploymentRefused) return c.json({ error: error.message }, 409);
        if (error instanceof DeploymentBadRequest) return c.json({ error: error.message }, 400);
        if (error instanceof DeploymentLlmFailed) return c.json({ error: error.message, findings: error.findings }, 502);
        throw error;
      }
    };

  app.get('/api/cases/:case/runs/:run/deployment', async (c) => {
    const run = runOf(c);
    if (!(await view.exists(run))) return c.json({ error: 'run not found' }, 404);
    return c.json(await deploymentStatus(run));
  });

  app.get('/api/cases/:case/runs/:run/deployment.svg', async (c) => {
    const svg = await deploymentDiagram(runOf(c), 'svg');
    if (svg === null) return c.text('no deployment diagram', 404);
    return c.body(svg, 200, SVG_HEADERS);
  });

  app.get('/api/cases/:case/runs/:run/deployment.puml', async (c) => {
    const puml = await deploymentDiagram(runOf(c), 'puml');
    return puml === null ? c.text('no deployment diagram', 404) : c.text(puml);
  });

  // The facts call runs in-process like the 4.4 review and the 4.5 calls: one model call at a time over the server.
  app.post('/api/cases/:case/runs/:run/deployment', deploymentRoute(async (run, c) => {
    const body = await parseBody(c, DeploymentComputeRequest);
    if (!body.ok) return body.response;
    return modelCall(c, `${run.caseName}/${run.runId}/deployment`, 'deployment model call', async (giveBack) => {
      try {
        const useCache = (await run.summary())?.useCache !== false;
        return c.json(await locked(run, () => computeDeployment(run, { useCache, deps: auth.deploymentDeps })), 201);
      } catch (error) {
        if (error instanceof DeploymentRefused || error instanceof DeploymentBadRequest || error instanceof DeploymentLlmFailed) throw error;
        return callFailed(c, error, giveBack);
      }
    });
  }, false));

  app.post('/api/cases/:case/runs/:run/deployment/placement', deploymentRoute(async (run, c) => {
    const body = await parseBody(c, DeploymentPlacementRequest);
    if (!body.ok) return body.response;
    return c.json(await editPlacement(run, body.data, { deps: auth.deploymentDeps }), 201);
  }));

  app.post('/api/cases/:case/runs/:run/deployment/facts', deploymentRoute(async (run, c) => {
    const body = await parseBody(c, DeploymentFactRequest);
    if (!body.ok) return body.response;
    return c.json(await reviewFact(run, body.data, { deps: auth.deploymentDeps }), 201);
  }));

  app.post('/api/cases/:case/runs/:run/deployment/decision', deploymentRoute(async (run, c) => {
    const body = await parseBody(c, DeploymentDecisionRequest);
    if (!body.ok) return body.response;
    return c.json(await decideDeployment(run, body.data), 201);
  }));

  // Before the pages of the UI (main.ts), which answer any other address with index.html.
  app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));

  app.onError((error, c) => {
    if (error instanceof BadName) return c.json({ error: error.message }, 400);
    console.error(error);
    return c.json({ error: 'Something went wrong on the server.' }, 500);
  });
  return app;
}
