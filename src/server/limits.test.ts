import { readFileSync, rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeploymentDeps } from '../pipeline/deployment-run.js';
import { LlmReviewBlocked, LlmReviewUnavailable, type LlmReviewArtifact } from '../pipeline/llm-review.js';
import type { QuantumDeps } from '../pipeline/quantum-run.js';
import { loadConfig } from '../llm/config.js';
import { buildDeployment } from '../steps/14-deployment/step.js';
import { runOf } from '../store/run-store.js';
import { testServer } from './test-kit.js';

// The daily limits through the API (docs/adr/0022-invitation-code-and-daily-limits.md): what a refused start is told and leaves
// behind, what is not counted, and that a counted run gets to the deployment diagram. The rule itself is in quota.test.ts.

let servers: ReturnType<typeof testServer>[] = [];
const open = (...args: Parameters<typeof testServer>) => {
  const server = testServer(...args);
  servers.push(server);
  return server;
};
afterEach(() => {
  for (const { root } of servers) rmSync(root, { recursive: true, force: true });
  servers = [];
});
const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;
const RUNS = '/api/cases/clinic/runs';
const perUser = (n: number) => ({ limits: { perUser: n, total: Infinity } });

/** Starts a run and ends its job at once, so the next one can start; not in the same millisecond, which is the name of a run. */
const startRun = async ({ call, jobs }: ReturnType<typeof testServer>, cookie: string) => {
  const res = await call(RUNS, { body: {} }, cookie);
  jobs.stop();
  await new Promise((resolve) => setTimeout(resolve, 2));
  return { status: res.status, body: await json(res) };
};
const quotaOf = async ({ call }: ReturnType<typeof testServer>, cookie: string) => (await json(call('/api/quota', {}, cookie))).quota;

describe('starting a run', () => {
  it('has no limit, and says so, unless one is set', async () => {
    const server = open();
    const ann = await server.signUp('ann@example.org');
    for (let i = 0; i < 12; i += 1) expect((await startRun(server, ann)).status).toBe(201);
    expect(await json(server.call('/api/quota', {}, ann))).toEqual({ quota: null });
    expect(await server.users.usesAfter(new Date(0))).toEqual([]);
    expect((await server.call('/api/quota')).status).toBe(401);
  });

  it('is refused over the user\'s limit with 429 and when the next one is possible, and leaves nothing behind', async () => {
    let now = new Date('2026-12-29T08:00:00Z');
    const server = open(['clinic'], { ...perUser(2), now: () => now });
    const [ann, bob] = [await server.signUp('ann@example.org'), await server.signUp('bob@example.org')];
    expect(await quotaOf(server, ann)).toEqual({ of: 'user', limit: 2, left: 2, nextAt: null });
    expect((await startRun(server, ann)).status).toBe(201);
    now = new Date('2026-12-29T11:00:00Z');
    expect((await startRun(server, ann)).status).toBe(201);
    now = new Date('2026-12-30T07:15:00Z');
    expect(await startRun(server, ann)).toEqual({ status: 429, body: { error: 'You have reached your limit of 2 runs in 24 hours. The next one is possible in 45 min.' } });
    expect(await quotaOf(server, ann)).toEqual({ of: 'user', limit: 2, left: 0, nextAt: '2026-12-30T08:00:00.000Z' });
    expect(server.jobs.started).toHaveLength(2);
    expect(await server.store.listRuns('clinic')).toHaveLength(2);
    expect((await startRun(server, bob)).status).toBe(201);
    now = new Date('2026-12-30T08:00:00Z');
    expect((await startRun(server, ann)).status).toBe(201);
    expect((await startRun(server, ann)).status).toBe(429);
  });

  it('is refused over the limit of the whole server, whoever used it', async () => {
    const server = open(['clinic'], { limits: { perUser: 3, total: 2 } });
    const [ann, bob] = [await server.signUp('ann@example.org'), await server.signUp('bob@example.org')];
    for (const who of [ann, bob]) expect((await startRun(server, who)).status).toBe(201);
    const refused = await startRun(server, bob);
    expect(refused).toEqual({ status: 429, body: { error: 'This server has reached its limit of 2 runs in 24 hours. The next one is possible in 24 h.' } });
    expect(JSON.stringify(refused)).not.toMatch(/ann|clinic/);
    expect(await quotaOf(server, bob)).toMatchObject({ of: 'server', limit: 2, left: 0 });
  });

  it('counts on after a restart, and two servers on one database never let both of two starts through', async () => {
    const first = open(['clinic'], perUser(1));
    const ann = await first.signUp('ann@example.org');
    const second = open(['clinic'], perUser(1), first);
    const both = await Promise.all([first.call(RUNS, { body: {} }, ann), second.call(RUNS, { body: {} }, ann)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 429]);
    expect(first.jobs.started.length + second.jobs.started.length).toBe(1);
    const again = open(['clinic'], perUser(1), first);
    expect((await startRun(again, ann)).status).toBe(429);
  });

  it('is not counted when it was refused or could not begin', async () => {
    const server = open(['clinic'], perUser(1));
    const [ann, bob] = [await server.signUp('ann@example.org'), await server.signUp('bob@example.org')];
    const left = async () => (await quotaOf(server, ann)).left;

    // Another run is on; of two at one moment, one gets through and the other is refused before it is counted.
    const [mine, theirs] = await Promise.all([server.call(RUNS, { body: {} }, bob), server.call(RUNS, { body: {} }, ann)]);
    expect([mine.status, theirs.status]).toEqual([201, 409]);
    expect((await server.call(RUNS, { body: {} }, ann)).status).toBe(409);
    server.jobs.stop();
    expect((await server.call('/api/cases/nope/runs', { body: {} }, ann)).status).toBe(404);
    expect(await left()).toBe(1);

    // The database is away for a moment.
    const { ensureRun } = server.store;
    server.store.ensureRun = async () => { throw new Error('PostgreSQL is away'); };
    expect((await server.call(RUNS, { body: {} }, ann)).status).toBe(500);
    server.store.ensureRun = ensureRun;
    expect(await left()).toBe(1);

    // run-case refuses to go on, or its process never starts.
    expect((await server.call(RUNS, { body: {} }, ann)).status).toBe(201);
    expect(await left()).toBe(0);
    await server.jobs.endUnbegun();
    expect(await left()).toBe(1);

    expect((await startRun(server, ann)).status).toBe(201); // stopped later: it counts
    expect(await left()).toBe(0);
  });
});

// ------------------------------------------------------------------ a run with everything the later stages need

const gold = (name: string) => JSON.parse(readFileSync(new URL(`../../cases/clinic/gold/${name}.json`, import.meta.url), 'utf8'));
const input = JSON.parse(readFileSync(new URL('../../cases/clinic/input.json', import.meta.url), 'utf8'));
const WHO = { actor: 'reviewer', rationale: 'Checked.' };
const GROUPS = [['C1'], ['C2', 'C3']];

/** The model calls of the stages without a model; `fail` makes the next ones end as a provider that gives nothing usable. */
function fakes() {
  const state = { fail: false };
  const finding = { ruleId: 'LLM-HTTP-ERROR', severity: 'blocking' as const, path: '', message: 'HTTP 500' };
  const quantumDeps: Partial<QuantumDeps> = {
    proposePartitions: async () => (state.fail ? { proposals: [], usage: [], findings: [finding] }
      : { proposals: [{ id: 'LLM-01', groups: GROUPS, title: null, rationale: null, tradeoff: null, evidenceIds: [] }], findings: [], usage: [] }),
    proposeCounts: async () => ({ record: null, findings: [], usage: [] }),
    proposeSurfaces: (async () => ({ record: { interfaces: [], stores: [] }, findings: [], usage: [] })) as never,
  };
  const deploymentDeps: Partial<DeploymentDeps> = {
    extractFacts: async () => ({ facts: [], findings: state.fail ? [finding] : [], usage: null }),
    buildDeployment: async (from, facts, edits, options) => ({ ...(await buildDeployment(from, facts, edits, { ...options, draw: false })), svg: '<svg id="deployment"/>' }),
  };
  const review = { status: 'PROPOSED', revision: 0, callId: 'c1', loop: { iterations: [], stopReason: 'converged' }, providerFindings: [] } as unknown as LlmReviewArtifact;
  return { state, options: { reviewGapMs: 0, quantumDeps, deploymentDeps, runLlmReview: async () => review } };
}

/** What the build of a run stores, on the hand-written records of the clinic case. */
async function built({ store }: ReturnType<typeof testServer>, runId: string) {
  const run = runOf(store, 'clinic', runId);
  await run.writeSummary({ phase: 'build', status: 'done', useCache: false, rows: [] });
  await run.writeJson('0-input/output.json', input);
  await run.writeJson('2-workflows/output.json', gold('2-workflows').analysis);
  for (const step of ['3-components', '4-mapping']) await run.writeJson(`${step}/output.json`, gold(step).output);
  for (const step of ['5-interactions', '6-characteristics']) await run.writeJson(`${step}/rev-0/output.json`, gold(step).output);
  await run.writeJson('model.json', { revision: 0, stopped: 'no_issues', openIssueIds: [], ...gold('model') });
  await run.writeText('diagram.svg', '<svg/>');
}

describe('a run after its start', () => {
  it('gets from the input to the deployment diagram on the one run a user may take', async () => {
    const server = open(['clinic'], { ...fakes().options, ...perUser(1) });
    const ann = await server.signUp('ann@example.org');
    const { run } = (await startRun(server, ann)).body;
    const send = async (path: string, body: unknown = {}) => (await server.call(`${RUNS}/${run}/${path}`, { body }, ann)).status;
    const stored = runOf(server.store, 'clinic', run);
    await stored.writeJson('1-clarify/output.json', { issues: [] });
    await stored.writeSummary({ phase: 'clarify', status: 'done', rows: [] });

    expect(await send('answers', { answers: [] })).toBe(202);
    expect(server.jobs.started.map((j) => j.phase)).toEqual(['clarify', 'build']);
    server.jobs.stop();
    await built(server, run);
    expect(await send('llm-review', { revision: 0 })).toBe(200);
    expect(await send('reviews', { revision: 0, decision: 'accept', comment: 'ok' })).toBe(201);
    expect(await send('quantum/rounds', { ...WHO, keepShared: { D1: true, D2: true } })).toBe(201);
    for (const call of ['partitions', 'count', 'surfaces']) expect(await send(`quantum/${call}`), call).toBe(200);
    expect(await send('quantum/guard', { groups: GROUPS })).toBe(200);
    expect(await send('quantum/selection', { groups: GROUPS, ...WHO })).toBe(201);
    expect(await send('integration')).toBe(201);
    expect(await send('deployment')).toBe(201);
    expect(await stored.text('14-deployment/rev-0/deployment.svg')).toBe('<svg id="deployment"/>');

    expect((await server.users.usesAfter(new Date(0))).map((u) => [u.kind, u.calls, u.counted])).toEqual([
      ['clarify', 0, true], ['build', 0, false], ['call', 3, false], ['call', 1, false], ['call', 1, false], ['call', 1, false], ['call', 1, false],
    ]);
    expect((await startRun(server, ann)).status).toBe(429);
  });

  it('counts once more when it is built again, and is refused over the limit without losing the answers sent before', async () => {
    const server = open(['clinic'], perUser(1));
    const ann = await server.signUp('ann@example.org');
    const { run } = (await startRun(server, ann)).body;
    const stored = runOf(server.store, 'clinic', run);
    await stored.writeJson('1-clarify/output.json', { issues: [{ id: 'I1', question: 'Who may cancel?', requirementIds: [] }] });
    await stored.writeSummary({ phase: 'clarify', status: 'done', rows: [] });
    const answer = (text: string) => server.call(`${RUNS}/${run}/answers`, { body: { answers: [{ issueId: 'I1', answer: text }] } }, ann);
    expect((await answer('The patient.')).status).toBe(202);
    server.jobs.stop();
    await stored.writeSummary({ phase: 'build', status: 'stopped', rows: [] });
    const again = await answer('Staff.');
    expect([again.status, await json(again)]).toEqual([429, { error: 'This would count as one more run, and you have reached your limit of 1 run in 24 hours. It is possible in 24 h.' }]);
    expect((await stored.json('answers.json')).answers).toMatchObject([{ answer: 'The patient.' }]);
    expect(server.jobs.started).toHaveLength(2);
  });

  /** A user with one run, which is built and counted. */
  async function withRun(options: Parameters<typeof testServer>[1]) {
    const server = open(['clinic'], { reviewGapMs: 0, ...perUser(1), ...options });
    const ann = await server.signUp('ann@example.org');
    const { run } = (await startRun(server, ann)).body;
    await built(server, run);
    const send = (path: string, body: unknown = {}) => server.call(`${RUNS}/${run}/${path}`, { body }, ann);
    /** The calls counted beside the build. */
    const calls = async () => (await server.users.usesAfter(new Date(0))).filter((u) => u.kind === 'call').map((u) => u.calls);
    return { server, ann, send, calls };
  }

  it('has its later calls refused with 429 once they are used up, a review by the rounds it may take, and frees the provider', async () => {
    const { server, send, calls } = await withRun(fakes().options);
    for (let i = 0; i < 5; i += 1) expect((await send('llm-review', { revision: 0, maxIterations: 4 })).status).toBe(200);
    const refused = await send('llm-review', { revision: 0, maxIterations: 1 });
    expect([refused.status, (await json(refused)).error]).toEqual([429, 'This would count as one more run, and you have reached your limit of 1 run in 24 hours. It is possible in 24 h.']);
    expect(await calls()).toEqual([4, 4, 4, 4, 4]);
    // The provider is free: another user can start a run at once.
    expect((await startRun(server, await server.signUp('bob@example.org'))).status).toBe(201);
  });

  it('does not count a model call that was refused or could not begin, and counts one the provider was asked for', async () => {
    const { state, options } = fakes();
    let review = async (): Promise<LlmReviewArtifact> => { throw new LlmReviewBlocked('too large', { flags: [], approxTokens: 1, budgetTokens: 1, compaction: 'none' }); };
    const { send, calls } = await withRun({ ...options, runLlmReview: () => review() });
    expect((await send('quantum/partitions')).status).toBe(409); // not accepted yet
    expect((await send('deployment')).status).toBe(409);
    expect((await send('llm-review', { revision: 0 })).status).toBe(422);
    review = async () => { throw new LlmReviewUnavailable('no key'); };
    expect((await send('llm-review', { revision: 0 })).status).toBe(503);
    expect(await calls()).toEqual([]);

    await send('reviews', { revision: 0, decision: 'accept', comment: 'ok' });
    await send('quantum/rounds', WHO);
    const { proposePartitions } = options.quantumDeps;
    options.quantumDeps.proposePartitions = async () => { loadConfig({}); throw new Error('not reached'); };
    const noKey = await send('quantum/partitions');
    expect([noKey.status, (await json(noKey)).error]).toEqual([503, expect.stringContaining('LLM_API_KEY')]);
    expect(await calls()).toEqual([]);

    options.quantumDeps.proposePartitions = async () => { throw new Error('something broke after the call'); };
    expect((await send('quantum/partitions')).status).toBe(503);
    options.quantumDeps.proposePartitions = proposePartitions!;
    state.fail = true;
    expect((await send('quantum/partitions')).status).toBe(502);
    state.fail = false;
    expect((await send('quantum/partitions')).status).toBe(200);
    expect((await send('quantum/partitions')).status).toBe(409); // once per round
    expect(await calls()).toEqual([1, 1, 1]);
    review = async () => { throw new Error('something broke'); };
    expect((await send('llm-review', { revision: 0 })).status).toBe(503);
    expect(await calls()).toEqual([1, 1, 1, 3]);
  });
});
