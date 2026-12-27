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

  it('tells an artefact that was not written from a request that failed', async () => {
    answer(404, { error: 'not found' });
    expect(await api.file('clinic', 'r1', '2-workflows/output.json')).toBeNull();
    answer(500, { error: 'x' });
    await expect(api.file('clinic', 'r1', '2-workflows/output.json')).rejects.toMatchObject({ status: 500, message: 'HTTP 500 for 2-workflows/output.json.' });
    expect(api.fileUrl('clinic', 'r 1', 'console.log')).toBe('/api/cases/clinic/runs/r%201/files/console.log');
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
