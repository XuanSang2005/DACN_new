import type { Finding, Row, RunDetail } from '../api/types';

export interface Failure {
  title: string;
  /** The raw reason: the blocking finding (`RULE-ID: message`), or the line that was recorded when the run ended. */
  message: string;
  /** What to do next, matching what this run still allows. */
  hint: string;
  /** The same reason in plain words, for screens that show the raw one in a details element. */
  reason: string;
  /** The rule ID of the blocking finding, when there is one. */
  code: string | null;
  /**
   * What the run allows: `rebuild`, its step 1 answers sent again (a build that ended without a model); `start-again`, a new run
   * that opens with its answers (it has a model, and that is never overwritten); `new-run`, only a new one from the start.
   */
  recovery: 'rebuild' | 'start-again' | 'new-run';
}

const REJECTED = /HTTP 401|Invalid Authentication/;
const REJECTED_HINT = 'Check LLM_API_KEY and LLM_BASE_URL in .env.';
const NEXT: Record<Failure['recovery'], string> = {
  rebuild: 'This run keeps its step 1 answers: open step 1 and run steps 2–9 again from the bar at the bottom, on the same run.',
  'start-again': 'This run already has a model, and it stays as it is until you change it in the review. To build another one, open step 1 and start a new run with its answers from the bar at the bottom.',
  'new-run': 'This run cannot be continued: start a new run of the case to try again.',
};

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

/** An error as Node prints it: `TypeError: …`, `Error [ERR_X]: …`, `Refused [Error]: …`. Indented, it is part of a stack. */
const ERROR_LINE = /^(?:Uncaught )?(?:\w*Error(?: \[\w+\])?|\w+ \[Error\]):/;

/** A reason without a rule ID that is not an error as Node prints one is already in plain words. */
export function plainReason(code: string | null, message: string): string {
  if (REJECTED.test(message)) return 'The LLM provider rejected the credentials.';
  return PLAIN.find(([pattern]) => code !== null && pattern.test(code))?.[1] ?? (code !== null || ERROR_LINE.test(message) ? 'The run stopped on an error.' : message);
}

/** The first blocking finding of a step, wherever its calls left it. Another step's may be from an earlier build of the run. */
function blockingOf(detail: RunDetail, row: Row): Finding | undefined {
  const dir = row.step.replace(/@rev(\d+)$/, '/rev-$1');
  return detail.findings.filter((g) => g.step === dir || g.step.startsWith(`${dir}/`)).flatMap((g) => g.findings).find((f) => f.severity === 'blocking');
}

/** What was recorded when the run ended (src/store/run-end.ts); null for a run that finished, and for one made before endings were recorded. */
const recordedEnd = (detail: RunDetail): string | null => detail.summary?.error ?? null;

/** For a run without a recorded end: the last error its log shows after its last start (each phase adds to one log). */
function loggedError(log: string): string | null {
  const lines = log.split('\n');
  const start = lines.map((line) => line.startsWith('$ run-case ')).lastIndexOf(true);
  return lines.slice(start + 1).filter((line) => ERROR_LINE.test(line)).at(-1)?.trim() ?? null;
}

/** What ended without a result was only another revision of a model that is drawn (`revisionFailed`, shown by the review card): the run itself is fine. */
const onlyRevision = ({ model, hasSvg, phase, revisionFailed }: RunDetail) =>
  model !== null && hasSvg && model.stopped !== 'blocked' && (phase === 'revise' || !!revisionFailed);

/** Why a run stopped without finishing. Null for a run that is fine. */
export function failureOf(detail: RunDetail): Failure | null {
  if ((detail.state !== 'failed' && detail.state !== 'interrupted') || onlyRevision(detail)) return null;
  // A build that ended without a model takes its answers again (screens/1-clarify/useAnswers.ts `editable`); a clarify phase does not.
  const recovery = detail.model ? 'start-again' : detail.phase === 'build' ? 'rebuild' : 'new-run';
  const rows = detail.summary?.rows ?? [];
  const failed = rows.find((r) => !r.ok);
  const blocking = failed && blockingOf(detail, failed);
  const end = recordedEnd(detail) ?? loggedError(detail.log);
  const last = rows.at(-1);
  const made = (title: string, message: string, code: string | null = null): Failure => ({
    title, message, code, recovery, reason: plainReason(code, message), hint: REJECTED.test(message) ? `${REJECTED_HINT} ${NEXT[recovery]}` : NEXT[recovery],
  });
  if (detail.state === 'interrupted') return made('Run stopped midway', end ?? 'The process of this run is gone: it was stopped, or the server restarted.');
  if (blocking) return made(`Run stopped at step ${failed.step}`, `${blocking.ruleId}: ${blocking.message}`, blocking.ruleId);
  if (failed) return made(`Run stopped at step ${failed.step}`, end ?? 'The step failed; it did not record why.');
  // run-case says in plain words why it cannot start (src/pipeline/run.ts); an error or a signal ended one that had.
  if (end) return made(ERROR_LINE.test(end) || end.startsWith('run-case ') ? 'Run stopped before writing its results' : 'Run could not start', end);
  return last ? made(`Run stopped after step ${last.step}`, `The step gave nothing to go on with: ${last.summary}.`)
    : made('Run stopped before writing its results', 'The run did not record why it ended.');
}
