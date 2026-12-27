import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { LlmConfig } from './config.js';
import { callStructured, type StructuredDeps } from './structured.js';

const KEY = 'sk-SECRET-123';
const Schema = z.strictObject({ items: z.array(z.strictObject({ id: z.enum(['a', 'b']), label: z.string() })) });
const GOOD = { items: [{ id: 'a', label: 'first' }] };

let dir: string;
let cacheDir: string;
let config: LlmConfig;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'llm-art-'));
  cacheDir = mkdtempSync(join(tmpdir(), 'llm-cache-'));
  config = { baseUrl: 'https://example.test/v1', apiKey: KEY, model: 'kimi-k3', timeoutMs: 2000, maxRetries: 2, reasoningEffort: null, maxOutputTokens: 32768, maxCalls: 20 };
});

function completion(content: unknown, extra: { finish_reason?: string; usage?: unknown } = {}): Response {
  return new Response(
    JSON.stringify({
      id: 'cmpl-1',
      object: 'chat.completion',
      model: 'kimi-k3',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: typeof content === 'string' ? content : JSON.stringify(content), reasoning_content: 'thinking...' },
          finish_reason: extra.finish_reason ?? 'stop',
        },
      ],
      usage: extra.usage ?? {
        prompt_tokens: 100,
        completion_tokens: 40,
        total_tokens: 140,
        completion_tokens_details: { reasoning_tokens: 25 },
        prompt_tokens_details: { cached_tokens: 10, cache_write_tokens: 0 },
      },
    }),
    { status: 200 },
  );
}

function httpError(status: number, message: string, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error: { message, type: 'some_error' } }), { status, headers });
}

/** Fake fetch answering with the given responses in order; the last one repeats. */
function fakeFetch(...responses: (() => Response | Promise<Response>)[]) {
  let i = 0;
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    const next = responses[Math.min(i, responses.length - 1)]!;
    i += 1;
    return next();
  });
}

function call(fetchFn: ReturnType<typeof fakeFetch>, overrides: Record<string, unknown> = {}, deps: Partial<StructuredDeps> = {}) {
  return callStructured(
    {
      step: '1-clarify',
      name: 'classify',
      schema: Schema,
      messages: [
        { role: 'system', content: 'You classify.' },
        { role: 'user', content: 'Classify a and b.' },
      ],
      artefactDir: dir,
      ...overrides,
    },
    { config, fetch: fetchFn as unknown as typeof fetch, cacheDir, sleep: async () => {}, budget: { used: 0 }, ...deps },
  );
}

function readJson(name: string): any {
  return JSON.parse(readFileSync(join(dir, name), 'utf8'));
}

function attemptLines(): any[] {
  return readFileSync(join(dir, 'attempts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
}

function ruleIds(result: { findings: { ruleId: string }[] }): string[] {
  return result.findings.map((f) => f.ruleId);
}

describe('llm callStructured (fake fetch)', () => {
  it('1. 200 with valid JSON: data, usage and the three artefacts', async () => {
    const fetchFn = fakeFetch(() => completion(GOOD));
    const result = await call(fetchFn);
    expect(result).toMatchObject({ ok: true, data: GOOD, findings: [], attempts: 1, cached: false });
    expect(result.usage).toEqual({ promptTokens: 100, completionTokens: 40, totalTokens: 140, reasoningTokens: 25, cachedTokens: 10 });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);

    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('https://example.test/v1/chat/completions');
    expect(init!.method).toBe('POST');
    expect((init!.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    const sent = JSON.parse(init!.body as string);
    expect(Object.keys(sent).sort()).toEqual(['max_completion_tokens', 'messages', 'model', 'response_format']);
    expect(sent.max_completion_tokens).toBe(32768);
    expect(sent.response_format).toMatchObject({ type: 'json_schema', json_schema: { name: '1-clarify_classify', strict: true } });
    expect(sent.response_format.json_schema.schema.properties.items.items.properties.id.enum).toEqual(['a', 'b']);

    const request = readJson('request.json');
    expect(request.body).toEqual(sent);
    expect(request.url).toBe('https://example.test/v1/chat/completions');
    const raw = readJson('raw.json');
    expect(raw.status).toBe(200);
    expect(typeof raw.body).toBe('string');
    expect(JSON.parse(raw.body).choices[0].message.content).toBe(JSON.stringify(GOOD));
    expect(raw.ms).toBeGreaterThanOrEqual(0);
    expect(attemptLines()).toEqual([
      expect.objectContaining({ attempt: 1, status: 200, promptTokens: 100, completionTokens: 40, reasoningTokens: 25, error: null }),
    ]);
  });

  it('1a. reads its settings at every call, so a new key counts without a restart', async () => {
    const env = { LLM_BASE_URL: 'https://example.test/v1', LLM_MODEL: 'm', LLM_MAX_CALLS: '9' };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const fetchFn = fakeFetch(() => completion({ items: [] }));
    for (const [sample, key] of ['old key', 'new key'].entries()) {
      vi.stubEnv('LLM_API_KEY', key);
      await call(fetchFn, { sample }, { config: undefined });
    }
    vi.unstubAllEnvs();
    expect(fetchFn.mock.calls.map(([, init]) => (init!.headers as Record<string, string>).Authorization)).toEqual(['Bearer old key', 'Bearer new key']);
  });

  it('1b. sends reasoning_effort only when configured', async () => {
    config.reasoningEffort = 'low';
    const fetchFn = fakeFetch(() => completion(GOOD));
    await call(fetchFn);
    expect(JSON.parse(fetchFn.mock.calls[0]![1]!.body as string).reasoning_effort).toBe('low');
  });

  it('1d. sends no sampling parameters: the provider rejects temperature and top_p, ignores seed (config.ts)', async () => {
    config.reasoningEffort = 'low';
    const fetchFn = fakeFetch(() => completion(GOOD));
    await call(fetchFn);
    const sent = JSON.parse(fetchFn.mock.calls[0]![1]!.body as string);
    for (const name of ['temperature', 'top_p', 'seed']) expect(sent, name).not.toHaveProperty(name);
  });

  it('1c. per-call reasoningEffort and maxOutputTokens override the config and reach request.json', async () => {
    config.reasoningEffort = 'low';
    const fetchFn = fakeFetch(() => completion(GOOD));
    await call(fetchFn, { reasoningEffort: 'high', maxOutputTokens: 4096 });
    const sent = JSON.parse(fetchFn.mock.calls[0]![1]!.body as string);
    expect(sent.reasoning_effort).toBe('high');
    expect(sent.max_completion_tokens).toBe(4096);
    expect(readJson('request.json').body).toMatchObject({ reasoning_effort: 'high', max_completion_tokens: 4096 });
  });

  it('1e. LLM_REASONING_EFFORT=none (local Ollama) wins over a per-call effort', async () => {
    config.reasoningEffort = 'none';
    const fetchFn = fakeFetch(() => completion(GOOD));
    await call(fetchFn, { reasoningEffort: 'high' });
    expect(JSON.parse(fetchFn.mock.calls[0]![1]!.body as string).reasoning_effort).toBe('none');
  });

  it('13b. reasoningEffort and maxOutputTokens are part of the cache key', async () => {
    const fetchFn = fakeFetch(() => completion(GOOD));
    await call(fetchFn);
    expect((await call(fetchFn, { reasoningEffort: 'low' })).cached).toBe(false);
    expect((await call(fetchFn, { reasoningEffort: 'max' })).cached).toBe(false);
    expect((await call(fetchFn, { maxOutputTokens: 1000 })).cached).toBe(false);
    expect(fetchFn).toHaveBeenCalledTimes(4);
    expect((await call(fetchFn, { reasoningEffort: 'low' })).cached).toBe(true);
    expect((await call(fetchFn, { maxOutputTokens: 1000 })).cached).toBe(true);
    // The config default and the same value passed per call are the same request.
    expect((await call(fetchFn, { maxOutputTokens: 32768 })).cached).toBe(true);
    config.reasoningEffort = 'low';
    expect((await call(fetchFn)).cached).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });

  it('2. request.json is written before fetch is called', async () => {
    let existedAtFetch = false;
    const fetchFn = fakeFetch(() => {
      existedAtFetch = existsSync(join(dir, 'request.json')) && !existsSync(join(dir, 'raw.json'));
      return completion(GOOD);
    });
    await call(fetchFn);
    expect(existedAtFetch).toBe(true);
  });

  it('3. the API key never reaches artefacts, cache or findings', async () => {
    const scan = (folder: string) =>
      readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => readFileSync(join(e.parentPath, e.name), 'utf8'))
        .join('\n');

    const ok = await call(fakeFetch(() => completion(GOOD)));
    expect(ok.ok).toBe(true);
    expect(readdirSync(cacheDir).length).toBe(1);

    const failDir = mkdtempSync(join(tmpdir(), 'llm-art-'));
    const failed = await call(fakeFetch(() => httpError(401, `Incorrect API key provided: ${KEY}`)), { artefactDir: failDir, sample: 1 });
    expect(failed.ok).toBe(false);
    expect(ruleIds(failed)).toEqual(['LLM-HTTP-ERROR']);

    const netDir = mkdtempSync(join(tmpdir(), 'llm-art-'));
    const net = await call(fakeFetch(() => { throw new TypeError(`fetch failed for Bearer ${KEY}`); }), { artefactDir: netDir, sample: 2 });
    expect(net.ok).toBe(false);
    expect(ruleIds(net)).toEqual(['LLM-NETWORK-ERROR']);

    for (const text of [scan(dir), scan(failDir), scan(netDir), scan(cacheDir), JSON.stringify([ok, failed, net])]) {
      expect(text).not.toContain(KEY);
      expect(text).not.toContain('Authorization');
    }
    expect(scan(failDir)).toContain('[REDACTED]');
  });

  it('4. fenced content is accepted with LLM-FENCED-JSON', async () => {
    const result = await call(fakeFetch(() => completion('```json\n' + JSON.stringify(GOOD) + '\n```')));
    expect(result).toMatchObject({ ok: true, data: GOOD, attempts: 1 });
    expect(result.findings).toEqual([expect.objectContaining({ ruleId: 'LLM-FENCED-JSON', severity: 'info' })]);
  });

  it('5. non-JSON content: retried maxRetries times, then LLM-NOT-JSON', async () => {
    const fetchFn = fakeFetch(() => completion('Sure! Here is the list: a, b'));
    const sleep = vi.fn(async () => {});
    const result = await call(fetchFn, {}, { sleep });
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ ok: false, attempts: 3, cached: false });
    expect(result.data).toBeUndefined();
    expect(result.findings).toEqual([expect.objectContaining({ ruleId: 'LLM-NOT-JSON', severity: 'blocking' })]);
    expect(result.usage.promptTokens).toBe(300);
    const lines = attemptLines();
    expect(lines.map((l) => l.attempt)).toEqual([1, 2, 3]);
    expect(lines.every((l) => l.status === 200 && /LLM-NOT-JSON/.test(l.error))).toBe(true);
    // Earlier raw responses are kept, not overwritten.
    expect(readdirSync(dir).sort()).toEqual(['attempts.jsonl', 'raw.attempt-1.json', 'raw.attempt-2.json', 'raw.json', 'request.json']);
    expect(readdirSync(cacheDir)).toEqual([]);
  });

  it('5b. bad content then good content succeeds on the retry', async () => {
    const result = await call(fakeFetch(() => completion('{"items": ['), () => completion(GOOD)));
    expect(result).toMatchObject({ ok: true, data: GOOD, attempts: 2, findings: [] });
  });

  it('6. root array gives LLM-NOT-OBJECT', async () => {
    const result = await call(fakeFetch(() => completion([{ id: 'a', label: 'x' }])));
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([expect.objectContaining({ ruleId: 'LLM-NOT-OBJECT', severity: 'blocking' })]);
  });

  it('7. duplicate key in a nested object: finding with path, still ok', async () => {
    const result = await call(fakeFetch(() => completion('{"items":[{"id":"a","label":"x","label":"y"}]}')));
    expect(result.ok).toBe(true);
    expect(result.data).toEqual({ items: [{ id: 'a', label: 'y' }] });
    expect(result.findings).toEqual([
      expect.objectContaining({ ruleId: 'LLM-DUPLICATE-KEY', severity: 'warning', path: '/items/0/label' }),
    ]);
  });

  it('8. HTTP 400/401/403 are not retried and carry the provider message', async () => {
    for (const status of [400, 401, 403]) {
      const fetchFn = fakeFetch(() => httpError(status, 'Invalid schema for response_format'));
      const result = await call(fetchFn, { sample: status });
      expect(fetchFn, String(status)).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ ok: false, attempts: 1 });
      expect(result.findings).toEqual([expect.objectContaining({ ruleId: 'LLM-HTTP-ERROR', severity: 'blocking' })]);
      expect(result.findings[0]!.message).toContain(String(status));
      expect(result.findings[0]!.message).toContain('Invalid schema for response_format');
    }
  });

  it('9. 429 then 200 is retried; 500 forever ends as LLM-HTTP-ERROR', async () => {
    const sleep = vi.fn(async (_ms: number) => {});
    const recovering = fakeFetch(() => httpError(429, 'rate limited', { 'retry-after': '45' }), () => completion(GOOD));
    const ok = await call(recovering, {}, { sleep });
    expect(ok).toMatchObject({ ok: true, data: GOOD, attempts: 2, findings: [] });
    expect(sleep).toHaveBeenCalledWith(45_000);
    expect(attemptLines().map((l) => l.status)).toEqual([429, 200]);

    const down = fakeFetch(() => httpError(500, 'upstream exploded'));
    const failed = await call(down, { sample: 1 });
    expect(down).toHaveBeenCalledTimes(3);
    expect(failed.ok).toBe(false);
    expect(failed.findings).toEqual([expect.objectContaining({ ruleId: 'LLM-HTTP-ERROR', severity: 'blocking' })]);
    expect(failed.findings[0]!.message).toMatch(/500.*upstream exploded/);
  });

  it('9c. 429 waits long enough for a per-minute limit, whatever Retry-After says', async () => {
    // Regression, live run of 15/11/2026 (2-workflows, mama-crm): the account allows 3 requests per minute,
    // the provider said "try again after 1 seconds", and three attempts within 5 seconds all got 429.
    const sleep = vi.fn(async (_ms: number) => {});
    const limited = () => httpError(429, 'request reached organization max RPM: 3, please try again after 1 seconds', { 'retry-after': '1' });
    const recovering = fakeFetch(limited, limited, () => completion(GOOD));
    const ok = await call(recovering, {}, { sleep });
    expect(ok).toMatchObject({ ok: true, data: GOOD, attempts: 3, findings: [] });
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([20_000, 40_000]);

    // No Retry-After header at all: same waits.
    const bare = vi.fn(async (_ms: number) => {});
    await call(fakeFetch(() => httpError(429, 'rate limited'), () => completion(GOOD)), { sample: 1 }, { sleep: bare });
    expect(bare).toHaveBeenCalledWith(20_000);

    // Other retried statuses keep the short backoff and still follow Retry-After.
    const short = vi.fn(async (_ms: number) => {});
    await call(fakeFetch(() => httpError(503, 'busy', { 'retry-after': '2' }), () => httpError(500, 'boom'), () => completion(GOOD)), { sample: 2 }, { sleep: short });
    expect(short.mock.calls.map(([ms]) => ms)).toEqual([2000, 1000]);
  });

  it('9b. a network error is retried and reported without throwing', async () => {
    const fetchFn = fakeFetch(() => { throw new TypeError('fetch failed'); });
    const result = await call(fetchFn);
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([expect.objectContaining({ ruleId: 'LLM-NETWORK-ERROR', severity: 'blocking' })]);
    expect(result.findings[0]!.message).toContain('fetch failed');
  });

  it('10. a hanging fetch ends as LLM-TIMEOUT', async () => {
    config.timeoutMs = 30;
    config.maxRetries = 1;
    const fetchFn = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError')));
        }),
    );
    const result = await call(fetchFn as any);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ ok: false, attempts: 2 });
    expect(result.findings).toEqual([expect.objectContaining({ ruleId: 'LLM-TIMEOUT', severity: 'blocking' })]);
    expect(attemptLines().map((l) => l.status)).toEqual([null, null]);
  });

  it('11. finish_reason length gives LLM-TRUNCATED without retry', async () => {
    const fetchFn = fakeFetch(() => completion('{"items":[{"id":"a","la', { finish_reason: 'length' }));
    const result = await call(fetchFn);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([expect.objectContaining({ ruleId: 'LLM-TRUNCATED', severity: 'blocking' })]);
    expect(readdirSync(cacheDir)).toEqual([]);
  });

  it('12. second call with the same parameters is served from cache', async () => {
    const fetchFn = fakeFetch(() => completion('```json\n' + JSON.stringify(GOOD) + '\n```'));
    const first = await call(fetchFn);
    const secondDir = mkdtempSync(join(tmpdir(), 'llm-art-'));
    const second = await call(fetchFn, { artefactDir: secondDir });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject({ ok: true, data: GOOD, cached: true, attempts: 0 });
    expect(second.findings).toEqual(first.findings);
    expect(second.usage).toEqual(first.usage);
    // The run directory still gets its request and raw artefacts.
    expect(JSON.parse(readFileSync(join(secondDir, 'raw.json'), 'utf8'))).toMatchObject({ status: 200, cached: true });
    expect(existsSync(join(secondDir, 'request.json'))).toBe(true);

    const uncached = await call(fetchFn, { useCache: false });
    expect(uncached.cached).toBe(false);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('13. a different sample, message or schema misses the cache', async () => {
    const fetchFn = fakeFetch(() => completion(GOOD));
    await call(fetchFn);
    expect((await call(fetchFn, { sample: 1 })).cached).toBe(false);
    expect((await call(fetchFn, { messages: [{ role: 'user', content: 'Other.' }] })).cached).toBe(false);
    expect((await call(fetchFn, { schema: z.strictObject({ items: z.array(z.string()) }) })).cached).toBe(false);
    expect(fetchFn).toHaveBeenCalledTimes(4);
    expect((await call(fetchFn, { sample: 1 })).cached).toBe(true);
  });

  it('14. over LLM_MAX_CALLS: LLM-BUDGET, fetch not called', async () => {
    config.maxCalls = 2;
    const budget = { used: 0 };
    const fetchFn = fakeFetch(() => completion(GOOD));
    expect((await call(fetchFn, { sample: 0 }, { budget })).ok).toBe(true);
    expect((await call(fetchFn, { sample: 1 }, { budget })).ok).toBe(true);
    const blocked = await call(fetchFn, { sample: 2 }, { budget });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(blocked).toMatchObject({ ok: false, attempts: 0, cached: false });
    expect(blocked.findings).toEqual([expect.objectContaining({ ruleId: 'LLM-BUDGET', severity: 'blocking' })]);
  });

  it('14b. retries count against the budget', async () => {
    config.maxCalls = 2;
    const fetchFn = fakeFetch(() => httpError(500, 'down'));
    const result = await call(fetchFn);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(ruleIds(result)).toEqual(['LLM-HTTP-ERROR', 'LLM-BUDGET']);
  });

  it('a 200 whose body is not a chat completion is retried, then LLM-BAD-RESPONSE', async () => {
    const fetchFn = fakeFetch(() => new Response('<html>gateway</html>', { status: 200 }));
    const result = await call(fetchFn);
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(result.findings).toEqual([expect.objectContaining({ ruleId: 'LLM-BAD-RESPONSE', severity: 'blocking' })]);
    const noChoices = await call(fakeFetch(() => new Response(JSON.stringify({ id: 'x', choices: [] }), { status: 200 })), { sample: 1 });
    expect(ruleIds(noChoices)).toEqual(['LLM-BAD-RESPONSE']);
  });

  it('a schema outside the provider subset throws before any network call', async () => {
    const fetchFn = fakeFetch(() => completion(GOOD));
    await expect(call(fetchFn, { schema: z.array(z.string()) })).rejects.toThrow(/root/i);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
