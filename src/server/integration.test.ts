import { readFileSync, rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { LlmReviewArtifact } from '../pipeline/llm-review.js';
import type { DeploymentDeps } from '../pipeline/deployment-run.js';
import type { QuantumDeps } from '../pipeline/quantum-run.js';
import { buildDeployment } from '../steps/14-deployment/step.js';
import { runOf } from '../store/run-store.js';
import { testServer } from './test-kit.js';

// Stage 4.4/4.5/4.6/4.7/4.8 routes: the guarded model review, the quantum rounds, the style stage, the integration and the deployment stage.

const gold = (name: string) => JSON.parse(readFileSync(new URL(`../../cases/clinic/gold/${name}.json`, import.meta.url), 'utf8'));
const input = JSON.parse(readFileSync(new URL('../../cases/clinic/input.json', import.meta.url), 'utf8'));

let server: ReturnType<typeof testServer>;
let cookie: string;
const call = (path: string, init?: Parameters<typeof server.call>[1]) => server.call(path, init, cookie);
const RUN = '/api/cases/clinic/runs/r1';

const artifact = (overrides: Partial<LlmReviewArtifact> = {}) => ({
  schemaVersion: '1.1.0', status: 'PROPOSED', caseId: 'clinic', runId: 'r1', revision: 0, callId: 'loop-1', createdAt: '2026-12-01T00:00:00.000Z',
  provenance: 'LLM_PROPOSAL', model: 'qwen3:4b', recommendation: 'revision_recommended', summary: 's', findings: [],
  sourceAudit: { unknownSourceIds: [], duplicateSourceIds: [], unknownRecordIds: [], droppedReferences: [], entailment: 'NOT_MEASURED' },
  call: null, providerFindings: [], humanDecision: null,
  loop: { maxIterations: 3, iterations: [], selectedIteration: 1, stopReason: 'converged', gate: 'PASSED', remainingIssues: [] },
  inputGuard: { flags: [], approxTokens: 100, budgetTokens: 9000, compaction: 'none' }, prechecks: [],
  ...overrides,
}) as LlmReviewArtifact;

async function start(options: Parameters<typeof testServer>[1] = {}) {
  server = testServer(['clinic'], { reviewGapMs: 0, ...options });
  cookie = await server.signUp('demo@example.org');
  const userId = (await (await call('/api/auth/me')).json() as any).user.id;
  await server.store.ensureRun('clinic', 'r1', userId);
  const run = runOf(server.store, 'clinic', 'r1');
  await run.writeSummary({ phase: 'build', status: 'done', useCache: false, rows: [] });
  await run.writeJson('0-input/output.json', input);
  await run.writeJson('2-workflows/output.json', gold('2-workflows').analysis);
  await run.writeJson('3-components/output.json', gold('3-components').output);
  await run.writeJson('4-mapping/output.json', gold('4-mapping').output);
  await run.writeJson('5-interactions/rev-0/output.json', gold('5-interactions').output);
  await run.writeJson('6-characteristics/rev-0/output.json', gold('6-characteristics').output);
  await run.writeJson('model.json', { revision: 0, stopped: 'no_issues', openIssueIds: [], ...gold('model') });
  await run.writeText('diagram.svg', '<svg/>');
  return run;
}

afterEach(() => {
  rmSync(server.root, { recursive: true, force: true });
});

describe('model review guard', () => {
  it('refuses malformed bodies with 400 and names the field', async () => {
    await start({ runLlmReview: async () => artifact() });
    for (const body of [{}, { revision: -1 }, { revision: 'x' }, { revision: 0, maxIterations: 9 }, { revision: 0, extra: true }]) {
      const res = await call(`${RUN}/llm-review`, { body });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const res = await call(`${RUN}/llm-review`, { body: { revision: 0, maxIterations: 9 } });
    expect(await res.json()).toMatchObject({ field: 'maxIterations' });
  });

  it('passes maxIterations through and stores the loop result', async () => {
    let asked: unknown;
    const run = await start({ runLlmReview: async (input) => { asked = input.maxIterations; return artifact(); } });
    const res = await call(`${RUN}/llm-review`, { body: { revision: 0, maxIterations: 2 } });
    expect(res.status).toBe(200);
    expect(asked).toBe(2);
    expect(await run.json('10-llm-review/rev-0/output.json')).toMatchObject({ loop: { stopReason: 'converged' } });
  });

  it('answers 502 when the model gave no usable review, and still stores the attempt', async () => {
    const run = await start({ runLlmReview: async () => artifact({
      status: 'UNAVAILABLE', provenance: 'NONE', recommendation: null, summary: null,
      providerFindings: [{ ruleId: 'LLM-TRUNCATED', severity: 'blocking', path: '/', message: 'Output was cut at the token limit' }],
      loop: { maxIterations: 3, iterations: [], selectedIteration: null, stopReason: 'unavailable', gate: 'NOT_RUN', remainingIssues: [] },
    } as Partial<LlmReviewArtifact>) });
    const res = await call(`${RUN}/llm-review`, { body: { revision: 0 } });
    expect(res.status).toBe(502);
    const body = await res.json() as any;
    expect(body).toMatchObject({ status: 'UNAVAILABLE', artifact: { status: 'UNAVAILABLE' } });
    expect(body.error).toContain('cut at the token limit');
    expect(await run.json('10-llm-review/rev-0/output.json')).toMatchObject({ status: 'UNAVAILABLE' });
  });

  it('keeps the review there is when "Run again" gives none, and stores the attempt beside it', async () => {
    let next = artifact({ callId: 'good', summary: 'the first review' });
    const run = await start({ runLlmReview: async () => next });
    expect((await call(`${RUN}/llm-review`, { body: { revision: 0 } })).status).toBe(200);
    next = artifact({ callId: 'bad', status: 'UNAVAILABLE', provenance: 'NONE', recommendation: null, summary: null });
    expect((await call(`${RUN}/llm-review`, { body: { revision: 0 } })).status).toBe(502);
    expect((await (await call(RUN)).json() as any).llmReview).toMatchObject({ callId: 'good', status: 'PROPOSED' });
    expect(await run.json('10-llm-review/rev-0/calls/bad/output.json')).toMatchObject({ status: 'UNAVAILABLE' });
    next = artifact({ callId: 'better' });
    expect((await call(`${RUN}/llm-review`, { body: { revision: 0 } })).status).toBe(200);
    expect(await run.json('10-llm-review/rev-0/output.json')).toMatchObject({ callId: 'better' });
  });

  it('releases the review lock after a 422 or a 503, and refuses a second run while another is busy', async () => {
    const { LlmReviewBlocked, LlmReviewUnavailable } = await import('../pipeline/llm-review.js');
    let mode: 'block' | 'fail' | 'ok' = 'block';
    await start({ runLlmReview: async () => {
      if (mode === 'block') throw new LlmReviewBlocked('too large', { flags: [], approxTokens: 1, budgetTokens: 1, compaction: 'none' });
      if (mode === 'fail') throw new LlmReviewUnavailable('offline');
      return artifact();
    } });
    expect((await call(`${RUN}/llm-review`, { body: { revision: 0 } })).status).toBe(422);
    mode = 'fail';
    expect((await call(`${RUN}/llm-review`, { body: { revision: 0 } })).status).toBe(503);
    mode = 'ok';
    expect((await call(`${RUN}/llm-review`, { body: { revision: 0 } })).status).toBe(200);
  });

  it('allows one review at a time and spaces out starts per user', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await start({ reviewGapMs: 60_000, runLlmReview: async () => { await gate; return artifact(); } });
    const first = call(`${RUN}/llm-review`, { body: { revision: 0 } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await call(`${RUN}/llm-review`, { body: { revision: 0 } })).status).toBe(409);
    release();
    expect((await first).status).toBe(200);
    expect((await call(`${RUN}/llm-review`, { body: { revision: 0 } })).status).toBe(429);
  });

  it('answers 422 with the guard report when the input guard blocks the review', async () => {
    const { LlmReviewBlocked } = await import('../pipeline/llm-review.js');
    await start({ runLlmReview: async () => { throw new LlmReviewBlocked('too large', { flags: [{ code: 'INPUT-TOO-LARGE', severity: 'block', message: 'too large', recordIds: [] }], approxTokens: 99999, budgetTokens: 9000, compaction: 'workflows+scenarios+criteria' }); } });
    const res = await call(`${RUN}/llm-review`, { body: { revision: 0 } });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ status: 'BLOCKED_BY_INPUT_GUARD', inputGuard: { approxTokens: 99999 } });
  });

  it('caps Human Review comments and Solution Architect answers', async () => {
    await start();
    expect((await call(`${RUN}/reviews`, { body: { revision: 0, decision: 'accept', comment: 'x'.repeat(4001) } })).status).toBe(400);
    expect((await call(`${RUN}/answers`, { body: { answers: [{ issueId: 'I1', answer: 'x'.repeat(4001) }] } })).status).toBe(400);
  });

  it('refuses a body above the size limit with 413', async () => {
    await start();
    const res = await call('/api/check-input', { body: { input: 'x'.repeat(2 * 1024 * 1024 + 10) } });
    expect(res.status).toBe(413);
  });

  it('refuses a declared Content-Length above the limit without reading the body', async () => {
    await start();
    const res = await server.app.request('/api/check-input', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': String(2 * 1024 * 1024 + 1), Cookie: cookie }, body: '{}',
    });
    expect(res.status).toBe(413);
  });

  /** A chunked body (no Content-Length), as an anonymous client could send it. */
  const chunked = (chunks: number, chunkBytes: number) => {
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= chunks) return controller.close();
        sent += 1;
        controller.enqueue(new Uint8Array(chunkBytes).fill(0x20));
      },
    });
    return { stream, sent: () => sent };
  };

  it('stops reading a chunked body as soon as it passes the limit, before sign-in is checked', async () => {
    await start();
    const body = chunked(1000, 64 * 1024); // 64 MB offered
    const res = await server.app.request(new Request('http://localhost/api/check-input', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body.stream, duplex: 'half',
    } as RequestInit));
    expect(res.status).toBe(413);
    expect(body.sent()).toBeLessThan(40); // ~2 MB read, not 64 MB
  });

  it('passes a small chunked body on to the route', async () => {
    await start();
    const text = JSON.stringify({ revision: 0, maxIterations: 9 });
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode(text)); controller.close(); } });
    const res = await server.app.request(new Request(`http://localhost${RUN}/llm-review`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: stream, duplex: 'half',
    } as RequestInit));
    expect(res.status).toBe(400); // the route read the body and refused maxIterations
    expect(await res.json()).toMatchObject({ field: 'maxIterations' });
  });
});

describe('one talk with the provider at a time (docs/adr/0004, 7)', () => {
  const BUSY = 'Another run is in progress. Try again when it has finished.';
  /** Every route that calls the model in the server itself: 4.4, 4.5 and 4.8. */
  const STAGE_CALLS = [['llm-review', { revision: 0 }], ['quantum/partitions', {}], ['quantum/count', {}], ['quantum/surfaces', {}], ['deployment', {}]] as const;

  it('refuses the model calls of the stages while a run is on, the server\'s own or one from the command line', async () => {
    let asked = 0;
    const deps = { proposePartitions: async () => { asked += 1; throw new Error('called'); } };
    await start({ runLlmReview: async () => { asked += 1; return artifact(); }, quantumDeps: deps as never, commandOf: async (pid) => (pid === 4242 ? ['node', 'run-case.ts', 'clinic'] : null) });
    server.jobs.start({ caseName: 'mama-crm', runId: 'x', phase: 'clarify', useCache: true });
    const refuse = async (when: string) => {
      for (const [path, body] of STAGE_CALLS) {
        const res = await call(`${RUN}/${path}`, { body });
        expect([res.status, (await res.json() as any).error], `${path} ${when}`).toEqual([409, BUSY]);
      }
    };
    await refuse('beside a job');
    server.jobs.stop();
    const cli = runOf(server.store, 'clinic', 'cli');
    await cli.writeSummary({ status: 'running', pid: 4242 });
    await refuse('beside a CLI run');
    await cli.writeSummary({ status: 'done', pid: 4242 });
    expect(asked).toBe(0);
    expect((await call(`${RUN}/llm-review`, { body: { revision: 0 } })).status).toBe(200);
  });

  it('refuses a run while a stage talks to the model, and says that the server is busy', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await start({ runLlmReview: async () => { await gate; return artifact(); } });
    const review = call(`${RUN}/llm-review`, { body: { revision: 0 } });
    await expect.poll(async () => (await (await call('/api/cases')).json() as any).busy).toBe(true);
    const refused = await call('/api/cases/clinic/runs', { body: {} });
    expect([refused.status, await refused.json()]).toEqual([409, { error: BUSY, job: null }]);
    expect(server.jobs.started).toEqual([]);
    expect(await server.store.listRuns('clinic')).toEqual(['r1']);
    release();
    expect((await review).status).toBe(200);
    expect((await (await call('/api/cases')).json() as any).busy).toBe(false);
    expect((await call('/api/cases/clinic/runs', { body: {} })).status).toBe(201);
  });
});

describe('quantum routes (stage 4.5)', () => {
  const WHO = { actor: 'reviewer', rationale: 'Checked.' };

  /** Fakes of the two LLM calls; `mode` switches them to a provider failure or a crash. */
  function fakeDeps() {
    const state = { mode: 'ok' as 'ok' | 'fail' | 'throw', useCache: [] as (boolean | undefined)[] };
    const deps: Partial<QuantumDeps> = {
      proposePartitions: async (_ctx, options) => {
        state.useCache.push(options.useCache);
        if (state.mode === 'throw') throw new Error('LLM_API_KEY is not set');
        if (state.mode === 'fail') return { proposals: [], usage: [], findings: [{ ruleId: 'LLM-HTTP-ERROR', severity: 'blocking', path: '', message: 'HTTP 429' }] };
        return { proposals: [{ id: 'LLM-01', groups: [['C1'], ['C2', 'C3']], title: null, rationale: null, tradeoff: null, evidenceIds: [] }], findings: [], usage: [] };
      },
      proposeCounts: async () => ({ record: null, findings: [], usage: [] }),
    };
    return { deps, state };
  }

  it('records a round on the accepted revision only, and refuses bad bodies and a second record', async () => {
    await start();
    expect(await (await call(`${RUN}/quantum`)).json()).toMatchObject({ revision: 0, accepted: false, proposal: null });
    expect((await call(`${RUN}/quantum/rounds`, { body: WHO })).status).toBe(409);
    expect((await call(`${RUN}/reviews`, { body: { revision: 0, decision: 'accept', comment: 'ok' } })).status).toBe(201);

    const status = await (await call(`${RUN}/quantum`)).json() as any;
    expect(status).toMatchObject({ accepted: true, currentRound: 1, maxRounds: 5, proposal: { edges: expect.any(Array) } });
    for (const body of [{}, { actor: 'a' }, { ...WHO, extra: 1 }, { ...WHO, modes: { REL1: 'MAYBE' } }]) {
      expect((await call(`${RUN}/quantum/rounds`, { body })).status, JSON.stringify(body)).toBe(400);
    }
    const unknown = await call(`${RUN}/quantum/rounds`, { body: { ...WHO, modes: { REL9: 'SYNC' } } });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ error: expect.stringContaining('REL9') });
    expect((await call(`${RUN}/quantum/guard`, { body: { groups: [['C1', 'C2', 'C3']] } })).status).toBe(409);

    const recorded = await call(`${RUN}/quantum/rounds`, { body: { ...WHO, keepShared: { D1: true } } });
    expect(recorded.status).toBe(201);
    expect(await recorded.json()).toMatchObject({ rounds: [{ round: 1, analysis: { search: { status: 'OPTIMAL' } }, options: { leader: expect.any(Object) } }] });
    const again = await call(`${RUN}/quantum/rounds`, { body: WHO });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: expect.stringContaining('already recorded') });
  });

  it('runs the LLM calls once per round with the run’s cache setting, and maps provider failures to JSON errors', async () => {
    const { deps, state } = fakeDeps();
    await start({ quantumDeps: deps });
    await call(`${RUN}/reviews`, { body: { revision: 0, decision: 'accept', comment: 'ok' } });
    expect((await call(`${RUN}/quantum/partitions`, { body: {} })).status).toBe(409);
    await call(`${RUN}/quantum/rounds`, { body: WHO });
    expect((await call(`${RUN}/quantum/partitions`, { body: { x: 1 } })).status).toBe(400);

    state.mode = 'fail';
    const failed = await call(`${RUN}/quantum/partitions`, { body: {} });
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({ error: expect.stringContaining('HTTP 429'), findings: [{ ruleId: 'LLM-HTTP-ERROR' }] });
    state.mode = 'throw';
    const crashed = await call(`${RUN}/quantum/partitions`, { body: {} });
    expect(crashed.status).toBe(503);
    expect(await crashed.json()).toMatchObject({ error: expect.stringContaining('LLM_API_KEY'), status: 'UNAVAILABLE' });

    state.mode = 'ok';
    const done = await call(`${RUN}/quantum/partitions`, { body: {} });
    expect(done.status).toBe(200);
    expect(state.useCache).toEqual([false, false, false]); // the run was started with useCache: false
    expect(await done.json()).toMatchObject({ rounds: [{ partitions: { summary: { llmValid: 1 } }, options: { llm: [{ llmIds: ['LLM-01'] }] } }] });
    expect((await call(`${RUN}/quantum/partitions`, { body: {} })).status).toBe(409);

    const counted = await call(`${RUN}/quantum/count`, { body: {} });
    expect(counted.status).toBe(200);
    expect((await counted.json() as any).rounds[0].count.options.length).toBeGreaterThan(0);
  });

  it('guards, confirms only a fresh guard, starts a new round, and 4.6 takes the confirmed selection', async () => {
    const run = await start({ quantumDeps: fakeDeps().deps });
    const characteristics = gold('6-characteristics').output;
    characteristics.characteristics = characteristics.characteristics.map((c: { quality: string }) => (c.quality === 'performance' ? { ...c, architectural: true } : c));
    await run.writeJson('6-characteristics/rev-0/output.json', characteristics);
    await call(`${RUN}/reviews`, { body: { revision: 0, decision: 'accept', comment: 'ok' } });
    await call(`${RUN}/quantum/rounds`, { body: WHO });
    await call(`${RUN}/quantum/count`, { body: {} });
    const groups = [['C1'], ['C2', 'C3']];

    for (const body of [{}, { groups: [] }, { groups: 'C1' }, { groups, baseOption: 'D' }]) {
      expect((await call(`${RUN}/quantum/guard`, { body })).status, JSON.stringify(body)).toBe(400);
    }
    const guarded = await call(`${RUN}/quantum/guard`, { body: { groups } });
    expect(guarded.status).toBe(200);
    const { guard } = await guarded.json() as any;
    expect(guard).toMatchObject({ status: expect.stringMatching(/^PASSED/), digest: expect.any(String) });

    expect((await call(`${RUN}/quantum/selection`, { body: { groups } })).status).toBe(400);
    const stale = await call(`${RUN}/quantum/selection`, { body: { groups: [['C1', 'C2', 'C3']], ...WHO } });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: expect.stringContaining('Run the guard again') });
    const confirmed = await call(`${RUN}/quantum/selection`, { body: { groups, ...WHO } });
    expect(confirmed.status).toBe(201);
    expect(await confirmed.json()).toMatchObject({ selection: { round: 1, groups }, recheck: { status: 'CURRENT' } });

    const style = await call(`${RUN}/style`, { body: {} });
    expect(style.status).toBe(201);
    expect(await style.json()).toMatchObject({ profile: { groupsFrom: 'stage_4_5', groups } });

    expect((await call(`${RUN}/quantum/next-round`, { body: { feedback: 'x'.repeat(1501) } })).status).toBe(400);
    expect((await call(`${RUN}/quantum/next-round`, { body: { feedback: '' } })).status).toBe(400);
    const next = await call(`${RUN}/quantum/next-round`, { body: { feedback: 'REL3 is asynchronous.' } });
    expect(next.status).toBe(201);
    expect(await next.json()).toMatchObject({ currentRound: 2, rounds: [{ round: 1 }, { round: 2, feedback: 'REL3 is asynchronous.' }] });
    await call(`${RUN}/quantum/rounds`, { body: { ...WHO, modes: { REL3: 'ASYNC' } } });
    expect((await (await call(`${RUN}/quantum`)).json() as any).recheck.status).toBe('STALE');
    const refused = await call(`${RUN}/style`, { body: {} });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: expect.stringContaining('STALE') });
  });
});

describe('style routes (stage 4.6)', () => {
  it('computes on the accepted revision only, takes card answers and records a decision', async () => {
    const run = await start();
    const characteristics = gold('6-characteristics').output;
    // Performance and not security, so sources rate enough of the weight to recommend a style (ADR 0021).
    const architectural: Record<string, boolean> = { performance: true, security: false };
    characteristics.characteristics = characteristics.characteristics.map((c: { quality: string; architectural: boolean }) => ({ ...c, architectural: architectural[c.quality] ?? c.architectural }));
    await run.writeJson('6-characteristics/rev-0/output.json', characteristics);
    const groups = [['C1'], ['C2', 'C3']];

    expect((await call(`${RUN}/style`, { body: { groups } })).status).toBe(409);
    expect((await call(`${RUN}/reviews`, { body: { revision: 0, decision: 'accept', comment: 'ok' } })).status).toBe(201);
    for (const body of [{ groups: [] }, { groups: [[]] }, { groups: 'C1' }, { extra: 1 },
      { groups, distributed: 'why' }, { groups, distributed: {} }, { groups, distributed: { reason: ' ' } }, { groups, distributed: { reason: 'x'.repeat(1001) } }]) {
      expect((await call(`${RUN}/style`, { body })).status, JSON.stringify(body)).toBe(400);
    }
    // No confirmed stage 4.5 selection yet and no groups given.
    const noSelection = await call(`${RUN}/style`, { body: {} });
    expect(noSelection.status).toBe(409);
    expect(await noSelection.json()).toMatchObject({ error: expect.stringContaining('no confirmed quantum selection') });

    const computed = await call(`${RUN}/style`, { body: { groups } });
    expect(computed.status).toBe(201);
    const status = await computed.json() as any;
    expect(status).toMatchObject({ revision: 0, accepted: true, profile: { groupsFrom: 'given', groups }, recommendation: { state: 'RECOMMENDED' } });
    expect((await (await call(`${RUN}/style`)).json() as any).recommendation.state).toBe('RECOMMENDED');

    const card = status.recommendation.cards[0];
    const answer = { l1: card.l1, quantumId: card.quantumId, l2: card.proposed, answer: 'fits_naturally', reasons: [{ code: 'AGREE' }], confidence: 'very_sure', scope: 'project' };
    const answered = await call(`${RUN}/style/answers`, { body: { answers: [answer] } });
    expect(answered.status).toBe(200);
    expect((await answered.json() as any).answers).toHaveLength(1);

    const refused = await call(`${RUN}/style/decision`, { body: { decision: 'HUMAN_APPROVED', l1: null } });
    expect(refused.status).toBe(422);
    const approved = await call(`${RUN}/style/decision`, { body: { decision: 'HUMAN_APPROVED', l1: status.recommendation.bundles[0].l1, comment: 'ok' } });
    expect(approved.status).toBe(201);
    expect((await approved.json() as any).status.decisions).toHaveLength(1);

    // One quantum: the distributed styles are ranked only with the architect's reason.
    const one = async (distributed?: { reason: string }) => (await (await call(`${RUN}/style`, { body: { groups: [['C1', 'C2', 'C3']], distributed } })).json() as any).recommendation;
    expect((await one()).s1.notConsidered.reason).toBe('ONE_QUANTUM');
    expect((await one({ reason: 'Released apart.' })).assumptions).toContain('DISTRIBUTED_WITH_ONE_QUANTUM: Released apart.');
  });
});

describe('integration routes (stage 4.7)', () => {
  const WHO = { actor: 'reviewer', rationale: 'Checked.' };
  const groups = [['C1'], ['C2', 'C3']];

  it('computes on a confirmed 4.5 selection, takes resolutions and refuses bad bodies and early decisions', async () => {
    const run = await start();
    expect(await (await call(`${RUN}/integration`)).json()).toMatchObject({ revision: 0, accepted: false, output: null });
    expect((await call(`${RUN}/integration/system.svg`)).status).toBe(404);
    expect((await call(`${RUN}/integration`, { body: {} })).status).toBe(409);
    await call(`${RUN}/reviews`, { body: { revision: 0, decision: 'accept', comment: 'ok' } });
    const noSelection = await call(`${RUN}/integration`, { body: {} });
    expect(noSelection.status).toBe(409);
    expect(await noSelection.json()).toMatchObject({ error: expect.stringContaining('no confirmed quantum selection') });
    expect((await call(`${RUN}/integration/resolutions`, { body: { findingId: 'F1', resolution: 'resolved_by_change' } })).status).toBe(409);

    await call(`${RUN}/quantum/rounds`, { body: { ...WHO, keepShared: { D1: true, D2: true } } });
    await call(`${RUN}/quantum/guard`, { body: { groups } });
    expect((await call(`${RUN}/quantum/selection`, { body: { groups, ...WHO } })).status).toBe(201);

    expect((await call(`${RUN}/integration`, { body: { extra: 1 } })).status).toBe(400);
    const computed = await call(`${RUN}/integration`, { body: {} });
    expect(computed.status).toBe(201);
    const status = await computed.json() as any;
    expect(status).toMatchObject({ stale: false, output: { quanta: [{ id: 'Q1' }, { id: 'Q2' }], connectors: [{ id: 'X1', kind: 'call' }, { id: 'X2' }] } });
    expect((await (await call(`${RUN}/integration`)).json() as any).output.connectors).toHaveLength(2);
    const puml = await call(`${RUN}/integration/system.puml`);
    expect(puml.status).toBe(200);
    expect(await puml.text()).toContain('Q1 ---> Q2 : X1 call');
    await run.writeText('13-integration/rev-0/system.svg', '<svg id="system"/>'); // PlantUML does not run in tests
    const system = await call(`${RUN}/integration/system.svg`);
    expect(system.headers.get('content-type')).toContain('image/svg+xml');
    expect(system.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data:");
    expect(system.headers.get('x-content-type-options')).toBe('nosniff');

    for (const body of [{}, { findingId: 'F1' }, { findingId: 'F1', resolution: 'maybe' }, { findingId: 'F1', resolution: 'resolved_by_change', x: 1 },
      { findingId: 'F1', resolution: 'accepted_outstanding', comment: 'x'.repeat(4001) }]) {
      expect((await call(`${RUN}/integration/resolutions`, { body })).status, JSON.stringify(body)).toBe(400);
    }
    expect((await call(`${RUN}/integration/resolutions`, { body: { findingId: 'F99', resolution: 'resolved_by_change' } })).status).toBe(400);
    expect((await call(`${RUN}/integration/resolutions`, { body: { findingId: 'F1', resolution: 'accepted_outstanding' } })).status).toBe(400);

    for (const body of [{}, { decision: 'MAYBE' }, { decision: 'HUMAN_APPROVED', l1: 'layered' }]) {
      expect((await call(`${RUN}/integration/decision`, { body })).status, JSON.stringify(body)).toBe(400);
    }
    const early = await call(`${RUN}/integration/decision`, { body: { decision: 'HUMAN_APPROVED', comment: 'ok' } });
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ error: expect.stringContaining('Resolve or keep as outstanding') });

    for (const f of status.findings.filter((x: { severity: string }) => x.severity === 'warning')) {
      expect((await call(`${RUN}/integration/resolutions`, { body: { findingId: f.id, resolution: 'accepted_outstanding', comment: 'Known.' } })).status).toBe(201);
    }
    const approved = await call(`${RUN}/integration/decision`, { body: { decision: 'HUMAN_APPROVED', comment: 'Provisional.' } });
    expect(approved.status).toBe(201);
    expect((await approved.json() as any).decisions).toMatchObject([{ id: 'D1', provisional: true, current: true }]);
  });
});

describe('deployment routes (stage 4.8)', () => {
  const WHO = { actor: 'reviewer', rationale: 'Checked.' };
  /** Stage 4.7 computed on a confirmed 4.5 selection, as 4.8 finds it on a run. */
  async function integrate() {
    const groups = [['C1'], ['C2', 'C3']];
    await call(`${RUN}/quantum/rounds`, { body: { ...WHO, keepShared: { D1: true, D2: true } } });
    await call(`${RUN}/quantum/guard`, { body: { groups } });
    await call(`${RUN}/quantum/selection`, { body: { groups, ...WHO } });
    expect((await call(`${RUN}/integration`, { body: {} })).status).toBe(201);
  }
  const FACT = { id: 'F1', requirementId: 'R5', kind: 'location', appliesTo: 'system', statement: 'Chạy local.', basis: 'explicit', review: 'proposed' } as const;

  /** A fake facts call (`mode` switches to a provider failure or a crash) and a build that does not run PlantUML. */
  function fakeDeps() {
    const state = { mode: 'ok' as 'ok' | 'fail' | 'throw', useCache: [] as (boolean | undefined)[] };
    const deps: Partial<DeploymentDeps> = {
      extractFacts: async (_input, options) => {
        state.useCache.push(options.useCache);
        if (state.mode === 'throw') throw new Error('LLM_API_KEY is not set');
        if (state.mode === 'fail') return { facts: [], usage: null, findings: [{ ruleId: 'LLM-HTTP-ERROR', severity: 'blocking', path: '', message: 'HTTP 429' }] };
        return { facts: [{ ...FACT }], findings: [], usage: null };
      },
      buildDeployment: async (input, facts, edits, options) => ({ ...(await buildDeployment(input, facts, edits, { ...options, draw: false })), svg: '<svg id="deployment"/>' }),
    };
    return { deps, state };
  }

  it('refuses before the revision is accepted and before 4.7 exists; then computes, edits, reviews and decides', async () => {
    const { deps, state } = fakeDeps();
    await start({ deploymentDeps: deps });
    expect((await call(`${RUN}/deployment.puml`)).status).toBe(404);
    expect(await (await call(`${RUN}/deployment`)).json()).toMatchObject({ revision: 0, accepted: false, model: null });
    expect((await call(`${RUN}/deployment`, { body: {} })).status).toBe(409);
    expect((await call(`${RUN}/reviews`, { body: { revision: 0, decision: 'accept', comment: 'ok' } })).status).toBe(201);
    const noIntegration = await call(`${RUN}/deployment`, { body: {} });
    expect(noIntegration.status).toBe(409);
    expect(await noIntegration.json()).toMatchObject({ error: expect.stringContaining('Stage 4.7 has not been computed') });
    await integrate();

    expect((await call(`${RUN}/deployment`, { body: { x: 1 } })).status).toBe(400);
    expect((await call(`${RUN}/deployment/placement`, { body: { artifactId: 'A1', nodeId: 'N1' } })).status).toBe(409);
    state.mode = 'fail';
    const failed = await call(`${RUN}/deployment`, { body: {} });
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({ error: expect.stringContaining('HTTP 429'), findings: [expect.objectContaining({ ruleId: 'LLM-HTTP-ERROR' })] });
    state.mode = 'throw';
    const crashed = await call(`${RUN}/deployment`, { body: {} });
    expect(crashed.status).toBe(503);
    expect(await crashed.json()).toMatchObject({ status: 'UNAVAILABLE', error: expect.stringContaining('LLM_API_KEY') });
    state.mode = 'ok';
    const computed = await call(`${RUN}/deployment`, { body: {} });
    expect(computed.status).toBe(201);
    expect(state.useCache.at(-1)).toBe(false);
    expect(await computed.json()).toMatchObject({ model: { environment: { kind: 'local' }, nodes: [{ id: 'N1' }] }, hasSvg: true });
    const svg = await call(`${RUN}/deployment.svg`);
    expect(svg.headers.get('content-type')).toContain('image/svg+xml');
    expect(await svg.text()).toBe('<svg id="deployment"/>');
    expect(svg.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data:");
    expect(svg.headers.get('x-content-type-options')).toBe('nosniff');
    const puml = await call(`${RUN}/deployment.puml`);
    expect(puml.status).toBe(200);
    expect(await puml.text()).toContain('@startuml');

    for (const body of [{}, { artifactId: 'A1' }, { artifactId: 'A1', nodeId: 'N1', extra: 1 }, { nodeId: 'N1', kind: 'mainframe' }]) {
      expect((await call(`${RUN}/deployment/placement`, { body })).status, JSON.stringify(body)).toBe(400);
    }
    expect((await call(`${RUN}/deployment/placement`, { body: { artifactId: 'A9', nodeId: 'N1' } })).status).toBe(400);
    const moved = await call(`${RUN}/deployment/placement`, { body: { artifactId: 'A1', newNode: { name: 'Booking host', kind: 'physical_host' } } });
    expect(moved.status).toBe(201);
    expect((await moved.json() as any).model.paths[0].connectorIds).toEqual(['X1', 'X2']);

    expect((await call(`${RUN}/deployment/facts`, { body: { factId: 'F1', action: 'maybe' } })).status).toBe(400);
    expect((await call(`${RUN}/deployment/facts`, { body: { factId: 'F7', action: 'accept' } })).status).toBe(400);
    const accepted = await call(`${RUN}/deployment/facts`, { body: { factId: 'F1', action: 'accept' } });
    expect((await accepted.json() as any).facts[0].review).toBe('accepted');

    expect((await call(`${RUN}/deployment/decision`, { body: { decision: 'HUMAN_REJECTED' } })).status).toBe(400);
    expect((await call(`${RUN}/deployment/decision`, { body: { decision: 'HUMAN_APPROVED', comment: 'x'.repeat(4001) } })).status).toBe(400);
    const approved = await call(`${RUN}/deployment/decision`, { body: { decision: 'HUMAN_APPROVED', comment: 'ok' } });
    expect(approved.status).toBe(201);
    expect((await approved.json() as any).decisions).toEqual([expect.objectContaining({ id: 'D1', decision: 'HUMAN_APPROVED', current: true })]);
  });

  it('keeps every placement edit and decision sent at the same moment (one change at a time per run)', async () => {
    const { deps } = fakeDeps();
    const run = await start({ deploymentDeps: deps });
    await call(`${RUN}/reviews`, { body: { revision: 0, decision: 'accept', comment: 'ok' } });
    await integrate();
    expect((await call(`${RUN}/deployment`, { body: {} })).status).toBe(201);

    const edits = await Promise.all(['Host A', 'Host B', 'Host C'].map((name) =>
      call(`${RUN}/deployment/placement`, { body: { artifactId: 'A1', newNode: { name, kind: 'physical_host' } } })));
    expect(edits.map((r) => r.status)).toEqual([201, 201, 201]);
    expect((await run.json('14-deployment/rev-0/placements.json')).edits).toHaveLength(3);

    const decided = await Promise.all(['one', 'two', 'three'].map((comment) =>
      call(`${RUN}/deployment/decision`, { body: { decision: 'HUMAN_REJECTED', comment } })));
    expect(decided.map((r) => r.status)).toEqual([201, 201, 201]);
    const { decisions } = await (await call(`${RUN}/deployment`)).json() as any;
    expect(decisions.map((d: { id: string }) => d.id)).toEqual(['D1', 'D2', 'D3']);
  });
});
