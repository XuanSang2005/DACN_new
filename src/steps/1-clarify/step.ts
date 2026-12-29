import { join } from 'node:path';
import type { AnsweredClarification, ClarificationRecord } from '../../contracts/clarification.js';
import type { Finding } from '../../contracts/finding.js';
import type { SystemInput } from '../../contracts/input.js';
import { moveArtefacts, writeArtefact } from '../../core/artefacts.js';
import type { ReasoningEffort } from '../../llm/config.js';
import { callStructured, type Usage } from '../../llm/structured.js';
import { buildLlmSchema } from './contract.js';
import { normalizeIssues } from './normalize.js';
import { buildMessages } from './prompt.js';
import { type CheckedIssue, checkIssues, emptyResult, type IssueFinding, notAList, retried } from './rules.js';

const STEP = '1-clarify';
/** Where the wrapper's files of an empty first attempt are kept. */
const FIRST_ATTEMPT_DIR = 'empty-attempt-1';
/** Added to `sample` for the retry, so the cache cannot replay the empty answer. */
const RETRY_SAMPLE_OFFSET = 1000;
const isWrapperFile = (name: string) => ['request.json', 'raw.json', 'attempts.jsonl'].includes(name) || /^raw\.attempt-\d+\.json$/.test(name);

export interface ClarifyOptions {
  /** Questions the Solution Architect has already answered; they are not asked again. */
  answered?: readonly AnsweredClarification[];
  /** Where this step's artefacts go (the wrapper writes request.json and raw.json there too). */
  artefactDir: string;
  /** Distinguishes repeated runs of the same prompt in the cache. */
  sample?: number;
  reasoningEffort?: ReasoningEffort;
  /** Passed to the wrapper; false forces new calls (measurements). Default: the wrapper's (true). */
  useCache?: boolean;
}

/** Test seam only. */
export interface ClarifyDeps {
  callStructured: typeof callStructured;
}

export interface ClarifyResult {
  /** False when the LLM wrapper reported a blocking finding or the response has no issue list. */
  ok: boolean;
  issues: ClarificationRecord[];
  findings: Finding[];
  /** Summed over the attempts. */
  usage: Usage;
  /** Summed over the attempts. */
  latencyMs: number;
  /** Calls of the wrapper: 1, or 2 when the first response left no issue (STEP1-RETRIED). */
  attempts: number;
  /** For measuring the empty rate: only a first call that was not replayed from the cache is a new observation. */
  firstAttempt: { cached: boolean; empty: boolean };
}

interface Attempt {
  ok: boolean;
  normalized: unknown[] | null;
  issues: ClarificationRecord[];
  findings: Finding[];
  /** The response was usable but left no issue (STEP1-EMPTY-RESULT). */
  empty: boolean;
  cached: boolean;
  usage: Usage;
  latencyMs: number;
}

const addNullable = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

function addUsage(a: Usage, b: Usage): Usage {
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    reasoningTokens: addNullable(a.reasoningTokens, b.reasoningTokens),
    cachedTokens: addNullable(a.cachedTokens, b.cachedTokens),
  };
}

/**
 * The order the issues are numbered and asked in, so that the CLI, model.json, the diagram and the screens share it: what the
 * component model needs first (report 4.2.2: questions that block the current analysis take priority), then what is needed only
 * later, then what is recorded without a question, so the questions are numbered without a gap. Within each, the order of the
 * response. A need that is `unknown` counts as needed for the component model, as it does for the assumed answers
 * (pipeline/answers.ts), whose order this leaves as it was.
 */
const askingOrder = (kept: readonly CheckedIssue[]): CheckedIssue[] => {
  const turn = ({ issue }: CheckedIssue) => (issue.question === null ? 2 : issue.neededBy === 'later' ? 1 : 0);
  return [...kept].sort((a, b) => turn(a) - turn(b));
};

/**
 * Step 1 (report 4.2): one pass from the validated input, plus the questions
 * already answered, to a list of clarification issues. Does not mutate `input`.
 *
 * When the first response leaves no issue although the input has requirements,
 * the call is repeated once; the files of the first call are kept in
 * `<artefactDir>/empty-attempt-1/`.
 */
export async function clarify(input: SystemInput, options: ClarifyOptions, deps: Partial<ClarifyDeps> = {}): Promise<ClarifyResult> {
  const { artefactDir } = options;
  const answered = options.answered ?? [];
  const requirementIds = [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints].map((r) => r.id);
  const schema = buildLlmSchema(requirementIds);
  const messages = buildMessages(input, answered);
  writeArtefact(artefactDir, 'input.json', { input, answered });

  async function attempt(sample: number | undefined): Promise<Attempt> {
    const response = await (deps.callStructured ?? callStructured)({
      step: STEP,
      name: 'issues',
      schema,
      messages,
      artefactDir,
      ...(sample === undefined ? {} : { sample }),
      ...(options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort }),
      ...(options.useCache === undefined ? {} : { useCache: options.useCache }),
    });
    const { usage, latencyMs, cached } = response;
    if (!response.ok) return { ok: false, normalized: null, issues: [], findings: response.findings, empty: false, cached, usage, latencyMs };

    const normalized = normalizeIssues(response.data);
    const checked = normalized === null ? { kept: [], findings: [notAList()] } : checkIssues(normalized, requirementIds);
    const empty = normalized !== null && checked.kept.length === 0 && requirementIds.length > 0;
    if (empty) checked.findings.push(emptyResult(requirementIds.length));
    const ordered = askingOrder(checked.kept);
    const issues: ClarificationRecord[] = ordered.map(({ issue }, position) => ({ id: `I${position + 1}`, ...issue, raisedBy: STEP, status: 'open', answer: null }));
    // A finding points into the response by `index`; only its record id follows the new order.
    const idByIndex = new Map(ordered.map(({ index }, position) => [index, issues[position]!.id]));
    const stepFindings = checked.findings.map(({ index, ...finding }: IssueFinding): Finding => {
      const recordId = index === null ? undefined : idByIndex.get(index);
      return recordId === undefined ? finding : { ...finding, recordId };
    });
    const findings = [...response.findings, ...stepFindings];
    return { ok: !findings.some((f) => f.severity === 'blocking'), normalized, issues, findings, empty, cached, usage, latencyMs };
  }

  let attempts = 1;
  let result = await attempt(options.sample);
  const firstAttempt = { cached: result.cached, empty: result.empty };
  if (result.empty) {
    const first = result;
    const firstDir = join(artefactDir, FIRST_ATTEMPT_DIR);
    moveArtefacts(artefactDir, FIRST_ATTEMPT_DIR, isWrapperFile);
    writeArtefact(firstDir, 'normalized.json', { issues: first.normalized });
    writeArtefact(firstDir, 'findings.json', first.findings);

    attempts = 2;
    const second = await attempt((options.sample ?? 0) + RETRY_SAMPLE_OFFSET);
    const { index: _index, ...retriedFinding } = retried(FIRST_ATTEMPT_DIR);
    result = { ...second, findings: [retriedFinding, ...second.findings], usage: addUsage(first.usage, second.usage), latencyMs: first.latencyMs + second.latencyMs };
  }

  writeArtefact(artefactDir, 'normalized.json', { issues: result.normalized });
  writeArtefact(artefactDir, 'output.json', { issues: result.issues, attempts });
  writeArtefact(artefactDir, 'findings.json', result.findings);
  return { ok: result.ok, issues: result.issues, findings: result.findings, usage: result.usage, latencyMs: result.latencyMs, attempts, firstAttempt };
}
