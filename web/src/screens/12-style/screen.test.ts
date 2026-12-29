import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import type { DecisionRecord, L1Row, Style, StyleRecommendation, StyleStatus } from '../../api/types';
import { built } from '../../pipeline/track.fixtures';
import { RunProvider } from '../../run/context';
import { dropAllDrafts, saveDraft } from '../../run/saved-draft';
import { DecisionPanel } from './DecisionPanel';
import { OneQuantum } from './OneQuantum';
import { QuantaPanel } from './QuantaPanel';
import { ResultPanel } from './ResultPanel';
import type { useStyle } from './useStyle';

// What the 4.6 screen says about a result, drawn once without a browser: with one quantum, without enough evidence, and
// for a result stored before 2026-12-29, which has neither field.

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').replace(/ ([.,;:])/g, '$1');
const nothing = async () => undefined;
const onRun = (children: ReactNode) => renderToStaticMarkup(createElement(RunProvider, {
  caseName: 'clinic', run: 'r1', detail: built, reload: nothing, go: () => undefined, redirect: () => undefined, onTrouble: () => undefined, children,
}));
/** The buttons of a drawing with their look: the main one is filled with the accent. */
const buttons = (html: string) => [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(([, attributes, label]) => ({
  label: text(label!).trim(), main: attributes!.includes('bg-accent'), disabled: attributes!.includes('disabled=""'),
}));

const row = (style: Style, rank: number, uL1: number, flags: string[] = []): L1Row => ({ style, rank, uL1, n: 0.6, flags });
const bundle = (l1: Style, rank: number, b: number) => ({
  id: `B${rank}`, rank, l1, uL1: b, q: b, b, flags: [], quanta: [{ quantumId: 'Q1', best: { style: l1, fit: b, c: 1, final: b, cOverridden: false }, forced: false, flags: [] }],
});
/** As the stage stored it for one quantum before 2026-12-29: every style ranked, nothing on the evidence. */
const stored: StyleRecommendation = {
  state: 'RECOMMENDED', system: { id: 'clinic-r1', name: 'Clinic' }, assumptions: ['QUANTUM_IS_DEPLOYMENT_UNIT'], insufficientQuanta: [], s1: {},
  l1: [row('event_driven', 1, 0.53), row('layered', 2, 0.505), row('pipeline', 3, 0.502)], top3: ['event_driven', 'layered', 'pipeline'],
  bundles: [bundle('event_driven', 1, 0.53), bundle('layered', 2, 0.505), bundle('pipeline', 3, 0.502)], cards: [],
};
const thin: StyleRecommendation = {
  ...stored, state: 'NOT_ENOUGH_EVIDENCE', evidence: { style: 'layered', ratedShare: 1 / 3, minShare: 0.5, unrated: ['data_integrity', 'privacy'] },
  s1: { notConsidered: { reason: 'ONE_QUANTUM', styles: ['service_based', 'event_driven', 'space_based', 'orchestration_soa', 'microservices'] } },
  l1: [row('layered', 1, 0.505), row('pipeline', 2, 0.502)], top3: ['layered', 'pipeline'], bundles: [bundle('layered', 1, 0.505), bundle('pipeline', 2, 0.502)],
};
const status = (rec: StyleRecommendation, over: Partial<StyleStatus> = {}): StyleStatus => ({
  revision: 1, accepted: true, profile: { groupsFrom: 'stage_4_5', groups: [['C1', 'C2']], notes: [], computedAt: 't' }, input: { quanta: [{ id: 'Q1' }] },
  answers: [], recommendation: rec, outdated: null, findings: [], decisions: [], ...over,
});
const style = (over: Partial<ReturnType<typeof useStyle>> = {}): ReturnType<typeof useStyle> => ({
  status: null, loadError: null, busy: null, error: null, decisionFindings: [], compute: async () => true, saveAnswers: async () => true, decide: async () => true, running: false, ...over,
});

const result = (rec: StyleRecommendation) => renderToStaticMarkup(createElement(ResultPanel, { rec, findings: [], groups: [['C1', 'C2']], names: new Map() }));
const decide = (rec: StyleRecommendation, decisions: DecisionRecord[] = []) =>
  onRun(createElement(DecisionPanel, { rec, computed: '1-t', outdated: false, decisions, style: style() }));
const range = (of: StyleStatus) => onRun(createElement(OneQuantum, { status: of, computed: '1-t', style: style() }));

beforeEach(() => dropAllDrafts());

describe('a result without enough evidence', () => {
  it('says so above the ranking, with the first style, the share and the qualities, and recommends no row of it', () => {
    const shown = text(result(thin));
    expect(shown).toContain('NOT ENOUGH EVIDENCE');
    expect(shown).toContain('Sources rate Layered, which ranks first, on only 33 % of what matters here, by weight; a recommendation needs at least 50 %. Nothing rates it on data integrity and privacy.');
    expect(shown.indexOf('data integrity and privacy')).toBeLessThan(shown.indexOf('RANKING, FOR INFORMATION'));
    expect(shown).not.toMatch(/Ranked first|top 3|RECOMMENDED/);
    // With several quanta the L1 table can start with another style than the first bundle: then it is named by the bundle.
    const second = { ...thin, evidence: { ...thin.evidence!, style: 'pipeline' as const } };
    expect(text(result(second))).toContain('Sources rate Pipeline, the system style of the first bundle, on only 33 %');
  });

  it('makes going on without a style the main button, and approving a bundle the second, with none picked', () => {
    const html = decide(thin);
    expect(buttons(html)).toEqual([
      { label: 'Go on without a style', main: true, disabled: false }, { label: 'Reject', main: false, disabled: true },
      { label: 'Approve a style', main: false, disabled: true },
    ]);
    expect(html).toMatch(/<option value="" selected="">Pick a style…<\/option>/);
    expect(text(html)).toContain('OR APPROVE THE BUNDLE OF');
  });
});

describe('one quantum', () => {
  it('says why only the styles that run as one unit are ranked, and offers to include the others', () => {
    const html = range(status(thin));
    expect(text(html)).toContain('One quantum is one unit to deploy, so only the styles that run as one unit are considered. Left out: Service-based, Event-driven, Space-based, Orchestration-driven SOA and Microservices.');
    expect(buttons(html)).toEqual([{ label: 'Include them…', main: false, disabled: false }]);
  });

  it('asks for the reason first, and keeps one typed before a reload', () => {
    saveDraft('clinic/r1/style-distributed', '1-t', 'Released apart.');
    const html = range(status(thin));
    expect(html).toContain('>Released apart.</textarea>');
    expect(buttons(html)).toEqual([{ label: 'Include them', main: false, disabled: false }, { label: 'Cancel', main: false, disabled: false }]);
    saveDraft('clinic/r1/style-distributed', '1-t', ' ');
    expect(buttons(range(status(thin)))[0]).toEqual({ label: 'Include them', main: false, disabled: true });
  });

  it('shows the reason they were included for, and the way back', () => {
    const included = status(stored, { input: { quanta: [{ id: 'Q1' }], distributed: { reason: 'Released apart.' } } });
    const html = range(included);
    expect(text(html)).toContain('The distributed styles are ranked too, although there is one quantum. Reason given: Released apart.');
    expect(buttons(html)).toEqual([{ label: 'Leave them out again', main: false, disabled: false }]);
    // Computing from the quanta panel starts anew, without the reason.
    const quanta = onRun(createElement(QuantaPanel, { status: included, names: new Map(), style: style(), quantum: null }));
    expect(text(quanta)).toContain('Computing again clears the reason for the distributed styles.');
  });

  it('leaves an outdated result to the quanta panel', () => {
    const html = range(status(thin, { outdated: 'Stage 4.5 now confirms 2 quanta.' }));
    expect(text(html)).toContain('Left out: Service-based');
    expect(buttons(html)).toEqual([]);
  });

  it('says nothing with several quanta', () => {
    const several = { profile: { groupsFrom: 'stage_4_5' as const, groups: [['C1'], ['C2']], notes: [], computedAt: 't' } };
    expect(range(status(stored, several))).toBe('');
    expect(range(status(stored, { ...several, input: { distributed: { reason: 'not read with two' } } }))).toBe('');
  });
});

describe('a result stored before 2026-12-29', () => {
  it('is drawn as it was, and can still be approved', () => {
    const shown = text(result(stored));
    expect(shown).toContain('WEAK LEAD (Δ0.025)');
    expect(shown).toContain('Ranked first: Event-driven as the system style; top 3: Event-driven, Layered, Pipeline.');
    expect(range(status(stored))).toBe('');
    expect(buttons(decide(stored))).toEqual([{ label: 'Approve Event-driven', main: true, disabled: false }, { label: 'Reject', main: false, disabled: true }]);
  });
});
