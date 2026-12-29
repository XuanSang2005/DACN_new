import { fileURLToPath } from 'node:url';
import { reviewedPackage, readReviews, reviewRun } from '../src/pipeline/review-run.js';
import type { QuantumProposal } from '../src/pipeline/quantum-proposal.js';
import { checkPartition, confirmPartition, quantumStatus, recordRound, type RoundReview, runCount, runPartitions } from '../src/pipeline/quantum-run.js';
import { answerStyleCards, computeStyle, decideStyle } from '../src/pipeline/style-run.js';
import { computeIntegration, decideIntegration, resolveFinding } from '../src/pipeline/integration-run.js';
import { computeDeployment, decideDeployment } from '../src/pipeline/deployment-run.js';
import { preferredOption } from '../src/steps/11-quantum/count.js';
import type { ReviewAnswer, ReviewCard } from '../src/steps/12-style/contract.js';
import { type Knowledge, loadKnowledge, pairKey } from '../src/steps/12-style/knowledge.js';
import { RULES as STYLE_RULES } from '../src/steps/12-style/rules.js';
import { answerLevel } from '../src/steps/12-style/step.js';
import { openRunStore } from '../src/store/pg-run-store.js';
import { runOf, type RunHandle } from '../src/store/run-store.js';
import { draftFrom, toRoundRequest } from '../web/src/screens/11-quantum/review-form.js';

// pnpm tsx eval/pipeline-carry.ts <case> <run id> [--fresh]
// Carries a finished run (pnpm run-case) through stages 4.4–4.8 with scripted reviewer decisions, for the
// pipeline evaluation (eval/pipeline-report.ts). Every decision is made by "evaluation script", never by a
// Solution Architect: where a request has an actor field it says so, elsewhere the comment does. The script adds no
// opinion: where a screen has a default it sends that, and a review card gets the answer the data already holds.
//   4.4  accept the final revision (step 9 Human Review); the advisory LLM review is not run.
//   4.5  round 1 as the 4.5 screen sends it when nothing is changed (the DACN prefill, every keep_shared store of step 2
//        confirmed) → LLM partitions → LLM count → guard → confirm the first option that is acceptable and passes the
//        count guard (option A when there is none), else the leader.
//   4.6  compute from the 4.5 selection, with no reason to rank distributed styles for one quantum (ADR 0021).
//        RECOMMENDED: answer every required card with the level the compatibility table gives its pair (so the ranking stays
//        as computed) and approve the top bundle, saying in the outcome when there is no clear winner. NOT_ENOUGH_EVIDENCE:
//        go on without a style, as the main button of the screen does, and say in the outcome on how much of the weight
//        sources rate the style ranked first. INCOMPATIBLE: go on without a style too.
//   4.7  compute; keep every warning outstanding ("evaluation run"); approve.
//   4.8  compute (live facts call); approve.
// A stage that refuses is recorded with its reason; the stages after it are skipped. The outcome of every stage is
// stored in the run as eval/carry.json. LLM calls replay from .cache/llm/ unless --fresh.
// The runs up to fix-sonnet56-* (2026-12-27) were carried by an earlier version, which confirmed no store in 4.5,
// answered every required card fits_naturally and approved the top bundle whatever the evidence behind it.

const ROOT = new URL('../', import.meta.url);
export const ACTOR = 'evaluation script';
const NOTE = `${ACTOR}: scripted decision for the pipeline evaluation, not a Solution Architect decision`;

interface Outcome { stage: string; ok: boolean; note: string; at: string }

async function stage(outcomes: Outcome[], name: string, body: () => Promise<string>): Promise<boolean> {
  try {
    const note = await body();
    outcomes.push({ stage: name, ok: true, note, at: new Date().toISOString() });
    console.log(`  ${name}: ok — ${note}`);
    return true;
  } catch (error) {
    const note = `${(error as Error).constructor.name}: ${(error as Error).message}`;
    outcomes.push({ stage: name, ok: false, note, at: new Date().toISOString() });
    console.log(`  ${name}: REFUSED — ${note}`);
    return false;
  }
}

async function review(run: RunHandle): Promise<string> {
  const pkg = await reviewedPackage(run);
  if (!pkg) throw new Error('The run has no model.json.');
  const last = [...await readReviews(run)].reverse().find((r) => r.revision === pkg.revision);
  if (last?.decision === 'accept') return `revision ${pkg.revision} already accepted (${last.id})`;
  const result = await reviewRun(run, { revision: pkg.revision, decision: 'accept', comment: NOTE });
  if (!result.ok) throw new Error(result.findings.map((f) => f.message).join(' '));
  return `accepted revision ${pkg.revision} (loop stopped: ${pkg.stopped}, open issues: ${pkg.openIssueIds.length})`;
}

/** The review of a 4.5 round as the screen sends it when the reviewer changes nothing (web ReviewForm.tsx). */
export const unchangedRound = (proposal: QuantumProposal, round: number): RoundReview =>
  toRoundRequest({ ...draftFrom(proposal, round === 1, ACTOR), rationale: `${NOTE}; the DACN prefill is taken unchanged, as the 4.5 screen sends it.` }, proposal);

async function quantum(run: RunHandle, useCache: boolean): Promise<string> {
  let status = await quantumStatus(run);
  if (status.selection) return `already confirmed: ${status.selection.id}`;
  let round = status.rounds.at(-1);
  if (!round?.review) {
    if (!status.proposal) throw new Error(status.reason ?? 'Stage 4.5 has no proposal.');
    status = await recordRound(run, unchangedRound(status.proposal, status.currentRound));
  }
  round = status.rounds.at(-1)!;
  if (round.analysis?.search.status !== 'INFEASIBLE' && !round.partitions) status = await runPartitions(run, { useCache });
  round = status.rounds.at(-1)!;
  if (!round.count) status = await runCount(run, { useCache });
  round = status.rounds.at(-1)!;
  const option = preferredOption(round.count?.options ?? []);
  const groups = option?.groups ?? round.options?.leader?.groups;
  if (!groups) throw new Error('No count option and no leader to confirm.');
  const picked = option ? `option ${option.option}` : 'the solver leader';
  const { guard } = await checkPartition(run, { groups, baseOption: option?.option ?? null });
  const confirmed = await confirmPartition(run, { groups, actor: ACTOR, rationale: `${NOTE}; confirmed ${picked}.` });
  return `confirmed ${picked} k=${groups.length}, guard ${guard.status} (${confirmed.selection?.id})`;
}

/** An answer to every required card that repeats what the compatibility table says of its pair. */
export const cardAnswers = (cards: readonly ReviewCard[], k: Knowledge): ReviewAnswer[] =>
  cards.filter((c) => c.required).map((c) => ({
    l1: c.l1, quantumId: c.quantumId, l2: c.proposed, answer: answerLevel(k.compat.get(pairKey(c.l1, c.proposed))!, k),
    reasons: [{ code: 'AGREE', text: NOTE }], confidence: 'guess', scope: 'project', alternative: null, explanation: NOTE,
  }));

export async function style(run: RunHandle): Promise<string> {
  let status = await computeStyle(run);
  const rec = status.recommendation;
  if (!rec) throw new Error('No recommendation.');
  if (rec.state !== 'RECOMMENDED') {
    const why = status.findings.find((f) => f.ruleId === STYLE_RULES.NOT_ENOUGH_EVIDENCE)?.message ?? 'there is no bundle to approve.';
    const r = await decideStyle(run, { decision: 'HUMAN_NO_STYLE', l1: null, comment: `${NOTE}; the result is ${rec.state}: ${why}` });
    return `${rec.state}: went on without a style (${r.record?.id ?? 'not recorded'}): ${why}`;
  }
  const answers = cardAnswers(rec.cards, loadKnowledge());
  if (answers.length) status = await answerStyleCards(run, answers);
  const top = status.recommendation!.bundles[0];
  if (!top) throw new Error('RECOMMENDED without a bundle.');
  const tie = status.findings.find((f) => f.ruleId === STYLE_RULES.NO_CLEAR_WINNER);
  const r = await decideStyle(run, { decision: 'HUMAN_APPROVED', l1: top.l1, comment: NOTE });
  if (!r.ok) throw new Error(r.findings.map((f) => f.message).join(' '));
  const cards = answers.length ? `${answers.length} required card(s) answered as the table rates them` : 'no required card';
  return `RECOMMENDED: ${cards}, approved ${top.l1}${tie ? `, no clear winner: ${tie.message}` : ''} (${r.record?.id})`;
}

async function integration(run: RunHandle): Promise<string> {
  let status = await computeIntegration(run);
  const warnings = status.findings.filter((f) => f.severity === 'warning');
  for (const f of warnings) status = await resolveFinding(run, { findingId: f.id, resolution: 'accepted_outstanding', comment: `evaluation run (${ACTOR})` });
  const blocking = status.findings.filter((f) => f.severity === 'blocking').length;
  status = await decideIntegration(run, { decision: 'HUMAN_APPROVED', comment: NOTE });
  return `${status.output?.connectors.length ?? 0} connectors, ${warnings.length} warning(s) kept outstanding, ${blocking} blocking; approved (${status.decisions.at(-1)?.id})`;
}

async function deployment(run: RunHandle, useCache: boolean): Promise<string> {
  let status = await computeDeployment(run, { useCache });
  status = await decideDeployment(run, { decision: 'HUMAN_APPROVED', comment: NOTE });
  const d = status.decisions.at(-1);
  return `${status.facts.length} facts, ${status.model?.nodes.length ?? 0} nodes; approved ${d?.provisional ? 'as provisional' : ''} (${d?.id})`;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const [caseName, runId] = args.filter((a) => !a.startsWith('--'));
  if (!caseName || !runId) {
    console.error('Usage: pnpm tsx eval/pipeline-carry.ts <case> <run id> [--fresh]');
    return 2;
  }
  const useCache = !args.includes('--fresh');
  process.chdir(fileURLToPath(ROOT));
  const store = await openRunStore();
  try {
    const run = runOf(store, caseName, runId);
    if (!(await run.exists())) {
      console.error(`No run ${caseName}/${runId}.`);
      return 1;
    }
    const outcomes: Outcome[] = [];
    const steps: [string, () => Promise<string>][] = [
      ['4.4', () => review(run)],
      ['4.5', () => quantum(run, useCache)],
      ['4.6', () => style(run)],
      ['4.7', () => integration(run)],
      ['4.8', () => deployment(run, useCache)],
    ];
    let going = true;
    for (const [name, body] of steps) {
      if (!going) {
        outcomes.push({ stage: name, ok: false, note: 'skipped: an earlier stage refused', at: new Date().toISOString() });
        continue;
      }
      // 4.6 is advisory for 4.7 (no approved style makes 4.7 provisional), so a refusal there does not stop the run.
      going = (await stage(outcomes, name, body)) || name === '4.6';
    }
    await run.writeJson('eval/carry.json', { actor: ACTOR, useCache, outcomes });
    return outcomes.every((o) => o.ok) ? 0 : 1;
  } finally {
    await store.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main();
