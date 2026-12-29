import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, problemOf } from './client';

// A 422 is data only for the calls whose screens show its body; every other refusal throws.

const answer = (status: number, body: unknown) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })));

afterEach(() => vi.unstubAllGlobals());

describe('api client', () => {
  it('returns the 422 body of a blocked review, style decision or new case', async () => {
    answer(422, { ok: false, findings: [{ ruleId: 'STEP9-X' }] });
    expect(await api.review('clinic', 'r1', { revision: 1, decision: 'accept', comment: '' })).toMatchObject({ ok: false });
    expect(await api.decideStyle('clinic', 'r1', {} as never)).toMatchObject({ ok: false });
    answer(422, { error: 'Step 0 blocks it', findings: [] });
    expect(await api.addCase('x', {})).toEqual({ error: 'Step 0 blocks it', findings: [] });
  });

  it('throws an ApiError with the server message for a 422 of any other call', async () => {
    answer(422, { error: 'The input guard blocked the review.', status: 'BLOCKED_BY_INPUT_GUARD' });
    const refused = api.llmReview('clinic', 'r1', { revision: 1 });
    await expect(refused).rejects.toBeInstanceOf(ApiError);
    await expect(api.llmReview('clinic', 'r1', { revision: 1 })).rejects.toMatchObject({ status: 422, message: 'The input guard blocked the review.' });
    await expect(api.quantumRound('clinic', 'r1', {} as never)).rejects.toMatchObject({ status: 422 });
  });

  it('sends a draft of the model as a whole; what does not fit comes back as data, a run that has gone on as an error', async () => {
    const edits = [{ op: 'drop_relationship' as const, relationshipId: 'REL1' }];
    answer(201, { revision: 4, changes: [], findings: [] });
    expect(await api.revise('clinic', 'r1', { base: 3, note: 'why', edits })).toMatchObject({ revision: 4 });
    expect(vi.mocked(fetch).mock.calls[0]).toEqual(['/api/cases/clinic/runs/r1/revisions', expect.objectContaining({ method: 'POST', body: JSON.stringify({ base: 3, note: 'why', edits }) })]);
    answer(422, { error: 'It does not fit.', findings: [{ ruleId: 'X', path: '/edits/0' }] });
    const refused = await api.revise('clinic', 'r1', { base: 3, note: 'why', edits });
    expect([refused.revision, refused.findings.map((f) => f.path)]).toEqual([undefined, ['/edits/0']]);
    answer(409, { error: 'Revision 3 is not the current one.' });
    await expect(api.revise('clinic', 'r1', { base: 3, note: 'why', edits })).rejects.toMatchObject({ status: 409, message: 'Revision 3 is not the current one.' });
  });

  it('sends a comment to be made into a revision, and knows where the drawing of one is', async () => {
    answer(202, { revision: 4, job: { phase: 'revise' } });
    expect(await api.reviseFromComment('clinic', 'r1', { base: 3, comment: 'Split it.' })).toMatchObject({ revision: 4 });
    expect(vi.mocked(fetch).mock.calls[0]![0]).toBe('/api/cases/clinic/runs/r1/revisions/comment');
    expect(api.revisionSvgUrl('clinic', 'r 1', 3)).toBe('/api/cases/clinic/runs/r%201/revisions/3/diagram.svg');
  });

  it('tells an artefact that was not written from a request that failed', async () => {
    answer(404, { error: 'not found' });
    expect(await api.file('clinic', 'r1', '2-workflows/output.json')).toBeNull();
    answer(500, { error: 'x' });
    await expect(api.file('clinic', 'r1', '2-workflows/output.json')).rejects.toMatchObject({ status: 500, message: 'HTTP 500 for 2-workflows/output.json.' });
    expect(api.fileUrl('clinic', 'r 1', 'console.log')).toBe('/api/cases/clinic/runs/r%201/files/console.log');
  });

  it('sends the invitation code in the body of a POST, never in an address', async () => {
    answer(200, { url: 'https://github.com/login/oauth/authorize' });
    await api.auth.githubSignup('blue-Heron-41');
    await api.auth.signup({ email: 'a@b.co', password: 'secret', code: 'blue-Heron-41' });
    const sent = vi.mocked(fetch).mock.calls;
    expect(sent.map(([path, init]) => [path, init?.method, JSON.parse(String(init?.body)).code])).toEqual([
      ['/api/auth/github', 'POST', 'blue-Heron-41'], ['/api/auth/signup', 'POST', 'blue-Heron-41'],
    ]);
  });

  it('says what failed in words: the server\'s own, or that it cannot be reached', () => {
    expect(problemOf(new ApiError('Something went wrong on the server.', 500))).toBe('Something went wrong on the server.');
    // What the browsers say when there is no answer: "Failed to fetch", "Load failed", "NetworkError when attempting…".
    expect(problemOf(new TypeError('Failed to fetch'))).toBe('The server cannot be reached.');
    // A proxy in front of a server that is away answers for it, without a message of ours.
    expect(problemOf(new ApiError('HTTP 502', 502))).toBe('The server cannot be reached.');
    expect(problemOf(new ApiError('The model call could not be completed: x', 503))).toBe('The model call could not be completed: x.');
    expect(problemOf(new ApiError('HTTP 500', 500))).toBe('HTTP 500.');
  });

  it('throws for other refusals, with the field a 400 blames', async () => {
    answer(400, { error: 'Send the input JSON in the `input` field.', field: 'input' });
    await expect(api.checkInput(undefined)).rejects.toMatchObject({ status: 400, field: 'input' });
    answer(502, { error: 'no usable review' });
    await expect(api.review('clinic', 'r1', { revision: 1, decision: 'accept', comment: '' })).rejects.toMatchObject({ status: 502 });
  });
});
