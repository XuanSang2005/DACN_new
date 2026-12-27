import type { Finding, Severity } from '../contracts/finding.js';

// Findings of the LLM wrapper. They describe the transport and the JSON
// envelope only; whether the content fits a step's contract is that step's job.

export const RULES = {
  /** More HTTP calls than LLM_MAX_CALLS in one run phase, or in one action of stages 4.4, 4.5 and 4.8. No network call is made. */
  BUDGET: 'LLM-BUDGET',
  /** HTTP status 4xx/5xx, after retries where the status is retryable. */
  HTTP_ERROR: 'LLM-HTTP-ERROR',
  /** No HTTP response at all (DNS, connection, TLS, reset), after retries. */
  NETWORK_ERROR: 'LLM-NETWORK-ERROR',
  /** HTTP 2xx, but the body is not a chat completion, after retries. */
  BAD_RESPONSE: 'LLM-BAD-RESPONSE',
  /** No complete response within LLM_TIMEOUT_MS, after retries. */
  TIMEOUT: 'LLM-TIMEOUT',
  /** Content is not parseable JSON, after retries. Never repaired. */
  NOT_JSON: 'LLM-NOT-JSON',
  /** Content parses, but the root is not an object. */
  NOT_OBJECT: 'LLM-NOT-OBJECT',
  /** finish_reason says the output was cut at the token limit. Not retried. */
  TRUNCATED: 'LLM-TRUNCATED',
  /** A key appears twice in one object; JSON.parse kept the last value. */
  DUPLICATE_KEY: 'LLM-DUPLICATE-KEY',
  /** Content was wrapped in a Markdown code fence, which was stripped. */
  FENCED_JSON: 'LLM-FENCED-JSON',
} as const;

const SEVERITY: Record<(typeof RULES)[keyof typeof RULES], Severity> = {
  [RULES.BUDGET]: 'blocking',
  [RULES.HTTP_ERROR]: 'blocking',
  [RULES.NETWORK_ERROR]: 'blocking',
  [RULES.BAD_RESPONSE]: 'blocking',
  [RULES.TIMEOUT]: 'blocking',
  [RULES.NOT_JSON]: 'blocking',
  [RULES.NOT_OBJECT]: 'blocking',
  [RULES.TRUNCATED]: 'blocking',
  [RULES.DUPLICATE_KEY]: 'warning',
  [RULES.FENCED_JSON]: 'info',
};

/** `path` is a JSON pointer into the parsed content; '' when the finding is about the whole call. */
export function llmFinding(ruleId: (typeof RULES)[keyof typeof RULES], message: string, path = ''): Finding {
  return { ruleId, severity: SEVERITY[ruleId], path, message };
}
