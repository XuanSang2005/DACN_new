import { readEnvFile } from '../core/env.js';

// The provider also accepts "medium" (measured 13/11/2026 by eval/clarify-empty.ts, arm E2, on
// step 1 of clinic: 0/10 empty answers against 1/10 for low, but about 14x the reasoning tokens
// and 3x the time). It is deliberately not listed: no step uses it.
// "none" is a provider-level switch for local models (Ollama: reasoning_effort "none" turns thinking
// off). qwen3:4b with thinking on wrote 6k+ reasoning tokens for step 1 of clinic and timed out at
// 240 s twice (01/12/2026); with "none" it answers. Set in .env, it wins over every per-call effort.
export const REASONING_EFFORTS = ['none', 'low', 'high', 'max'] as const;

// No sampling parameters are sent. Probed 29/11/2026 on claude-opus-5-5 through the
// OpenAI-compatible endpoint (reasoning_effort low, strict json_schema): `temperature: 0` and
// `top_p` are rejected with HTTP 400 ("`temperature` is deprecated for this model"); `seed` is
// accepted but ignored (seed 7 three times gave three different outputs, as did no seed). Run-to-run
// variation is handled by replaying the cache instead (run-case replays unless --fresh).
// `reasoning_effort` is accepted there and ignored too, as Anthropic documents for that endpoint (read 29/12/2026:
// platform.claude.com/docs/en/cli-sdks-libraries/libraries/openai-sdk): a Claude model runs at its own default effort,
// `medium` for Opus 5.5, Opus 5.6 and Sonnet 5.6, whatever is set here. Only the native Messages API takes an effort.
// Kimi K3 was not probed (its key is revoked).
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export interface LlmConfig {
  /** Without a trailing slash; the client appends /chat/completions. */
  baseUrl: string;
  /** Only ever placed in the Authorization header. */
  apiKey: string;
  model: string;
  timeoutMs: number;
  maxRetries: number;
  /**
   * null: LLM_REASONING_EFFORT is not set. A call that names no effort of its own then sends none, and the provider's default
   * applies (Kimi K3: max): those of stages 4.4, 4.5 and 4.8. Steps 1-7 name `low` (pipeline/run.ts).
   */
  reasoningEffort: ReasoningEffort | null;
  /** Sent as max_completion_tokens. */
  maxOutputTokens: number;
  /** HTTP calls allowed in one run phase (a process of its own), or in one action of stages 4.4, 4.5 and 4.8; retries included. */
  maxCalls: number;
}

type Env = Record<string, string | undefined>;

/** The smallest context window that leaves room for the stage 4.4 review (pipeline/llm-review.ts). */
const MIN_CONTEXT_TOKENS = 2048;

/** A setting of the environment that is missing or cannot be used: found before anything is sent to the provider. */
export class BadSetting extends Error {}

/** A whole number of the environment; `fallback` when it is not set. The error names the variable, not its value. */
export function integer(env: Env, name: string, fallback: number, min: number): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new BadSetting(`Environment variable ${name} must be an integer >= ${min}.`);
  }
  return value;
}

/** Pure. Error messages name variables and never include their values. */
export function loadConfig(env: Env): LlmConfig {
  const required = ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL'] as const;
  const missing = required.filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    throw new BadSetting(`Missing required environment variable(s): ${missing.join(', ')}. Copy .env.example to .env and fill them in.`);
  }
  const effort = env.LLM_REASONING_EFFORT?.trim() || null;
  if (effort !== null && !(REASONING_EFFORTS as readonly string[]).includes(effort)) {
    throw new BadSetting(`Environment variable LLM_REASONING_EFFORT must be one of ${REASONING_EFFORTS.join(', ')}.`);
  }
  // Only stage 4.4 reads this one, and takes its default for a value it cannot use: `8k` is refused here, like the other numbers.
  integer(env, 'LLM_CONTEXT_TOKENS', MIN_CONTEXT_TOKENS, MIN_CONTEXT_TOKENS);
  return {
    baseUrl: env.LLM_BASE_URL!.trim().replace(/\/+$/, ''),
    apiKey: env.LLM_API_KEY!.trim(),
    model: env.LLM_MODEL!.trim(),
    timeoutMs: integer(env, 'LLM_TIMEOUT_MS', 180_000, 1),
    maxRetries: integer(env, 'LLM_MAX_RETRIES', 2, 0),
    reasoningEffort: effort as ReasoningEffort | null,
    maxOutputTokens: integer(env, 'LLM_MAX_OUTPUT_TOKENS', 32_768, 1),
    // On the largest case run-case makes 15 calls up to the first restructure pass (27/12/2026). A pass makes 3 to 6: patch,
    // remap and concerns, then the scenarios it touched (ADR 0018), the modes of the dependencies it added and the proposals
    // when it moved an operation. So three passes end at 33 at most. 40 leaves room for retries.
    maxCalls: integer(env, 'LLM_MAX_CALLS', 40, 1),
  };
}

/** The settings as `.env` and the environment have them now (core/env.ts): asked for at each call, so a new key works at once. */
export function loadConfigFromProcess(): LlmConfig {
  readEnvFile();
  return loadConfig(process.env);
}

/**
 * Where the endpoint runs, derived from LLM_BASE_URL. ollama: Ollama's port 11434 or "ollama" in the
 * host or path; it cuts a prompt longer than its context window without an error. local: another
 * server on this machine or a private network (LM Studio, llama.cpp), usually with a small window.
 * remote: a cloud provider, which answers an over-long prompt with an error and has a large window.
 */
export type ProviderKind = 'ollama' | 'local' | 'remote';

export function providerKind(baseUrl: string): ProviderKind {
  let url: URL;
  try { url = new URL(baseUrl); } catch { return 'remote'; }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (url.port === '11434' || host.includes('ollama') || /(^|\/)ollama(\/|$)/i.test(url.pathname)) return 'ollama';
  const local = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === 'host.docker.internal'
    || host === '::1' || host === '0.0.0.0' || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^f[cd][0-9a-f]{2}:/.test(host);
  return local ? 'local' : 'remote';
}
