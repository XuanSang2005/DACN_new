import { describe, expect, it } from 'vitest';
import type { QuantumStatus, RoundView, RunDetail } from '../api/types';
import { buildTrack } from './track';
import { built, detail, REVISE, revised } from './track.fixtures';
import { resolveView } from './views';

// The stages with screens of their own: 4.4 to 4.8, folded or spread into their steps (4.6, 4.7, 4.8 with their status: later-stages.test.ts).

/** GET .../quantum of revision 1, accepted, with `rounds` (recorded or not) and an optional selection state. */
const quantumStatus = (rounds: { recorded: boolean; feedback?: string }[], selection: 'CURRENT' | 'STALE' | null = null): QuantumStatus => ({
  revision: 1, accepted: true, reason: null, maxRounds: 5, currentRound: rounds.length, proposal: null, characteristicRanking: [],
  rounds: rounds.map((r, i) => ({ round: i + 1, startedAt: null, feedback: r.feedback ?? null, review: r.recorded ? {} : null }) as RoundView),
  selection: selection ? { round: 1, groups: [['C1']] } as QuantumStatus['selection'] : null,
  recheck: selection === 'STALE' ? { status: 'STALE', guard: {} as never } : selection ? { status: 'CURRENT', guard: null } : null,
});

describe('buildTrack, stages 4.4 to 4.8', () => {
  it('unlocks stage 4.5 only after acceptance of the exact current revision', () => {
    const reviewed = detail({
      ...built,
      reviews: [{ id: 'REV-1', revision: 1, decision: 'accept', comment: 'Reviewed', reviewedAt: '2026-12-01T00:00:00Z', stopped: 'no_issues', openIssueIds: [] }],
    });
    const t = buildTrack(reviewed, 'stage-4.5', 5);
    expect(t.stations.find((s) => s.id === 'stage-4.4')).toMatchObject({ status: 'done', sub: 'accepted · rev 1', view: 'stage-4.4' });
    expect(t.stations.find((s) => s.id === 'stage-4.5-ranking')).toMatchObject({ status: 'available', view: 'stage-4.5-ranking', selected: true, next: true });
    expect(t.stations.find((s) => s.id === 'stage-4.6')).toMatchObject({ status: 'available', sub: 'group quanta, compute' });
    expect(t.stations.find((s) => s.id === 'stage-4.7')).toMatchObject({ status: 'idle', sub: 'confirm quanta in 4.5 first' });
    expect(t.stations.find((s) => s.id === 'stage-4.8')).toMatchObject({ status: 'idle', sub: 'after 4.7' });
    expect(buildTrack(detail(built), 'stage-4.5', 5).stations.filter((s) => s.id.startsWith('stage-4.5-')).map((s) => [s.status, s.sub]))
      .toEqual(Array.from({ length: 9 }, () => ['locked', 'after the 4.4 decision']));
  });

  it('folds 4.4 into done once the revision is accepted, with or without the advisory LLM check', () => {
    const accepted = [{ id: 'REV-1', revision: 1, decision: 'accept' as const, comment: null, reviewedAt: 'x', stopped: 'no_issues', openIssueIds: [] }];
    const stage44 = (over: Partial<RunDetail>) => buildTrack(detail({ ...built, ...over }), 'stage-4.5', 5).stations.find((s) => s.id === 'stage-4.4');
    const review = (status: string, revision = 1) => ({ revision, status, findings: [] }) as any;
    expect(stage44({ llmReview: review('PROPOSED') })).toMatchObject({ status: 'waiting', sub: 'accept or reject', subTone: 'wait' });
    expect(stage44({ reviews: accepted })).toMatchObject({ status: 'done', sub: 'accepted · rev 1' });
    expect(stage44({ reviews: accepted, llmReview: review('UNAVAILABLE') })).toMatchObject({ status: 'done', sub: 'accepted · rev 1' });
    expect(stage44({ reviews: accepted, llmReview: review('PROPOSED', 0) })).toMatchObject({ status: 'done', sub: 'accepted · rev 1' });
    expect(stage44({ reviews: accepted, llmReview: review('PROPOSED') })).toMatchObject({ status: 'done', sub: 'accepted · rev 1', subTone: 'muted' });
    expect(stage44({ reviews: [{ ...accepted[0]!, decision: 'reject' }], llmReview: review('PROPOSED') })).toMatchObject({ status: 'failed', sub: 'rejected · rev 1' });
  });

  it('spreads 4.5 into its nine steps per round (review, then decide), from GET .../quantum', () => {
    const accepted = [{ id: 'REV-1', revision: 1, decision: 'accept' as const, comment: null, reviewedAt: '2026-12-01T00:00:00Z', stopped: 'no_issues', openIssueIds: [] }];
    const reviewed = detail({ ...built, reviews: accepted });
    const quantum = (status: QuantumStatus | null, view = 'stage-4.5') => buildTrack(reviewed, view as any, 5, { quantum: status }).stations.filter((s) => s.id.startsWith('stage-4.5-'));
    expect(quantum(null).map((s) => s.name)).toEqual(['Characteristics', 'Modes', 'ISO labels', 'Data rules', 'Record', 'Candidates', 'Count', 'UIs & DBs', 'Select']);
    expect(quantum(null).map((s) => [s.status, s.sub])).toEqual([
      ['available', 'round 1 · ranked'], ['available', 'round 1 · modes'], ['available', 'round 1 · labels'], ['available', 'round 1 · data rules'],
      ['available', 'round 1 · record'], ['idle', 'after recording'], ['idle', 'after recording'], ['idle', 'after recording'], ['idle', 'after recording'],
    ]);
    expect(quantum(null).find((s) => s.selected)?.id).toBe('stage-4.5-ranking');
    expect(resolveView('stage-4.5-candidates', reviewed)).toBe('stage-4.5-candidates');

    const recorded = quantum(quantumStatus([{ recorded: true }]));
    expect(recorded.slice(4).map((s) => [s.status, s.sub, s.selected])).toEqual([
      ['done', 'round 1 recorded', false], ['available', 'round 1 · candidates', true], ['idle', 'optional · LLM', false],
      ['idle', 'optional · LLM', false], ['available', 'check and confirm', false],
    ]);
    const confirmed = quantum(quantumStatus([{ recorded: true }], 'CURRENT'));
    expect(confirmed.slice(4).map((s) => s.sub)).toEqual(['round 1 recorded', 'selection confirmed', 'optional · LLM', 'optional · LLM', 'selection confirmed']);
    expect(confirmed.find((s) => s.selected)?.id).toBe('stage-4.5-select');

    // Feedback opens round 2: its review is open again and the candidates wait for it.
    const round2 = quantumStatus([{ recorded: true }, { recorded: false, feedback: 'REL3 is ASYNC' }]);
    expect(quantum(round2).map((s) => [s.status, s.sub]).filter((_, i) => i === 0 || i === 5)).toEqual([['available', 'round 2 · ranked'], ['idle', 'after recording']]);
    const looped = buildTrack(reviewed, 'stage-4.5', 5, { quantum: round2 });
    expect(looped.loop).toEqual({ from: looped.stations.findIndex((s) => s.id === 'stage-4.5-ranking'), to: looped.stations.findIndex((s) => s.id === 'stage-4.5-select'), label: '↻ feedback · round 2' });
    expect(quantum(quantumStatus([{ recorded: true }, { recorded: true }], 'STALE')).map((s) => [s.status, s.sub]).filter((_, i) => i === 4 || i === 8))
      .toEqual([['done', 'round 2 recorded'], ['waiting', 'selection stale']]);

    // Folded, the stage says where the round is.
    const folded = (status: QuantumStatus | null) => buildTrack(reviewed, 'result', 5, { quantum: status }).stations.find((s) => s.id === 'stage-4.5');
    expect(folded(null)).toMatchObject({ status: 'available', sub: 'review round 1' });
    expect(folded(quantumStatus([{ recorded: true }]))).toMatchObject({ status: 'available', sub: 'round 1 · candidates' });
    expect(folded(round2)).toMatchObject({ sub: 'round 2 · review' });
    expect(folded(quantumStatus([{ recorded: true }], 'CURRENT'))).toMatchObject({ status: 'done', sub: 'selection confirmed' });
    expect(folded(quantumStatus([{ recorded: true }, { recorded: true }], 'STALE'))).toMatchObject({ status: 'waiting', sub: 'selection stale' });
    expect(buildTrack(detail(built), 'result', 5).stations.find((s) => s.id === 'stage-4.5')).toMatchObject({ status: 'idle', sub: 'after the 4.4 decision' });

    // A status of an older revision does not count for the current one.
    expect(folded({ ...quantumStatus([{ recorded: true }], 'CURRENT'), revision: 0 })).toMatchObject({ sub: 'review round 1' });
  });

  it('spreads 4.4 into LLM review then Human review, opening each as its record appears', () => {
    const quality = (d: ReturnType<typeof detail>, view: string) => buildTrack(d, view as any, 5).stations.filter((s) => s.id.startsWith('stage-4.4-')).map((s) => [s.status, s.sub, s.selected]);
    expect(quality(detail(built), 'stage-4.4')).toEqual([['idle', 'optional · run check', true], ['waiting', 'awaiting decision', false]]);
    const llmReview = { revision: 1, status: 'PROPOSED', findings: [{}, {}], loop: { gate: 'PASSED' } } as any;
    expect(quality(detail({ ...built, llmReview }), 'stage-4.4')).toEqual([['done', 'gate passed · 2 findings', false], ['waiting', 'awaiting decision', true]]);
    const accepted = [{ id: 'V1', revision: 1, decision: 'accept' as const, comment: null, reviewedAt: 'x', stopped: 'no_issues', openIssueIds: [] }];
    expect(quality(detail({ ...built, llmReview, reviews: accepted }), 'stage-4.4-llm')).toEqual([['done', 'gate passed · 2 findings', true], ['done', 'accepted · rev 1', false]]);
    expect(quality(detail({ ...built, reviews: accepted }), 'stage-4.4-decision')[0]).toEqual(['idle', 'skipped', false]);
    expect(resolveView('stage-4.4-llm', detail(built))).toBe('stage-4.4-llm');
  });

  it('4.4 needs nobody while a comment is made into another revision', () => {
    const making = { ...revised, state: 'running' as const, job: REVISE };
    expect(buildTrack(making, 'result', 5).stations.find((s) => s.id === 'stage-4.4')).toMatchObject({ status: 'running', sub: 'making rev 3', subTone: 'accent' });
    expect(buildTrack(making, 'stage-4.4-decision', 5).stations.find((s) => s.id === 'stage-4.4-decision')).toMatchObject({ status: 'idle', sub: 'making rev 3', subTone: 'muted' });
    // The LLM check is about the revision on screen, which is still there.
    expect(buildTrack(making, 'stage-4.4-llm', 5).stations.find((s) => s.id === 'stage-4.4-llm')).toMatchObject({ sub: 'optional · run check' });
  });

  it('opens 4.6 after acceptance and says where its quanta will come from, before GET .../style answers', () => {
    const style = (d: RunDetail | null) => buildTrack(d, 'stage-4.6', 5).stations.find((s) => s.id === 'stage-4.6');
    expect(style(built)).toMatchObject({ status: 'idle', sub: 'after the 4.4 decision', selected: true });
    const accepted = [{ id: 'REV-1', revision: 1, decision: 'accept' as const, comment: null, reviewedAt: 'x', stopped: 'no_issues', openIssueIds: [] }];
    expect(style(detail({ ...built, reviews: [{ ...accepted[0]!, decision: 'reject' }] }))).toMatchObject({ status: 'failed', sub: 'revision rejected in 4.4' });
    expect(style(detail({ ...built, reviews: accepted }))).toMatchObject({ status: 'available', sub: 'group quanta, compute' });
    const confirmed = buildTrack(detail({ ...built, reviews: accepted }), 'stage-4.6', 5, { quantum: quantumStatus([{ recorded: true }], 'CURRENT') });
    expect(confirmed.stations.find((s) => s.id === 'stage-4.6')).toMatchObject({ sub: 'quanta confirmed · compute' });
    const stale = buildTrack(detail({ ...built, reviews: accepted }), 'stage-4.6', 5, { quantum: quantumStatus([{ recorded: true }], 'STALE') });
    expect(stale.stations.find((s) => s.id === 'stage-4.6')).toMatchObject({ sub: 'group quanta, compute' });
  });

  it('opens 4.7 once the accepted revision has a CURRENT 4.5 selection, before GET .../integration answers', () => {
    const accepted = [{ id: 'REV-1', revision: 1, decision: 'accept' as const, comment: null, reviewedAt: 'x', stopped: 'no_issues', openIssueIds: [] }];
    const integration = (status: QuantumStatus | null) => buildTrack(detail({ ...built, reviews: accepted }), 'stage-4.7', 5, { quantum: status }).stations.find((s) => s.id === 'stage-4.7');
    expect(integration(null)).toMatchObject({ status: 'idle', sub: 'confirm quanta in 4.5 first', selected: true });
    expect(integration(quantumStatus([{ recorded: true }], 'CURRENT'))).toMatchObject({ status: 'available', sub: 'quanta confirmed · integrate' });
    expect(integration(quantumStatus([{ recorded: true }], 'STALE'))).toMatchObject({ status: 'idle' });
    expect(resolveView('stage-4.7', built)).toBe('stage-4.7');
  });

  it('opens 4.8 once the revision is accepted; before GET .../deployment answers', () => {
    const deployment = (d: RunDetail | null) => buildTrack(d, 'stage-4.8', 5).stations.find((s) => s.id === 'stage-4.8');
    expect(deployment(built)).toMatchObject({ status: 'idle', sub: 'after the 4.4 decision', selected: true });
    const review = { id: 'REV-1', revision: 1, comment: null, reviewedAt: 'x', stopped: 'no_issues', openIssueIds: [] };
    expect(deployment(detail({ ...built, reviews: [{ ...review, decision: 'reject' as const }] }))).toMatchObject({ status: 'failed', sub: 'revision rejected in 4.4' });
    expect(deployment(detail({ ...built, reviews: [{ ...review, decision: 'accept' as const }] }))).toMatchObject({ status: 'idle', sub: 'after 4.7' });
  });

  it('draws 4.4 to 4.8 as stages like any other: none locked, the whole line open', () => {
    const folded = buildTrack(built, 'result', 5);
    expect(folded.stations.filter((s) => s.status === 'locked')).toEqual([]);
    expect(folded.released).toBe(folded.stations.findIndex((s) => s.id === 'stage-4.8'));
    expect(buildTrack(built, 'stage-4.4-llm', 5).bracket).toEqual({ from: 2, to: 3, label: 'STAGE 4.4 · COMPONENT REFINEMENT & HUMAN REVIEW' });
    expect(buildTrack(built, 'stage-4.5', 5).bracket?.label).toBe('STAGE 4.5 · QUANTUM');
  });

  it('marks as next the first station that needs the user, and only that one', () => {
    const accepted = [{ id: 'REV-1', revision: 1, decision: 'accept' as const, comment: null, reviewedAt: 'x', stopped: 'no_issues', openIssueIds: [] }];
    const reviewed = detail({ ...built, reviews: accepted });
    const t = buildTrack(reviewed, 'result', 5, { quantum: quantumStatus([{ recorded: true }], 'CURRENT') });
    expect(t.stations[t.next]).toMatchObject({ id: 'stage-4.6', sub: 'quanta confirmed · compute', next: true });
    expect(t.stations.filter((s) => s.next)).toHaveLength(1);
  });
});
