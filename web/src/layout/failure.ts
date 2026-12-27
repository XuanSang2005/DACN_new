import type { RunDetail } from '../api/types';

export interface Failure {
  title: string;
  /** The raw reason: the blocking finding (`RULE-ID: message`) or the log's Error line. */
  message: string;
  /** What to do next, matching what this run still allows. */
  hint?: string;
  /** The same reason in plain words, for screens that show the raw one in a details element. */
  reason: string;
  /** The rule ID of the blocking finding, when there is one. */
  code: string | null;
  /** What the run allows: send the step 1 answers again (a build that stopped), or only a new run. */
  recovery: 'rebuild' | 'new-run';
}

const AUTH = /HTTP 401|Invalid Authentication|Missing required environment/;
const AUTH_HINT = 'The LLM settings in .env (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL) do not work: a variable is missing or the provider rejected the key. Fix .env, then try again.';
const REBUILD_HINT = 'This run keeps its step 1 answers: open step 1 and run steps 2–9 again from the bar at the bottom, on the same run.';
const NEW_RUN_HINT = 'This run cannot be continued: start a new run of the case to try again.';

/** A rule ID of the LLM wrapper (src/llm/rules.ts) or a step, in words a Solution Architect can act on. */
const PLAIN: [RegExp, string][] = [
  [/^LLM-NETWORK-ERROR$/, 'The pipeline could not reach the LLM provider (a network error).'],
  [/^LLM-TIMEOUT$/, 'The LLM provider did not answer in time.'],
  [/^LLM-HTTP-ERROR$/, 'The LLM provider refused the request.'],
  [/^LLM-BUDGET$/, 'The run used up its limit of LLM calls (LLM_MAX_CALLS).'],
  [/^LLM-TRUNCATED$/, 'The LLM answer was cut off at the token limit.'],
  [/^LLM-/, 'The LLM answer could not be read.'],
  [/^STEP\d+-/, 'A step found a problem it cannot go past.'],
];

export function plainReason(code: string | null, message: string): string {
  if (AUTH.test(message)) return 'The LLM provider rejected the credentials, or a setting is missing.';
  return PLAIN.find(([pattern]) => code !== null && pattern.test(code))?.[1] ?? 'The run stopped on an error.';
}

/**
 * Why a run stopped without finishing: the failed step's blocking finding or, for a crash, the
 * Error line of its log. Null for a run that is fine.
 */
export function failureOf(detail: RunDetail): Failure | null {
  if (detail.state !== 'failed' && detail.state !== 'interrupted') return null;
  // A build phase that stopped takes its answers again (screens/1-clarify/useAnswers.ts `editable`); a clarify phase does not.
  const recovery = detail.phase === 'build' ? 'rebuild' : 'new-run';
  const next = recovery === 'rebuild' ? REBUILD_HINT : NEW_RUN_HINT;
  // A crash (uncaught error) never writes status: failed, so the run reads as interrupted; its log says why.
  const logError = detail.log.split('\n').reverse().find((l) => /^\s*(Error|\w+Error):/.test(l))?.trim();
  if (detail.state === 'interrupted' && !logError) {
    const message = 'The run-case process is no longer running (it was stopped, or the server restarted).';
    return { title: 'Run stopped midway', message, hint: next, reason: message, code: null, recovery };
  }
  const failed = detail.summary?.rows.find((r) => !r.ok);
  const blocking = detail.findings.flatMap((g) => g.findings).find((f) => f.severity === 'blocking');
  const message = blocking ? `${blocking.ruleId}: ${blocking.message}` : logError ?? 'Unknown error; see the run log (console.log).';
  const code = blocking?.ruleId ?? null;
  return {
    title: failed ? `Run stopped at step ${failed.step}` : 'Run stopped before writing its results',
    message,
    hint: AUTH.test(message) ? `${AUTH_HINT} ${next}` : next,
    reason: plainReason(code, message),
    code,
    recovery,
  };
}
