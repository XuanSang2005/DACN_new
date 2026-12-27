import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { IntegrationFinding, IntegrationInputRaw } from './contract.js';
import { bare, legendRows } from '../../core/read-puml.js';
import { systemPuml } from './diagram.js';
import { loadIntegrationKnowledge } from './knowledge.js';
import { currentResolutions, decide, resolve } from './review.js';
import { RULES } from './rules.js';
import { integrate } from './step.js';

const K = loadIntegrationKnowledge();
const gold = (name: string) => JSON.parse(readFileSync(new URL(`../../../cases/clinic/gold/${name}.json`, import.meta.url), 'utf8'));
const clinic = JSON.parse(readFileSync(new URL('../../../cases/clinic/input.json', import.meta.url), 'utf8'));
const NOW = new Date('2026-12-05T00:00:00.000Z');
const rules = (findings: IntegrationFinding[]) => findings.map((f) => f.ruleId);
const NO_STYLE = { status: 'none' as const, note: 'stage 4.6 has no decision' };
const MODE: Record<string, 'SYNC' | 'ASYNC' | 'UNKNOWN'> = { sync: 'SYNC', async: 'ASYNC', unknown: 'UNKNOWN' };

/** The clinic gold as the pipeline would assemble it: 4.5 edges as the round-1 proposal builds them, keep_shared data confirmed. */
function goldInput(groups: string[][]): IntegrationInputRaw {
  const model = gold('model');
  const components = gold('3-components').output.components as { id: string; operationIds: string[] }[];
  const holder = new Map(components.flatMap((c) => c.operationIds.map((op) => [op, c.id] as const)));
  const characteristics = gold('6-characteristics').output.characteristics as { id: string; componentIds: string[]; architectural: boolean }[];
  const labels: Record<string, string[]> = {};
  for (const c of characteristics.filter((x) => x.architectural)) for (const id of c.componentIds) (labels[id] ??= []).push(`Security · ${c.id}`);
  return {
    revision: 0,
    selection: { id: 'quantum-selection-test', round: 1, groups },
    components: model.components,
    relationships: model.relationships,
    edges: model.relationships.map((r: any) => ({ id: r.id, source: r.from, target: r.to, mode: r.sourceRequirementIds.length ? MODE[r.mode] : 'UNKNOWN' })),
    stores: gold('2-workflows').analysis.data.map((d: any) => ({
      id: d.id, name: d.name, members: [...new Set([...d.readBy, ...d.writtenBy].map((op: string) => holder.get(op)!))].sort(),
      policy: d.policy === 'keep_shared' ? 'KEEP_SHARED' : 'SPLITTABLE',
    })),
    labels,
    mapping: gold('4-mapping').output.mappings.map((m: any) => ({ requirementId: m.target.requirementId, criterionIndex: m.target.criterionIndex, status: m.status, componentIds: m.componentIds })),
    scenarios: gold('5-interactions').output.scenarios,
    characteristics,
    requirements: [
      ...clinic.functional_requirements.map((r: any) => ({ ...r, kind: 'FR' })),
      ...clinic.non_functional_requirements.map((r: any) => ({ ...r, kind: 'NFR' })),
      ...clinic.constraints.map((r: any) => ({ ...r, kind: 'CONSTRAINT' })),
    ],
    metricPriorities: clinic.design_preferences.metric_priorities,
    openQuestions: [],
    style: NO_STYLE,
  };
}

/** The demo run of 2026-12-03 (rev 2): access control C4 alone in Q3, called synchronously by C2 and C3 for R4. */
function demoInput(): IntegrationInputRaw {
  return {
    revision: 2,
    selection: { id: 'quantum-selection-660b214c', round: 1, groups: [['C1'], ['C2', 'C3'], ['C4']] },
    components: [
      { id: 'C1', name: 'Quản lý lịch hẹn', kind: 'component' }, { id: 'C2', name: 'Hồ sơ bệnh nhân', kind: 'component' },
      { id: 'C3', name: 'Dữ liệu phòng khám', kind: 'component' }, { id: 'C4', name: 'Kiểm soát phạm vi truy cập', kind: 'component' },
    ],
    relationships: [
      { id: 'REL2', from: 'C2', to: 'C4', mode: 'sync', sourceRequirementIds: ['R4'], basis: 'inferred' },
      { id: 'REL3', from: 'C3', to: 'C4', mode: 'sync', sourceRequirementIds: ['R4'], basis: 'inferred' },
    ],
    edges: [{ id: 'REL2', source: 'C2', target: 'C4', mode: 'SYNC' }, { id: 'REL3', source: 'C3', target: 'C4', mode: 'SYNC' }],
    stores: [
      { id: 'D1', name: 'Slot', members: ['C1'], policy: 'KEEP_SHARED' }, { id: 'D2', name: 'Lịch hẹn', members: ['C1'], policy: 'KEEP_SHARED' },
      { id: 'D4', name: 'Hồ sơ', members: ['C2'], policy: 'SPLITTABLE' }, { id: 'D5', name: 'Dữ liệu phòng khám', members: ['C3'], policy: 'SPLITTABLE' },
    ],
    labels: { C1: ['Security · CH1', 'Security · CH2'], C2: ['Security · CH5'], C3: ['Security · CH5'] },
    mapping: [
      { requirementId: 'R3', criterionIndex: null, status: 'system_wide', componentIds: [] },
      { requirementId: 'R4', criterionIndex: null, status: 'covered', componentIds: ['C4', 'C2', 'C3'] },
      { requirementId: 'R5', criterionIndex: null, status: 'system_wide', componentIds: [] },
    ],
    scenarios: [
      { id: 'S1', componentIds: ['C1'], relationshipIds: [] },
      { id: 'S8', componentIds: ['C2', 'C4'], relationshipIds: ['REL2'] },
      { id: 'S10', componentIds: ['C3', 'C4'], relationshipIds: ['REL3'] },
    ],
    characteristics: [
      { id: 'CH1', quality: 'data_integrity', sourceRequirementIds: ['R1'], componentIds: ['C1'], architectural: true },
      { id: 'CH4', quality: 'performance', sourceRequirementIds: ['R3'], componentIds: ['C1', 'C2', 'C3'], architectural: false, question: 'Per scenario or overall?' },
      { id: 'CH5', quality: 'security', sourceRequirementIds: ['R4'], componentIds: ['C2', 'C3'], architectural: true },
      { id: 'CH6', quality: 'deployment', sourceRequirementIds: ['R5'], componentIds: [], architectural: false },
    ],
    requirements: [
      { id: 'R1', kind: 'FR', text: 'one booking per slot' }, { id: 'R3', kind: 'NFR', text: 'p95 ≤ 2 s' },
      { id: 'R4', kind: 'NFR', text: 'own records only' }, { id: 'R5', kind: 'CONSTRAINT', text: 'local deployment' },
    ],
    openQuestions: [
      { id: 'I2', question: 'How is a booking confirmed?', componentIds: ['C1'] },
      { id: 'I5', question: 'How many clinics per staff member?', componentIds: ['C2', 'C3', 'C4'], relationshipIds: ['REL2', 'REL3'] },
      { id: 'I7', question: 'Expected load?', neededBy: 'later' },
    ],
    style: NO_STYLE,
  };
}

/** n components C1..Cn, each its own quantum, with the given relationships, stores and scenarios. */
function hand(n: number, extra: Partial<IntegrationInputRaw>): IntegrationInputRaw {
  const ids = Array.from({ length: n }, (_, i) => `C${i + 1}`);
  const relationships = extra.relationships ?? [];
  return {
    revision: 0, selection: { id: 's', round: 1, groups: ids.map((id) => [id]) },
    components: ids.map((id) => ({ id, name: id, kind: 'component' })),
    edges: relationships.map((r) => ({ id: r.id, source: r.from, target: r.to, mode: MODE[r.mode ?? 'unknown'] ?? 'UNKNOWN' })),
    style: NO_STYLE,
    ...extra,
  };
}

const rel = (id: string, from: string, to: string, mode: 'sync' | 'async' | 'unknown', sources = ['R1']) => ({ id, from, to, mode, sourceRequirementIds: sources });

describe('clinic gold', () => {
  it('derives a sync call Q1→Q2 and an unknown-mode connector Q2→Q1 that reaches the KEEP_SHARED booking data', () => {
    const { output, findings } = integrate(goldInput([['C1'], ['C2', 'C3']]), K);
    expect(output!.quanta.map((q) => [q.id, q.componentIds, q.style, q.distribution])).toEqual([['Q1', ['C1'], 'unknown', 'unknown'], ['Q2', ['C2', 'C3'], 'unknown', 'unknown']]);
    expect(output!.connectors).toMatchObject([
      { id: 'X1', fromQuantum: 'Q1', toQuantum: 'Q2', kind: 'call', communication: 'sync', consistency: 'unknown', coordination: 'unknown', relationshipIds: ['REL2'], sourceRequirementIds: ['R2'], saga: null },
      { id: 'X2', fromQuantum: 'Q2', toQuantum: 'Q1', kind: 'unknown', communication: 'unknown', consistency: 'atomic', relationshipIds: ['REL3'], storeIds: ['D1', 'D2'], sourceRequirementIds: [] },
    ]);
    expect(output!.reflexion).toEqual({ convergent: ['REL1', 'REL2', 'REL3'], divergent: [], absent: [] });
    expect(output!.scenarioChecks.find((s) => s.scenarioId === 'S3')).toMatchObject({ quantaPath: ['Q1', 'Q2'], crossings: ['Q1→Q2'], connectorIds: ['X1'], syncCrossings: 1, status: 'carried' });
    expect(output!.scenarioChecks.find((s) => s.scenarioId === 'S5')).toMatchObject({ status: 'local', crossings: [] });
    expect(output!.obligations.map((o) => [o.requirementId, o.status, o.scope])).toEqual([['R3', 'assigned', 'system'], ['R4', 'assigned', ['Q1', 'Q2']], ['R5', 'deployment', 'system']]);
    expect(rules(findings)).toEqual([
      RULES.SYNC_CONNASCENCE, RULES.TRADEOFF_POINT, RULES.TRADEOFF_POINT, RULES.UNKNOWN_MODE, RULES.NO_SOURCE_CONNECTOR, RULES.NO_APPROVED_STYLE,
    ]);
    expect(findings.map((f) => f.id)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6']);
    expect(output!.provisional).toBe(true);
  });

  it('gives the same ids for the same input', () => {
    expect(integrate(goldInput([['C1'], ['C2', 'C3']]), K)).toEqual(integrate(goldInput([['C1'], ['C2', 'C3']]), K));
  });

  it('has no connector when every component is in one quantum', () => {
    const { output, findings } = integrate(goldInput([['C1', 'C2', 'C3']]), K);
    expect(output!.connectors).toEqual([]);
    expect(rules(findings)).toEqual([RULES.NO_APPROVED_STYLE]);
  });
});

describe('clinic demo run (C4 alone)', () => {
  it('derives one sync call Q2→Q3 carrying REL2 and REL3', () => {
    const { output, findings } = integrate(demoInput(), K);
    expect(output!.connectors).toEqual([expect.objectContaining({
      id: 'X1', fromQuantum: 'Q2', toQuantum: 'Q3', kind: 'call', communication: 'sync', relationshipIds: ['REL2', 'REL3'], edgeIds: ['REL2', 'REL3'], sourceRequirementIds: ['R4'],
    })]);
    expect(output!.obligations.map((o) => [o.requirementId, o.status, o.scope])).toEqual([['R3', 'assigned', 'system'], ['R4', 'assigned', ['Q2', 'Q3']], ['R5', 'deployment', 'system']]);
    expect(findings.map((f) => [f.ruleId, f.recordId])).toEqual([
      [RULES.SYNC_CONNASCENCE, 'X1'], [RULES.OPEN_QUESTION, 'I5'], [RULES.OPEN_QUESTION, 'I7'], [RULES.OPEN_QUESTION, 'CH4'], [RULES.NO_APPROVED_STYLE, undefined],
    ]);
    expect(output!.checks.map((c) => c.atamKind)).toEqual(['risk', 'risk', 'risk', 'risk', 'risk']);
    // 4.8 reads R5 for facts; it may find that it states none.
    expect(output!.obligations[2]!.basis).toBe('Step 6 reads it as a deployment characteristic (CH6); stage 4.8 reads it for deployment facts.');
  });

  it('takes the styles of an approved bundle, quotes the pair notes and checks features at the connector', () => {
    const input = demoInput();
    input.style = {
      status: 'approved', decisionId: 'D1', l1: 'service_based',
      quanta: [{ componentIds: ['C1'], style: 'layered' }, { componentIds: ['C2', 'C3'], style: 'layered' }, { componentIds: ['C4'], style: 'event_driven' }],
    };
    const { output, findings } = integrate(input, K);
    expect(output!.quanta.map((q) => [q.style, q.styleSource, q.distribution])).toEqual([
      ['layered', 'approved_bundle', 'single_node'], ['layered', 'approved_bundle', 'single_node'], ['event_driven', 'approved_bundle', 'multiple_nodes'],
    ]);
    expect(output!.provisional).toBe(false);
    // Abd-Allah Table 6 gives event-based shared data variables too, so a call into it is no data-transfer mismatch.
    expect(findings.filter((f) => f.ruleId === RULES.STYLE_FEATURE_MISMATCH)).toEqual([]);
    const notes = findings.filter((f) => f.ruleId === RULES.STYLE_PAIR_NOTE);
    expect(notes.map((f) => [f.recordId, f.severity])).toContainEqual(['Q3', 'warning']); // service_based|event_driven D1 is a fail (a distributed style nested in one deployable unit)
    expect(notes.some((f) => f.recordId === 'Q1' && f.severity === 'info' && f.atamKind === 'non_risk')).toBe(true);
    expect(rules(findings)).not.toContain(RULES.NO_APPROVED_STYLE);
  });

  it('says which quanta have no style, and leaves out a pair check that only points at another one', () => {
    const input = demoInput();
    input.style = { status: 'approved', l1: 'event_driven', quanta: [{ componentIds: ['C1'], style: 'layered' }] };
    const { findings } = integrate(input, K);
    expect(findings.find((f) => f.ruleId === RULES.NO_APPROVED_STYLE)!.message).toBe('Q2, Q3 have no style from an approved 4.6 bundle; style checks are skipped there and the proposal is provisional.');
    const notes = findings.filter((f) => f.ruleId === RULES.STYLE_PAIR_NOTE);
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.filter((f) => f.message.includes('—') || f.message.includes('Counted once'))).toEqual([]);
  });
});

describe('connector derivation', () => {
  it('names the Horror Story: async, atomic (a KEEP_SHARED store reached) and choreographed (a chain with no fan-out)', () => {
    const input = hand(3, {
      relationships: [rel('R-a', 'C1', 'C2', 'async'), rel('R-b', 'C2', 'C3', 'async')],
      stores: [{ id: 'D1', members: ['C2'], policy: 'KEEP_SHARED' }],
      scenarios: [{ id: 'S1', componentIds: ['C1', 'C2', 'C3'], relationshipIds: ['R-a', 'R-b'] }],
    });
    const { output, findings } = integrate(input, K);
    expect(output!.connectors.map((c) => [c.id, c.kind, c.consistency, c.coordination, c.saga])).toEqual([
      ['X1', 'message', 'atomic', 'choreographed', 'Horror Story'],
      ['X2', 'message', 'unknown', 'choreographed', null],
    ]);
    expect(findings.filter((f) => f.ruleId === RULES.HORROR_STORY).map((f) => f.recordId)).toEqual(['X1']);
  });

  it('marks orchestration when one quantum starts connectors to two quanta in a scenario (Epic with a KEEP_SHARED store)', () => {
    const input = hand(3, {
      relationships: [rel('R-a', 'C1', 'C2', 'sync'), rel('R-b', 'C1', 'C3', 'sync')],
      stores: [{ id: 'D1', members: ['C2'], policy: 'KEEP_SHARED' }],
      scenarios: [{ id: 'S1', componentIds: ['C1', 'C2', 'C3'], relationshipIds: ['R-a', 'R-b'] }],
    });
    const { output } = integrate(input, K);
    expect(output!.connectors.map((c) => [c.coordination, c.saga])).toEqual([['orchestrated', 'Epic'], ['orchestrated', null]]);
  });

  it('derives eventual only for async connectors touching SPLITTABLE stores, and a shared_data connector for a store across quanta', () => {
    const input = hand(2, {
      relationships: [rel('R-a', 'C1', 'C2', 'async')],
      stores: [{ id: 'D1', members: ['C1', 'C2'], policy: 'SPLITTABLE' }],
    });
    const { output, findings } = integrate(input, K);
    expect(output!.connectors.map((c) => [c.kind, c.consistency, c.storeIds])).toEqual([['message', 'eventual', ['D1']], ['shared_data', 'unknown', ['D1']]]);
    expect(rules(findings)).not.toContain(RULES.SHARED_STORE_ACROSS_QUANTA); // SPLITTABLE: no finding
  });
});

describe('scenarios on the quanta', () => {
  it('takes crossings from the dependencies a scenario names, not from the order its components are listed in', () => {
    const input = hand(3, {
      relationships: [rel('R-a', 'C1', 'C2', 'sync'), rel('R-b', 'C3', 'C2', 'async')],
      scenarios: [
        { id: 'S1', componentIds: ['C1', 'C2', 'C3'], relationshipIds: ['R-a', 'R-b'] },
        { id: 'S2', componentIds: ['C1', 'C2', 'C3'], relationshipIds: ['R-a'] },
        { id: 'S3', componentIds: ['C1', 'C3'] },
        { id: 'S4', componentIds: ['C1'] },
        { id: 'S5' },
      ],
    });
    const { output, findings } = integrate(input, K);
    expect(output!.scenarioChecks.map((c) => [c.scenarioId, c.quantaPath.join(), c.crossings.join(), c.connectorIds.join(), c.syncCrossings, c.status])).toEqual([
      ['S1', 'Q1,Q2,Q3', 'Q1→Q2,Q3→Q2', 'X1,X2', 1, 'carried'],
      ['S2', 'Q1,Q2,Q3', 'Q1→Q2', 'X1', 1, 'carried'],
      ['S3', 'Q1,Q3', '', '', 0, 'no_dependency'],
      ['S4', 'Q1', '', '', 0, 'local'],
      ['S5', '', '', '', 0, 'unknown'],
    ]);
    expect(rules(findings)).not.toContain(RULES.ABSENCE);
    expect(output!.reflexion.absent).toEqual([]);
  });
});

describe('mismatch and coupling', () => {
  it('flags a sync cycle between quanta', () => {
    const { findings } = integrate(hand(2, { relationships: [rel('R-a', 'C1', 'C2', 'sync'), rel('R-b', 'C2', 'C1', 'sync')] }), K);
    const cycle = findings.find((f) => f.ruleId === RULES.SYNC_CYCLE)!;
    expect(cycle.relatedIds).toEqual(['Q1', 'Q2', 'X1', 'X2']);
  });

  it('flags a KEEP_SHARED or UNKNOWN store shared by quanta, with a mediator bridge', () => {
    const { output, findings } = integrate(hand(3, { stores: [{ id: 'D1', name: 'Bookings', members: ['C1', 'C2', 'C3'], policy: 'UNKNOWN' }] }), K);
    expect(output!.connectors.map((c) => `${c.fromQuantum}-${c.toQuantum}:${c.kind}`)).toEqual(['Q1-Q2:shared_data', 'Q1-Q3:shared_data', 'Q2-Q3:shared_data']);
    const shared = findings.find((f) => f.ruleId === RULES.SHARED_STORE_ACROSS_QUANTA)!;
    expect(shared).toMatchObject({ recordId: 'D1', severity: 'warning' });
    expect(shared.bridge).toMatch(/^mediator/);
  });

  it('finds the feature mismatch of messages into a layered quantum, and none for a store shared with an event-driven one', () => {
    const input = hand(2, {
      relationships: [rel('R-a', 'C2', 'C1', 'async')],
      stores: [{ id: 'D1', members: ['C1', 'C2'], policy: 'SPLITTABLE' }],
      style: { status: 'approved', l1: 'event_driven', quanta: [{ componentIds: ['C1'], style: 'layered' }, { componentIds: ['C2'], style: 'event_driven' }] },
    });
    const { findings } = integrate(input, K);
    const bridges = findings.filter((f) => f.ruleId === RULES.STYLE_FEATURE_MISMATCH).map((f) => f.bridge!.split(':')[0]);
    expect(bridges).toEqual(['smart connector']); // X2 Q2→Q1 message into layered; event_driven has shared variables (Abd-Allah Table 6), so X1's shared store is no feature mismatch
  });
});

describe('reflexion', () => {
  it('reports changed modes, relationships without an edge and edges without a relationship', () => {
    const input = hand(3, { relationships: [rel('R-a', 'C1', 'C2', 'sync'), rel('R-b', 'C2', 'C3', 'sync')] });
    input.edges = [{ id: 'R-a', source: 'C1', target: 'C2', mode: 'ASYNC' }, { id: 'E9', source: 'C3', target: 'C1', mode: 'SYNC' }];
    const { output, findings } = integrate(input, K);
    expect(output!.reflexion).toEqual({ convergent: [], divergent: ['R-a', 'E9'], absent: ['R-b'] });
    expect(findings.filter((f) => f.family === 'reflexion').map((f) => [f.ruleId, f.recordId])).toEqual([[RULES.DIVERGENCE, 'R-a'], [RULES.ABSENCE, 'R-b'], [RULES.DIVERGENCE, 'E9']]);
    // The connector takes the reviewed mode: R-a is a message, R-b (no edge) keeps the model's sync.
    expect(output!.connectors.map((c) => [c.relationshipIds[0], c.kind])).toEqual([['R-a', 'message'], ['R-b', 'call']]);
  });

  it('counts a mode the model left unknown and the reviewer answered in 4.5 as convergent, not the other way round', () => {
    const input = hand(3, { relationships: [rel('R-a', 'C1', 'C2', 'unknown'), rel('R-b', 'C2', 'C3', 'sync')] });
    input.edges = [{ id: 'R-a', source: 'C1', target: 'C2', mode: 'ASYNC' }, { id: 'R-b', source: 'C2', target: 'C3', mode: 'UNKNOWN' }];
    const { output, findings } = integrate(input, K);
    expect(output!.reflexion).toEqual({ convergent: ['R-a'], divergent: ['R-b'], absent: [] });
    expect(findings.filter((f) => f.ruleId === RULES.DIVERGENCE).map((f) => f.recordId)).toEqual(['R-b']);
  });
});

describe('quality scenarios and obligations', () => {
  it('marks a scenario over two sync connectors under a response-time NFR as a sensitivity point', () => {
    const input = hand(3, {
      relationships: [rel('R-a', 'C1', 'C2', 'sync'), rel('R-b', 'C2', 'C3', 'sync')],
      scenarios: [{ id: 'S1', componentIds: ['C1', 'C2', 'C3'], relationshipIds: ['R-a', 'R-b'] }],
      characteristics: [{ id: 'CH1', quality: 'performance', sourceRequirementIds: ['R9'], componentIds: ['C1'] }],
      requirements: [{ id: 'R9', kind: 'NFR', text: 'p95 under 1 s' }],
      mapping: [{ requirementId: 'R9', status: 'system_wide' }],
    });
    const chain = integrate(input, K).findings.find((f) => f.ruleId === RULES.SYNC_CHAIN)!;
    expect(chain).toMatchObject({ recordId: 'S1', atamKind: 'sensitivity_point', family: 'quality' });
    expect(chain.relatedIds).toEqual(['S1', 'X1', 'X2', 'CH1', 'R9']);
  });

  it('flags an NFR nothing carries, and keeps one whose mapping is unknown as info', () => {
    const input = hand(1, {
      requirements: [{ id: 'R8', kind: 'NFR', text: 'audit every change' }, { id: 'R9', kind: 'CONSTRAINT', text: 'runs on Linux' }],
      mapping: [{ requirementId: 'R8', status: 'not_covered' }, { requirementId: 'R9', status: 'unknown' }],
    });
    const { output, findings } = integrate(input, K);
    expect(output!.obligations.map((o) => [o.requirementId, o.status])).toEqual([['R8', 'unassigned'], ['R9', 'unknown']]);
    expect(findings.filter((f) => f.ruleId === RULES.UNASSIGNED_OBLIGATION).map((f) => [f.recordId, f.severity])).toEqual([['O1', 'warning'], ['O2', 'info']]);
  });

  it('counts for a trade-off what holds on both ends of the connector or shares a source with it, not every need of either end', () => {
    const need = (id: string, quality: string, componentIds: string[], source: string) => ({ id, quality, componentIds, sourceRequirementIds: [source] });
    const input = hand(3, {
      relationships: [rel('R-a', 'C1', 'C2', 'sync', ['R1']), rel('R-b', 'C2', 'C3', 'sync', ['R2'])],
      stores: [{ id: 'D1', members: ['C1', 'C3'], policy: 'SPLITTABLE' }],
      characteristics: [
        need('CH1', 'performance', ['C1', 'C2'], 'R9'), need('CH2', 'security', ['C1', 'C3'], 'R8'), need('CH3', 'availability', ['C3'], 'R1'),
        need('CH4', 'privacy', ['C1', 'C3'], 'R7'), need('CH5', 'other', ['C1', 'C2', 'C3'], 'R6'),
      ],
    });
    const tradeoffs = integrate(input, K).findings.filter((f) => f.ruleId === RULES.TRADEOFF_POINT);
    expect(tradeoffs.map((f) => f.message.split(':')[0])).toEqual([
      'X1 Q1→Q2 serves performance, availability (CH1, CH3)', // CH3 shares R1 with the call
      'X2 Q1→Q3 serves security, privacy (CH2, CH4)', // the store's members at both ends
    ]);
  });

  it('says how well a connector is grounded: the strongest basis of its dependencies', () => {
    const at = (id: string, from: string, to: string, basis: string) => ({ ...rel(id, from, to, 'sync' as const), basis });
    const input = hand(3, {
      relationships: [at('R-a', 'C1', 'C2', 'unknown'), at('R-b', 'C2', 'C3', 'unknown'), at('R-c', 'C2', 'C3', 'inferred')],
      stores: [{ id: 'D1', members: ['C1', 'C3'], policy: 'SPLITTABLE' }],
    });
    expect(integrate(input, K).output!.connectors.map((c) => [c.id, c.kind, c.evidence])).toEqual([['X1', 'call', 'unknown'], ['X2', 'shared_data', 'inferred'], ['X3', 'call', 'inferred']]);
  });

  it('never reads the id of a question as a quantum, lists a step 6 question once, and says what is on record about each', () => {
    const input = hand(3, {
      characteristics: [
        { id: 'CH4', quality: 'performance', componentIds: ['C1', 'C3'], sourceRequirementIds: ['R9'], question: 'Per scenario or overall?' },
        { id: 'CH5', quality: 'security', componentIds: [], sourceRequirementIds: ['R8'], question: 'Which data?' },
        { id: 'CH6', quality: 'availability', componentIds: [], sourceRequirementIds: ['R7'], question: 'At night too?' },
      ],
      openQuestions: [
        { id: 'Q1', question: 'What then?' }, // step 7 of a run stored before its questions were RQ1, RQ2, ...
        { id: 'RQ1', question: 'Who owns it?', componentIds: ['C2', 'C3'] },
        { id: 'I7', question: 'Expected load?', neededBy: 'later' },
        { id: 'CH4', question: 'Per scenario or overall?', componentIds: ['C1', 'C3'], requirementIds: ['R9'] },
        { id: 'CH6', question: 'At night too?', requirementIds: ['R7'] },
      ],
    });
    const { output, findings } = integrate(input, K);
    const asked = findings.filter((f) => f.ruleId === RULES.OPEN_QUESTION);
    expect(asked.map((f) => f.message)).toEqual([
      'Open question Q1 has no component on record: "What then?".',
      'Open question RQ1 spans Q2, Q3: "Who owns it?".',
      'Open question I7 is needed only later: "Expected load?".',
      'Open question CH4 spans Q1, Q3: "Per scenario or overall?".',
      'Open question CH6 is about the whole system: "At night too?".',
      'Characteristic CH5 (security) is system-wide and still asks: "Which data?".',
    ]);
    expect(asked.map((f) => f.recordId)).toEqual(['Q1', 'RQ1', 'I7', 'CH4', 'CH6', 'CH5']);
    const records = asked.map((f) => output!.checks.find((c) => c.findingId === f.id)!);
    expect(records.map((c) => c.affects)).toEqual([[], ['Q2', 'Q3'], [], ['Q1', 'Q3'], [], []]);
    expect(records.map((c) => c.scenarioOrCharacteristicIds)).toEqual([[], [], [], ['CH4'], ['CH6'], ['CH5']]);
  });

  it('records a connector no check flags as a non-risk', () => {
    const input = hand(2, {
      relationships: [rel('R-a', 'C1', 'C2', 'sync')],
      style: { status: 'approved', l1: 'service_based', quanta: [{ componentIds: ['C1'], style: 'layered' }, { componentIds: ['C2'], style: 'layered' }] },
    });
    const { output } = integrate(input, K);
    expect(output!.checks.filter((c) => c.atamKind === 'non_risk' && c.findingId === null).map((c) => c.affects)).toEqual([['X1', 'Q1', 'Q2']]);
  });
});

describe('readiness', () => {
  it('blocks when the groups no longer fit the model, and drops unknown references', () => {
    const input = hand(2, { relationships: [rel('R-a', 'C1', 'C9', 'sync')] });
    input.selection = { id: 's', round: 1, groups: [['C1', 'C7']] };
    const { findings } = integrate(input, K);
    expect(findings.filter((f) => f.severity === 'blocking').map((f) => f.ruleId)).toEqual([RULES.STALE_QUANTA, RULES.STALE_QUANTA]);
    expect(findings.find((f) => f.ruleId === RULES.UNKNOWN_REFERENCE)).toMatchObject({ recordId: 'R-a' });
  });

  it('answers a malformed input with one blocking finding and no output', () => {
    const result = integrate({ revision: 'x' }, K);
    expect(result.output).toBeNull();
    expect(result.findings).toMatchObject([{ id: 'F1', ruleId: RULES.SCHEMA, severity: 'blocking' }]);
  });
});

describe('the architect review', () => {
  const findings = integrate(demoInput(), K).findings;
  const warnings = findings.filter((f) => f.severity === 'warning').map((f) => f.id);
  const base = { findings, resolutions: [], earlier: [], inputDigest: 'd1', proposalHash: 'h1', stale: false, provisionalStyle: true };

  it('needs a comment to keep a finding outstanding and refuses unknown findings', () => {
    expect(resolve(findings, [], { findingId: 'F99', resolution: 'resolved_by_change' }, 'd1', NOW)).toMatchObject({ ok: false, kind: 'bad_request' });
    expect(resolve(findings, [], { findingId: 'F1', resolution: 'accepted_outstanding' }, 'd1', NOW)).toMatchObject({ ok: false, ruleId: RULES.RESOLUTION_INVALID });
    const ok = resolve(findings, [], { findingId: 'F1', resolution: 'accepted_outstanding', comment: 'Access control must answer for both.' }, 'd1', NOW);
    expect(ok).toMatchObject({ ok: true, record: { id: 'RS1', findingId: 'F1', ruleId: RULES.SYNC_CONNASCENCE, inputDigest: 'd1' } });
  });

  it('refuses approval until every warning is resolved or outstanding, then records a provisional approval', () => {
    expect(decide(base, { decision: 'HUMAN_APPROVED', comment: 'ok' }, NOW)).toMatchObject({ ok: false, kind: 'refused' });
    let resolutions: any[] = [];
    for (const id of warnings) {
      const r = resolve(findings, resolutions, { findingId: id, resolution: 'accepted_outstanding', comment: 'Known.' }, 'd1', NOW);
      if (r.ok) resolutions = r.resolutions;
    }
    expect(currentResolutions(resolutions, 'd1', findings).size).toBe(warnings.length);
    expect(currentResolutions(resolutions, 'd2', findings).size).toBe(0); // resolutions of another input do not apply
    expect(decide({ ...base, resolutions }, { decision: 'HUMAN_APPROVED' }, NOW)).toMatchObject({ ok: false, kind: 'bad_request' }); // provisional needs a comment
    const approved = decide({ ...base, resolutions }, { decision: 'HUMAN_APPROVED', comment: 'Provisional until 4.6 is approved.' }, NOW);
    expect(approved).toMatchObject({ ok: true, record: { id: 'D1', provisional: true, outstandingFindingIds: warnings, proposalHash: 'h1' } });
  });

  it('refuses any decision on a stale result, approval with a blocking finding, and a rejection without a comment', () => {
    expect(decide({ ...base, stale: true }, { decision: 'HUMAN_REJECTED', comment: 'no' }, NOW)).toMatchObject({ ok: false, kind: 'refused' });
    const blocking = integrate({ revision: 'x' }, K).findings;
    expect(decide({ ...base, findings: blocking }, { decision: 'HUMAN_APPROVED', comment: 'x' }, NOW)).toMatchObject({ ok: false, reason: expect.stringContaining('Blocking') });
    expect(decide(base, { decision: 'HUMAN_REJECTED' }, NOW)).toMatchObject({ ok: false, kind: 'bad_request' });
    expect(decide(base, { decision: 'HUMAN_REJECTED', comment: 'Split C4 differently.' }, NOW)).toMatchObject({ ok: true, record: { provisional: false } });
  });
});

describe('system architecture drawing', () => {
  it('draws one package per quantum with its style, external systems outside, and one labelled arrow per connector', () => {
    const input = demoInput();
    input.style = { status: 'approved', l1: 'service_based', quanta: [{ componentIds: ['C4'], style: 'event_driven' }] };
    const { output } = integrate(input, K);
    const puml = systemPuml(output!, new Map([['C2', 'Hồ sơ bệnh nhân']]), 'Clinic');
    expect(puml).toContain('title Clinic — system architecture (rev 2, stage 4.7, provisional)');
    // A package is named by its id: the names of its components are on the boxes in it, and are not said twice.
    expect(bare(puml)).toContain('package "Quantum Q1 «style unknown»" as Q1 {\n  component "');
    expect(bare(puml)).toContain('package "Quantum Q3 «event-driven»" as Q3 {');
    expect(puml).toContain('\nhide stereotype\n');
    expect(bare(puml)).toContain('  component "Hồ sơ bệnh nhân" as C2');
    expect(puml).toContain('Q2 ---> Q3 : X1 call\\nsync/unknown/unknown');
    expect(puml).toContain('!pragma layout smetana');
    // Only the signs that are in the picture: one connector, a call, and no external system.
    expect(legendRows(puml)).toEqual([
      ['Package', 'a quantum: components that are built and deployed together in «»: its architecture style'],
      ['Lines', 'solid arrow: call that waits for the answer'],
      ['Marks', 'X: connector between two quanta, with its communication / consistency / coordination'],
    ]);
    expect(puml).not.toMatch(/not drawn|\(\?\)/i); // both dependencies are in X1, and both are inferred
  });

  it('draws a dependency on an external system as an arrow from the quantum that has it, in its mode', () => {
    const input = demoInput();
    input.components = [...input.components!, { id: 'C9', name: 'SMS gateway', kind: 'external_system' }];
    const at = (id: string, from: string, to: string, mode: 'sync' | 'async' | 'unknown', basis = 'explicit') => ({ ...rel(id, from, to, mode), basis });
    input.relationships = [...input.relationships!, at('REL9', 'C1', 'C9', 'async'), at('REL10', 'C1', 'C9', 'async', 'unknown'), at('REL11', 'C2', 'C9', 'sync'), at('REL12', 'C9', 'C1', 'unknown')];
    const { output } = integrate(input, K);
    const puml = systemPuml(output!, new Map(), 'Clinic');
    expect(bare(puml)).toContain('component "«external»\\nSMS gateway" as C9 <<external>>');
    expect(puml.split('\n').filter((l) => /\bC9 (?:<<use>> )?:|^C9 /.test(l))).toEqual(['Q1 ---> C9 <<use>> : REL9, REL10 (?)', 'Q2 ---> C9 : REL11', 'C9 -[#C2410C]--> Q1 <<use>> : REL12']);
    expect(legendRows(puml).find(([name]) => name === 'Marks')![1]).toMatch(/^REL: dependency with that number in the component diagram.*\(\?\): unknown, needs Solution Architect confirmation$/);
    expect(legendRows(puml).find(([name]) => name === 'Lines')![1]).toMatch(/dashed arrow: message.*orange arrow: not known/);
  });

  it('marks a connector nothing confirms and says how many dependencies inside quanta it leaves out', () => {
    const input = demoInput();
    input.relationships = [...input.relationships!.map((r) => ({ ...r, basis: 'unknown' })), rel('REL4', 'C2', 'C3', 'sync'), rel('REL5', 'C3', 'C2', 'async')];
    const { output } = integrate(input, K);
    expect(output!.quanta.map((q) => q.relationshipIds)).toEqual([[], ['REL4', 'REL5'], []]);
    const puml = systemPuml(output!, new Map(), 'Clinic');
    expect(puml).toContain('Q2 ---> Q3 : X1 (?) call\\nsync/unknown/unknown');
    expect(legendRows(puml)).toContainEqual(['Not drawn', '2 dependencies inside quanta, the component diagram shows them']);
  });

  it('prints input text literally: a new line in the title or a creole image in a name adds no PlantUML line', () => {
    const { output } = integrate(demoInput(), K);
    const puml = systemPuml(output!, new Map([['C2', 'Records ] <img:/etc/hosts.png>']]), 'Clinic\nskinparam backgroundColor red');
    expect(puml).not.toContain('\nskinparam backgroundColor red');
    expect(puml).toContain('title Clinic skinparam backgroundColor red — system architecture');
    expect(puml).not.toContain('<img:');
    expect(bare(puml).replaceAll('\\n', ' ')).toContain('component "Records <U+005D> <U+003C>img:/etc/hosts.png<U+003E>" as C2');
  });
});
