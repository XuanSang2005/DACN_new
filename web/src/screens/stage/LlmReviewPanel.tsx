import { useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { LlmReviewArtifact } from '../../api/types';
import { useRun } from '../../run/context';
import { Button, cx, Sheet, Spinner } from '../../ui';
import { GuardReport, LoopTimeline } from './LoopTimeline';

const RECOMMENDATION: Record<NonNullable<LlmReviewArtifact['recommendation']>, string> = {
  no_issue_identified: 'No issue identified',
  revision_recommended: 'Revision suggested',
  insufficient_evidence: 'Insufficient evidence',
};
const GATE: Record<string, { text: string; tone: string }> = {
  PASSED: { text: 'Code check passed', tone: 'border-accent text-accent' },
  PASSED_WITH_WARNINGS: { text: 'Passed with warnings', tone: 'border-wait text-wait' },
  FAILED: { text: 'Code check failed', tone: 'border-bad text-bad' },
};
const SEVERITY = { high: 'text-bad', medium: 'text-wait', low: 'text-ink-2' } as const;

/** Stage 4.4 step 1: run the guarded review loop, then read its findings. Details stay folded. */
export function LlmReviewPanel() {
  const { detail, caseName, run, reload } = useRun();
  const [busy, setBusy] = useState(false);
  const [rounds, setRounds] = useState(3);
  const [error, setError] = useState<string | null>(null);
  const review = detail.llmReview?.revision === detail.model?.revision ? detail.llmReview : null;
  const canRun = detail.model !== null && detail.state !== 'running' && !busy;

  async function runReview() {
    if (!detail.model || !canRun) return;
    setBusy(true);
    setError(null);
    try {
      await api.llmReview(caseName, run, { revision: detail.model.revision, maxIterations: rounds });
      await reload();
    } catch (cause) {
      // 422: the input guard blocked the review before any call. 502: the attempt is stored; reload to show it.
      setError(cause instanceof Error ? cause.message : String(cause));
      if (cause instanceof ApiError && cause.status === 502) await reload().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet strip={['LLM review', review?.model ?? 'not run']}>
      <div className="grid gap-3 px-3.5 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="accent" disabled={!canRun} onClick={runReview}>
            {busy ? <><Spinner /> Reviewing (up to {rounds} round{rounds === 1 ? '' : 's'})…</> : review ? 'Run again' : 'Run LLM review'}
          </Button>
          <label className="inline-flex items-center gap-1.5 text-meta text-ink-2">rounds
            <select value={rounds} disabled={busy} onChange={(e) => setRounds(Number(e.target.value))} className="h-[30px] border border-ink bg-sheet px-1.5 font-mono text-meta">
              {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          {busy && <span className="text-meta text-muted">Each round is one LLM call (about 15–60 s).</span>}
        </div>
        {error && <p role="alert" className="m-0 border border-wait px-2.5 py-2 text-meta text-wait">Review not run: {error}</p>}
        {review && <Result review={review} />}
      </div>
    </Sheet>
  );
}

function Result({ review }: { review: LlmReviewArtifact }) {
  if (review.status !== 'PROPOSED') {
    return <div role="status" className="grid gap-1 border border-wait px-2.5 py-2 text-meta text-wait">
      <b>The LLM gave no usable answer.</b>
      {review.providerFindings.slice(0, 3).map((f, i) => <span key={i}>{f.ruleId}: {f.message}</span>)}
    </div>;
  }
  const gate = GATE[review.loop?.gate ?? ''];
  return (
    <div className="grid gap-2.5">
      <div className="flex flex-wrap items-center gap-2 text-meta">
        {gate && <span className={cx('border px-2 py-0.5 font-mono text-tag font-semibold uppercase', gate.tone)}>{gate.text}</span>}
        <b>{review.recommendation ? RECOMMENDATION[review.recommendation] : 'Advisory'}</b>
        <span className="text-muted">· {review.findings.length} finding{review.findings.length === 1 ? '' : 's'} · {review.loop?.iterations.length ?? 1} round{review.loop?.iterations.length === 1 ? '' : 's'} · {((review.call?.latencyMs ?? 0) / 1000).toFixed(0)} s</span>
      </div>
      {review.summary && <p className="m-0 text-ink-2">{review.summary}</p>}
      <ol className="m-0 grid list-none gap-2 p-0">
        {review.findings.map((f, i) => <li key={i} className="grid gap-0.5 border-l-2 border-line pl-2.5 text-meta">
          <span><b className={SEVERITY[f.severity]}>{f.severity.toUpperCase()}</b> · {f.summary}</span>
          <span className="text-ink-2">{f.suggestedAction}</span>
          <span className="font-mono text-tag text-muted">records {f.affectedRecordIds.join(', ') || '–'} · sources {f.citedSourceIds.join(', ') || '–'}</span>
        </li>)}
      </ol>
      <details className="text-meta">
        <summary className="cursor-pointer text-ink-2">How code checked it</summary>
        <div className="mt-2 grid gap-2">
          {review.loop && <LoopTimeline loop={review.loop} />}
          {review.inputGuard && <GuardReport guard={review.inputGuard} />}
          {(review.sourceAudit.droppedReferences?.length ?? 0) > 0 && <span className="text-wait">IDs that do not exist were removed: {[...review.sourceAudit.unknownSourceIds, ...review.sourceAudit.unknownRecordIds].join(', ')}</span>}
          {review.prechecks?.map((c, i) => <span key={i} className="text-ink-2"><span className="font-mono text-tag">{c.code}</span> {c.message}</span>)}
        </div>
      </details>
      <span className="font-mono text-tag text-muted">Advisory: it decides nothing · entailment not measured</span>
    </div>
  );
}
