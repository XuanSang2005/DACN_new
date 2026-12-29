import type {
  CaseBrief, CommentResult, EditsBody, EditsResult, Finding, GuardResponse, IntegrationStatus, Job, LlmReviewArtifact, ResolutionKind, OptionLabel, Providers, QuantumStatus, Quota,
  ReviewAnswer, RoundReviewBody, RunBrief, DeploymentStatus, FactReviewBody, PlacementBody,
  RunDetail, RunHistory, StyleComputeRequest, StyleDecisionRequest, StyleDecisionResult, StyleStatus, User,
} from './types';

// Every call the UI makes to src/server/app.ts. A screen shows something wrong while the response
// is right: the screen. The response itself is wrong: server/app.ts.

/** A refused request: the HTTP status, the server's message and, for a 400, the field it blames. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly field?: string) {
    super(message);
  }
}

/**
 * A failed request as a sentence: what the server said, or that it cannot be reached. Then the browser has words of its own
 * ("Failed to fetch"), or a proxy in front of the server answers 502-504 without a message of ours.
 */
export function problemOf(cause: unknown): string {
  if (!(cause instanceof ApiError) || /^HTTP 50[234]$/.test(cause.message)) return 'The server cannot be reached.';
  return /[.!?…]$/.test(cause.message) ? cause.message : `${cause.message}.`;
}

/** Called when a request outside /api/auth/ answers 401: the session is gone. */
let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (handler: (() => void) | null) => {
  onUnauthorized = handler;
};
const checkSession = (path: string, status: number) => {
  if (status === 401 && !path.startsWith('/api/auth/')) onUnauthorized?.();
};

/**
 * `refusalAsData`: a 422 answer is returned as data instead of thrown, for the calls whose 422 body
 * is a result the screen shows (step 0 findings, a blocked review or decision). Any other refusal throws.
 */
async function request<T>(path: string, init?: { body?: unknown; refusalAsData?: boolean }): Promise<T> {
  const res = await fetch(path, init?.body === undefined
    ? undefined
    : { method: 'POST', body: JSON.stringify(init.body), headers: { 'Content-Type': 'application/json' } });
  checkSession(path, res.status);
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !(res.status === 422 && init?.refusalAsData)) throw new ApiError(data?.error ?? `HTTP ${res.status}`, res.status, data?.field);
  return data as T;
}

const enc = encodeURIComponent;
const runBase = (caseName: string, run: string) => `/api/cases/${enc(caseName)}/runs/${enc(run)}`;
const fileUrl = (caseName: string, run: string, path: string) => `${runBase(caseName, run)}/files/${path.split('/').map(enc).join('/')}`;

export const api = {
  auth: {
    providers: () => request<Providers>('/api/auth/providers'),
    /** Throws an ApiError with status 401 when nobody is signed in. */
    me: () => request<{ user: User }>('/api/auth/me'),
    /** `code`: the invitation code, on a server that asks for one. */
    signup: (body: { email: string; password: string; name?: string; code?: string }) => request<{ user: User }>('/api/auth/signup', { body }),
    login: (body: { email: string; password: string }) => request<{ user: User }>('/api/auth/login', { body }),
    logout: () => request<{ ok: boolean }>('/api/auth/logout', { body: {} }),
    /** A page to navigate to, not a fetch: the server sends the browser on to GitHub. */
    githubUrl: '/api/auth/github',
    /** The same for a new account on a server that asks for an invitation code: sends the code, and returns the address to go to. */
    githubSignup: (code: string) => request<{ url: string }>('/api/auth/github', { body: { code } }),
  },
  /** `busy`: a job runs on the server, even when it is someone else's (then `job` is null). */
  cases: () => request<{ cases: CaseBrief[]; job: Job | null; external: string | null; busy?: boolean }>('/api/cases'),
  /** cases/<case>/input.json as it is on disk. */
  caseInput: (caseName: string) => request<unknown>(`/api/cases/${enc(caseName)}/input`),
  /** Step 0 on a candidate input; nothing is written. */
  checkInput: (input: unknown) => request<{ ok: boolean; findings: Finding[] }>('/api/check-input', { body: { input } }),
  /** Writes a new case once. `error` is set when step 0 blocks it (422); other refusals throw. */
  addCase: (name: string, input: unknown) => request<{ name?: string; error?: string; findings: Finding[] }>('/api/cases', { body: { name, input }, refusalAsData: true }),
  runs: (caseName: string) => request<{ runs: RunBrief[] }>(`/api/cases/${enc(caseName)}/runs`),
  /** Every run of the case with its cost and what it produced, for the history screen. */
  history: (caseName: string) => request<{ runs: RunHistory[] }>(`/api/cases/${enc(caseName)}/history`),
  /** What is left of the runs of a day; null on a server without a limit. */
  quota: () => request<{ quota: Quota | null }>('/api/quota'),
  /** useCache false: every LLM call is new (run-case --fresh); true replays cached responses. */
  startRun: (caseName: string, useCache: boolean) => request<{ run: string }>(`/api/cases/${enc(caseName)}/runs`, { body: { useCache } }),
  run: (caseName: string, run: string) => request<RunDetail>(runBase(caseName, run)),
  /** A JSON artefact of the run, e.g. '5-interactions/rev-1/output.json'; null when the step did not write it. */
  file: async <T,>(caseName: string, run: string, path: string): Promise<T | null> => {
    const url = fileUrl(caseName, run, path);
    const res = await fetch(url);
    checkSession(url, res.status);
    if (res.status === 404) return null;
    if (!res.ok) throw new ApiError(`HTTP ${res.status} for ${path}.`, res.status);
    return (await res.json()) as T;
  },
  /** The address of an artefact, to open it in the browser: JSON, or plain text (console.log, attempts.jsonl). */
  fileUrl,
  answer: (caseName: string, run: string, answers: { issueId: string; answer: string }[]) => request<{ answers: number }>(`${runBase(caseName, run)}/answers`, { body: { answers } }),
  /** A blocked decision (422) comes back with ok false and its findings, not as an error. */
  review: (caseName: string, run: string, body: { revision: number; decision: 'accept' | 'reject'; comment: string }) =>
    request<{ ok: boolean; findings: Finding[] }>(`${runBase(caseName, run)}/reviews`, { body, refusalAsData: true }),
  /** Another revision of the model from edits by hand, at once and without the LLM. Edits that do not fit (422) come back as findings, not as an error. */
  revise: (caseName: string, run: string, body: EditsBody) => request<EditsResult>(`${runBase(caseName, run)}/revisions`, { body, refusalAsData: true }),
  /** The same from a comment: a job makes it (1-3 minutes) while the run is `running`. */
  reviseFromComment: (caseName: string, run: string, body: { base: number; comment: string }) =>
    request<CommentResult>(`${runBase(caseName, run)}/revisions/comment`, { body }),
  /** The drawing of one revision, also an earlier one. */
  revisionSvgUrl: (caseName: string, run: string, revision: number) => `${runBase(caseName, run)}/revisions/${revision}/diagram.svg`,
  /**
   * The guarded review loop of LLM calls; maxIterations 1-4 (default 3). Throws an ApiError when the
   * input guard blocks it (422), when the model gave no usable review (502, the attempt is stored) or is unavailable.
   */
  llmReview: (caseName: string, run: string, body: { revision: number; maxIterations?: number }) =>
    request<{ artifact: LlmReviewArtifact }>(`${runBase(caseName, run)}/llm-review`, { body }),
  /** Stage 4.5 on the run's accepted revision: the current round's prefill, every round, the selection and its recheck. */
  quantum: (caseName: string, run: string) => request<QuantumStatus>(`${runBase(caseName, run)}/quantum`),
  /** Records the current round's review (steps 2-5); the server runs the solver at once. */
  quantumRound: (caseName: string, run: string, body: RoundReviewBody) => request<QuantumStatus>(`${runBase(caseName, run)}/quantum/rounds`, { body }),
  /** One LLM call proposing partitions, once per round; slow (10-40 s). */
  quantumPartitions: (caseName: string, run: string) => request<QuantumStatus>(`${runBase(caseName, run)}/quantum/partitions`, { body: {} }),
  /** One LLM call proposing quantum counts, once per round; slow (10-40 s). */
  quantumCount: (caseName: string, run: string) => request<QuantumStatus>(`${runBase(caseName, run)}/quantum/count`, { body: {} }),
  quantumSurfaces: (caseName: string, run: string) => request<QuantumStatus>(`${runBase(caseName, run)}/quantum/surfaces`, { body: {} }),
  /** The guard on a partition; the latest one of the round is the one a confirmation must match. */
  quantumGuard: (caseName: string, run: string, body: { groups: string[][]; baseOption?: OptionLabel | null }) =>
    request<GuardResponse>(`${runBase(caseName, run)}/quantum/guard`, { body }),
  quantumSelection: (caseName: string, run: string, body: { groups: string[][]; actor: string; rationale: string }) =>
    request<QuantumStatus>(`${runBase(caseName, run)}/quantum/selection`, { body }),
  quantumNextRound: (caseName: string, run: string, feedback: string) =>
    request<QuantumStatus>(`${runBase(caseName, run)}/quantum/next-round`, { body: { feedback } }),
  /** Stage 4.6 on the run's accepted revision: its profile, recommendation, answers and decisions. */
  style: (caseName: string, run: string) => request<StyleStatus>(`${runBase(caseName, run)}/style`),
  /** A new profile and recommendation; without `groups` the quanta are stage 4.5's confirmed selection. Answers start empty. */
  computeStyle: (caseName: string, run: string, body: StyleComputeRequest = {}) =>
    request<StyleStatus>(`${runBase(caseName, run)}/style`, { body }),
  /** The whole list of review card answers; it replaces the one before. */
  answerStyle: (caseName: string, run: string, answers: ReviewAnswer[]) =>
    request<StyleStatus>(`${runBase(caseName, run)}/style/answers`, { body: { answers } }),
  /** A refused decision (422) comes back with ok false and its findings, not as an error. */
  decideStyle: (caseName: string, run: string, body: StyleDecisionRequest) =>
    request<StyleDecisionResult>(`${runBase(caseName, run)}/style/decision`, { body, refusalAsData: true }),
  /** Stage 4.7 on the run's accepted revision: readiness, the last result, resolutions and decisions. */
  integration: (caseName: string, run: string) => request<IntegrationStatus>(`${runBase(caseName, run)}/integration`),
  /** Computes the integration again from the confirmed 4.5 selection and the 4.6 decision; earlier resolutions become STALE when the input changed. */
  computeIntegration: (caseName: string, run: string) => request<IntegrationStatus>(`${runBase(caseName, run)}/integration`, { body: {} }),
  resolveIntegration: (caseName: string, run: string, body: { findingId: string; resolution: ResolutionKind; comment: string }) =>
    request<IntegrationStatus>(`${runBase(caseName, run)}/integration/resolutions`, { body }),
  decideIntegration: (caseName: string, run: string, body: { decision: 'HUMAN_APPROVED' | 'HUMAN_REJECTED'; comment: string }) =>
    request<IntegrationStatus>(`${runBase(caseName, run)}/integration/decision`, { body }),
  systemSvgUrl: (caseName: string, run: string, version: string) => `${runBase(caseName, run)}/integration/system.svg?v=${enc(version)}`,
  systemPumlUrl: (caseName: string, run: string) => `${runBase(caseName, run)}/integration/system.puml`,
  /** Stage 4.8 on the run's accepted revision: facts, model, findings, decisions and the trace. */
  deployment: (caseName: string, run: string) => request<DeploymentStatus>(`${runBase(caseName, run)}/deployment`),
  /** The facts call (slow, 5-30 s) and a new model; reviews and placement edits start empty. */
  computeDeployment: (caseName: string, run: string) => request<DeploymentStatus>(`${runBase(caseName, run)}/deployment`, { body: {} }),
  placeDeployment: (caseName: string, run: string, body: PlacementBody) => request<DeploymentStatus>(`${runBase(caseName, run)}/deployment/placement`, { body }),
  reviewDeploymentFact: (caseName: string, run: string, body: FactReviewBody) => request<DeploymentStatus>(`${runBase(caseName, run)}/deployment/facts`, { body }),
  decideDeployment: (caseName: string, run: string, body: { decision: 'HUMAN_APPROVED' | 'HUMAN_REJECTED'; comment: string }) =>
    request<DeploymentStatus>(`${runBase(caseName, run)}/deployment/decision`, { body }),
  deploymentSvgUrl: (caseName: string, run: string, version: string) => `${runBase(caseName, run)}/deployment.svg?v=${enc(version)}`,
  deploymentPumlUrl: (caseName: string, run: string) => `${runBase(caseName, run)}/deployment.puml`,
  deploymentModelUrl: (caseName: string, run: string, revision: number) => `${runBase(caseName, run)}/files/14-deployment/rev-${revision}/model.json`,
  stopJob: () => request<{ stopped: boolean }>('/api/job/stop', { body: {} }),
  svgUrl: (caseName: string, run: string, version: string) => `${runBase(caseName, run)}/diagram.svg?v=${enc(version)}`,
  pumlUrl: (caseName: string, run: string) => `${runBase(caseName, run)}/diagram.puml`,
};
