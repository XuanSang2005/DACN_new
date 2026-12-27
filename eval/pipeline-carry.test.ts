import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkPartition, confirmPartition, quantumStatus, recordRound } from '../src/pipeline/quantum-run.js';
import { loadKnowledge, pairKey } from '../src/steps/12-style/knowledge.js';
import { RULES } from '../src/steps/12-style/rules.js';
import { answerLevel, recommendStyles } from '../src/steps/12-style/step.js';
import { MemoryRunStore } from '../src/store/memory-run-store.js';
import { runOf, type RunHandle } from '../src/store/run-store.js';
import { ACTOR, cardAnswers, style, unchangedRound } from './pipeline-carry.js';

// The scripted reviewer of the evaluation adds no opinion of its own: it records what the screens send when the
// reviewer changes nothing, and answers a card with what the compatibility table already says.

const gold = (name: string) => JSON.parse(readFileSync(new URL(`../cases/clinic/gold/${name}.json`, import.meta.url), 'utf8'));
const k = loadKnowledge();

/** A clinic run accepted at revision 0; `performance` is architectural, on which two distributed styles score the same. */
async function clinicRun(): Promise<RunHandle> {
  const run = runOf(new MemoryRunStore(), 'clinic', 'r1');
  await run.ensure();
  await run.writeJson('0-input/output.json', JSON.parse(readFileSync(new URL('../cases/clinic/input.json', import.meta.url), 'utf8')));
  await run.writeJson('2-workflows/output.json', gold('2-workflows').analysis);
  await run.writeJson('3-components/output.json', gold('3-components').output);
  await run.writeJson('4-mapping/output.json', gold('4-mapping').output);
  const needs = gold('6-characteristics').output;
  needs.characteristics = needs.characteristics.map((c: { quality: string }) => (c.quality === 'performance' ? { ...c, architectural: true } : c));
  await run.writeJson('6-characteristics/rev-0/output.json', needs);
  await run.writeJson('model.json', { revision: 0, stopped: 'no_issues', openIssueIds: [], ...gold('model') });
  await run.writeJson('9-review/reviews.json', { reviews: [{ id: 'V1', revision: 0, decision: 'accept', comment: 'ok', reviewedAt: 'x', stopped: 'no_issues', openIssueIds: [] }] });
  return run;
}

describe('4.5 as the script reviews it', () => {
  it('records round 1 as the screen sends it unchanged: every keep_shared store confirmed, modes and labels as proposed', async () => {
    const run = await clinicRun();
    const proposal = (await quantumStatus(run)).proposal!;
    const review = unchangedRound(proposal, 1);
    expect(review).toEqual({ actor: ACTOR, rationale: expect.stringContaining(ACTOR), keepShared: { D1: true, D2: true }, keepApart: [] });
    const [round] = (await recordRound(run, review)).rounds;
    expect(round!.problem!.problem.stores.filter((s) => s.policy === 'KEEP_SHARED').map((s) => s.id)).toEqual(['D1', 'D2']);
    expect(round!.review!.state).toMatchObject({ edges: proposal.edges, labels: proposal.labels });
  });
});

describe('4.6 as the script reviews it', () => {
  it('has an answer that says exactly what the table says, for every pair a card can propose', () => {
    const usable = [...k.compat].filter(([, c]) => c >= k.params.cMin);
    expect(usable.length).toBeGreaterThan(0);
    expect(usable.filter(([, c]) => k.params.answerValues[answerLevel(c, k)] !== c)).toEqual([]);
  });

  it('answers the required cards with the level of the table, so the result stays the one computed without answers', () => {
    // The quanta of cmp-opus55-biking2-r2: answering fits_naturally on every card moved microservices to the first place.
    const equal = (...names: string[]) => names.map((name) => ({ name, weight: 1 / names.length }));
    const input = {
      system: { id: 'biking2' },
      quanta: [{ id: 'Q1', characteristics: equal('security', 'data_integrity') }, { id: 'Q2', characteristics: equal('modifiability') }, { id: 'Q3', characteristics: equal('privacy') }],
    };
    const before = recommendStyles(input, k).recommendation!;
    const answers = cardAnswers(before.cards, k);
    expect(answers).toHaveLength(before.cards.filter((c) => c.required).length);
    expect(new Set(answers.map((a) => a.answer)).size).toBeGreaterThan(1);
    for (const a of answers) expect(k.params.answerValues[a.answer]).toBe(k.compat.get(pairKey(a.l1, a.l2)));
    const after = recommendStyles(input, k, { answers });
    expect(after.recommendation!.bundles.map((b) => [b.l1, b.b])).toEqual(before.bundles.map((b) => [b.l1, b.b]));
    expect(after.recommendation!.cards.filter((c) => c.required && !c.answered)).toEqual([]);
    expect(after.findings.filter((f) => f.ruleId.startsWith('STEP12-REVIEW-'))).toEqual([]);
  });

  it('approves the first bundle and says next to it when it is no clear winner', async () => {
    const run = await clinicRun();
    await recordRound(run, unchangedRound((await quantumStatus(run)).proposal!, 1));
    const groups = [['C1'], ['C2', 'C3']];
    await checkPartition(run, { groups });
    await confirmPartition(run, { groups, actor: ACTOR, rationale: 'test' });
    const outcome = await style(run);
    const findings = await run.json<{ ruleId: string; message: string }[]>('12-style/rev-0/findings.json');
    const tie = findings!.find((f) => f.ruleId === RULES.NO_CLEAR_WINNER)!;
    const [first] = (await run.json<{ bundles: { l1: string }[] }>('12-style/rev-0/output.json'))!.bundles;
    expect(outcome).toContain(`approved ${first!.l1}, no clear winner: ${tie.message}`);
    expect(await run.json('12-style/rev-0/decisions.json')).toMatchObject([{ decision: 'HUMAN_APPROVED', l1: first!.l1 }]);
  });
});
