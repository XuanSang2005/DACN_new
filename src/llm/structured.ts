import { appendFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { z } from 'zod';
import type { Finding } from '../contracts/finding.js';
import { cacheKey, DEFAULT_CACHE_DIR, readCache, writeCache } from './cache.js';
import { type ChatMessage, chatUrl, postChat } from './client.js';
import { type LlmConfig, loadConfigFromProcess, REASONING_EFFORTS, type ReasoningEffort } from './config.js';
import { parseContent } from './json.js';
import { llmFinding, RULES } from './rules.js';
import { toProviderSchema } from './schema.js';

export type { ChatMessage } from './client.js';

export interface StructuredCall {
  /** Step directory name, e.g. '2-workflows'. */
  step: string;
  /** Name of this call within the step. */
  name: string;
  /** The step's LLM-facing schema; must fit the provider subset (schema.ts). */
  schema: z.ZodType;
  messages: ChatMessage[];
  /** Where request.json, raw.json and attempts.jsonl go. */
  artefactDir: string;
  /** Distinguishes repeated runs of the same prompt in the cache. Default 0. */
  sample?: number;
  /** Default true. */
  useCache?: boolean;
  /** Overrides LLM_REASONING_EFFORT for this call. */
  reasoningEffort?: ReasoningEffort;
  /** Overrides LLM_MAX_OUTPUT_TOKENS for this call; sent as max_completion_tokens. */
  maxOutputTokens?: number;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** null when the provider did not report it. */
  reasoningTokens: number | null;
  cachedTokens: number | null;
}

export interface StructuredResult {
  /** False when any finding is blocking. */
  ok: boolean;
  /** Parsed JSON object, NOT validated against the step's contract. */
  data?: Record<string, unknown>;
  findings: Finding[];
  /** Summed over all attempts of this call. */
  usage: Usage;
  latencyMs: number;
  /** HTTP calls made; 0 for a cache hit or an exhausted budget. */
  attempts: number;
  cached: boolean;
}

/** Test seams. Steps never pass this. */
export interface StructuredDeps {
  config: LlmConfig;
  fetch: typeof fetch;
  cacheDir: string;
  sleep: (ms: number) => Promise<void>;
  /** HTTP calls made so far by the calls that share it; without one, every call of this process does. */
  budget: { used: number };
}

const processBudget = { used: 0 };

const ZERO_USAGE: Usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, reasoningTokens: null, cachedTokens: null };

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function addNullable(a: number | null, b: number | null): number | null {
  return a === null && b === null ? null : (a ?? 0) + (b ?? 0);
}

function addUsage(a: Usage, b: Usage): Usage {
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    reasoningTokens: addNullable(a.reasoningTokens, b.reasoningTokens),
    cachedTokens: addNullable(a.cachedTokens, b.cachedTokens),
  };
}

interface Envelope {
  content: string;
  finishReason: string | null;
  usage: Usage;
}

/** Reads the chat-completion envelope; null when the body is not one. */
function readEnvelope(body: string): Envelope | null {
  let json: any;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  const choice = json?.choices?.[0];
  if (typeof choice !== 'object' || choice === null || typeof choice.message !== 'object' || choice.message === null) return null;
  const u = json.usage ?? {};
  return {
    content: typeof choice.message.content === 'string' ? choice.message.content : '',
    finishReason: typeof choice.finish_reason === 'string' ? choice.finish_reason : null,
    usage: {
      promptTokens: num(u.prompt_tokens) ?? 0,
      completionTokens: num(u.completion_tokens) ?? 0,
      totalTokens: num(u.total_tokens) ?? 0,
      reasoningTokens: num(u.completion_tokens_details?.reasoning_tokens),
      cachedTokens: num(u.prompt_tokens_details?.cached_tokens) ?? num(u.cached_tokens),
    },
  };
}

function providerMessage(body: string): string {
  try {
    const message = JSON.parse(body)?.error?.message;
    if (typeof message === 'string' && message !== '') return message;
  } catch {
    // not JSON: fall through to the raw text
  }
  return body.trim().slice(0, 300) || 'empty response body';
}

function writeJson(dir: string, name: string, value: unknown): void {
  writeFileSync(join(dir, name), JSON.stringify(value, null, 2) + '\n');
}

function done(findings: Finding[], rest: Omit<StructuredResult, 'ok' | 'findings'>): StructuredResult {
  return { ok: !findings.some((f) => f.severity === 'blocking'), findings, ...rest };
}

/**
 * The only function steps call. Sends `messages` with `schema` as a strict
 * json_schema response_format and returns the parsed JSON object.
 *
 * Does not validate content against the step's contract, normalize records or
 * repair JSON. Never throws for LLM or network failures (those are findings);
 * throws only for programming errors: a schema outside the provider subset or
 * missing configuration.
 */
export async function callStructured(call: StructuredCall, deps: Partial<StructuredDeps> = {}): Promise<StructuredResult> {
  const started = Date.now();
  const config = deps.config ?? loadConfigFromProcess();
  const doFetch = deps.fetch ?? fetch;
  const cacheDir = deps.cacheDir ?? DEFAULT_CACHE_DIR;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const budget = deps.budget ?? processBudget;
  const sample = call.sample ?? 0;
  const redact = (text: string) => text.split(config.apiKey).join('[REDACTED]');

  // LLM_REASONING_EFFORT=none switches reasoning off for the provider; steps cannot turn it back on.
  const reasoningEffort = config.reasoningEffort === 'none' ? 'none' : (call.reasoningEffort ?? config.reasoningEffort);
  const maxOutputTokens = call.maxOutputTokens ?? config.maxOutputTokens;
  if (reasoningEffort !== null && !REASONING_EFFORTS.includes(reasoningEffort)) {
    throw new Error(`reasoningEffort must be one of ${REASONING_EFFORTS.join(', ')}.`);
  }
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1) throw new Error('maxOutputTokens must be a positive integer.');

  const schema = toProviderSchema(call.schema);
  const body = {
    model: config.model,
    messages: call.messages,
    response_format: {
      type: 'json_schema',
      json_schema: { name: `${call.step}_${call.name}`.replace(/[^a-zA-Z0-9_-]/g, '_'), strict: true, schema },
    },
    max_completion_tokens: maxOutputTokens,
    ...(reasoningEffort === null ? {} : { reasoning_effort: reasoningEffort }),
  };
  const key = cacheKey({
    model: config.model,
    messages: call.messages,
    schema,
    params: { reasoningEffort, maxOutputTokens },
    sample,
  });
  const request = { step: call.step, name: call.name, sample, cacheKey: key, method: 'POST', url: chatUrl(config.baseUrl), body };
  const elapsed = () => Date.now() - started;

  // 1. Budget.
  if (budget.used >= config.maxCalls) {
    return done([budgetFinding(config.maxCalls)], { usage: ZERO_USAGE, latencyMs: elapsed(), attempts: 0, cached: false });
  }

  mkdirSync(call.artefactDir, { recursive: true });

  // 2. Cache.
  if (call.useCache ?? true) {
    const entry = readCache(cacheDir, key);
    const envelope = entry && readEnvelope(entry.body);
    if (entry && envelope) {
      writeJson(call.artefactDir, 'request.json', request);
      writeJson(call.artefactDir, 'raw.json', { status: entry.status, body: entry.body, ms: entry.ms, receivedAt: entry.createdAt, cached: true });
      const parsed = parseContent(envelope.content);
      return done(parsed.findings, { data: parsed.data, usage: envelope.usage, latencyMs: elapsed(), attempts: 0, cached: true });
    }
  }

  // 3. Request on disk before anything is sent.
  writeJson(call.artefactDir, 'request.json', request);

  let usage = ZERO_USAGE;
  let attempts = 0;
  let failure: Finding = llmFinding(RULES.NETWORK_ERROR, 'No attempt was made.');
  const rawPath = join(call.artefactDir, 'raw.json');

  for (let attempt = 1; attempt <= config.maxRetries + 1; attempt += 1) {
    if (budget.used >= config.maxCalls) {
      return done([failure, budgetFinding(config.maxCalls)], { usage, latencyMs: elapsed(), attempts, cached: false });
    }
    budget.used += 1;
    attempts = attempt;
    if (attempt > 1 && existsSync(rawPath)) renameSync(rawPath, join(call.artefactDir, `raw.attempt-${attempt - 1}.json`));

    // 4. Call, and put the raw response on disk before looking at it.
    const outcome = await postChat({ baseUrl: config.baseUrl, apiKey: config.apiKey, body, timeoutMs: config.timeoutMs, fetch: doFetch });
    const receivedAt = new Date().toISOString();
    if (outcome.kind === 'response') {
      writeJson(call.artefactDir, 'raw.json', { status: outcome.status, body: redact(outcome.body), ms: outcome.ms, receivedAt });
    } else {
      const error = outcome.kind === 'timeout' ? 'timeout' : redact(outcome.message);
      writeJson(call.artefactDir, 'raw.json', { status: null, body: null, ms: outcome.ms, receivedAt, error });
    }

    let retry = true;
    let retryAfterMs: number | null = null;
    let rateLimited = false;
    let envelope: Envelope | null = null;
    let success: { data: Record<string, unknown>; findings: Finding[] } | null = null;

    if (outcome.kind === 'timeout') {
      failure = llmFinding(RULES.TIMEOUT, `No complete response within ${config.timeoutMs} ms (attempt ${attempt}).`);
    } else if (outcome.kind === 'network') {
      failure = llmFinding(RULES.NETWORK_ERROR, `Network error calling the LLM provider: ${redact(outcome.message)}.`);
    } else if (outcome.status < 200 || outcome.status >= 300) {
      failure = llmFinding(RULES.HTTP_ERROR, `LLM provider returned HTTP ${outcome.status}: ${redact(providerMessage(outcome.body))}.`);
      retry = outcome.status === 429 || outcome.status >= 500;
      retryAfterMs = outcome.retryAfterMs;
      rateLimited = outcome.status === 429;
    } else {
      envelope = readEnvelope(outcome.body);
      if (envelope === null) {
        failure = llmFinding(RULES.BAD_RESPONSE, `LLM provider returned HTTP ${outcome.status} but the body is not a chat completion: ${redact(providerMessage(outcome.body))}.`);
      } else {
        usage = addUsage(usage, envelope.usage);
        if (envelope.finishReason === 'length') {
          failure = llmFinding(RULES.TRUNCATED, `Output was cut at the token limit (finish_reason "length") after ${envelope.usage.completionTokens} completion tokens.`);
          retry = false;
        } else {
          const parsed = parseContent(envelope.content);
          if (parsed.data !== undefined) success = { data: parsed.data, findings: parsed.findings };
          else failure = parsed.findings.at(-1)!;
        }
      }
    }

    // 5. One line per attempt.
    appendFileSync(
      join(call.artefactDir, 'attempts.jsonl'),
      JSON.stringify({
        attempt,
        at: receivedAt,
        status: outcome.kind === 'response' ? outcome.status : null,
        ms: outcome.ms,
        finishReason: envelope?.finishReason ?? null,
        promptTokens: envelope?.usage.promptTokens ?? null,
        completionTokens: envelope?.usage.completionTokens ?? null,
        reasoningTokens: envelope?.usage.reasoningTokens ?? null,
        error: success ? null : `${failure.ruleId}: ${failure.message}`,
      }) + '\n',
    );

    // 6. Success: cache and return.
    if (success && outcome.kind === 'response') {
      writeCache(cacheDir, {
        key,
        step: call.step,
        name: call.name,
        model: config.model,
        createdAt: receivedAt,
        status: outcome.status,
        body: redact(outcome.body),
        ms: outcome.ms,
      });
      return done(success.findings, { data: success.data, usage, latencyMs: elapsed(), attempts, cached: false });
    }
    if (!retry) break;
    if (attempt <= config.maxRetries) await sleep(retryDelayMs(attempt, retryAfterMs, rateLimited));
  }

  return done([failure], { usage, latencyMs: elapsed(), attempts, cached: false });
}

/**
 * Wait before attempt `attempt + 1`. A 429 means a per-minute limit (the account allows 3 requests a
 * minute), and the provider's own hint ("try again after 1 seconds") is too short for it: wait 20 s,
 * then 40 s, so the retries together span a full minute. Anything else: Retry-After, or 0.5 s doubling.
 */
function retryDelayMs(attempt: number, retryAfterMs: number | null, rateLimited: boolean): number {
  if (rateLimited) return Math.min(Math.max(retryAfterMs ?? 0, 20_000 * attempt), 60_000);
  return Math.min(retryAfterMs ?? 500 * 2 ** (attempt - 1), 30_000);
}

function budgetFinding(maxCalls: number): Finding {
  return llmFinding(RULES.BUDGET, `The LLM call budget of ${maxCalls} HTTP calls (LLM_MAX_CALLS) is used up; no call was made.`);
}
