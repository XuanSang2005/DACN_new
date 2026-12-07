import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { build, COMPAT_DIR, crossCell, loadInputs, peerCell, type Inputs } from './compat-build.js';

const inp = loadInputs();
const built = build(inp);
const clone = (i: Inputs): Inputs => ({ ...i, features: new Map([...i.features].map(([k, v]) => [k, { ...v, dataTransfers: [...v.dataTransfers] }])) });
const c = (U: string, L: string) => built.cross.find((x) => x.a === U && x.b === L)!;
const a = (s: string, t: string) => built.peer.find((x) => (x.a === s && x.b === t) || (x.a === t && x.b === s))!;
const fired = (cell: { checks: { status: string; family: string }[] }) => cell.checks.filter((k) => k.status === 'fail').map((k) => k.family);

describe('compatibility tables v4', () => {
  it('the committed tables are exactly what the inputs give (no hand edits)', () => {
    for (const [name, text] of Object.entries(built.files)) expect(readFileSync(join(COMPAT_DIR, name), 'utf8'), name).toBe(text);
  });

  it('failure control: a changed input changes the committed table, so the check above can fail', () => {
    const broken = clone(inp);
    broken.features.get('event_driven')!.dataTransfers = ['implicit_global_network']; // the v3 reading of Table 6
    const text = build(broken).files['style_compatibility.csv'];
    expect(text).not.toBe(readFileSync(join(COMPAT_DIR, 'style_compatibility.csv'), 'utf8'));
    expect(fired(crossCell(broken, 'service_based', 'event_driven'))).toContain('#11');
  });

  it('event-driven accepts shared data (Abd-Allah Table 6), so #11 no longer fires into it', () => {
    expect(fired(c('service_based', 'event_driven'))).not.toContain('#11');
    expect(fired(c('space_based', 'event_driven'))).not.toContain('#11');
    expect(fired(c('service_based', 'pipeline'))).toEqual(['#11']); // pipe-and-filter keeps explicit data connectors only
  });

  it('boundary adapters are graded alike: #15 (remote endpoint) and #9/#12 (event consumer) both fit naturally across levels', () => {
    expect(c('event_driven', 'layered')).toMatchObject({ grade: 'fits_naturally', value: 1 });
    expect(c('microservices', 'layered')).toMatchObject({ grade: 'fits_naturally', value: 1 });
    expect(c('event_driven', 'layered').checks.find((k) => k.family === '#9/#12')!.status).toBe('note');
  });

  it('nesting one distributed style inside a unit of another is risky for every pair (D1 no longer depends on a flag)', () => {
    const distributed = ['microservices', 'service_based', 'event_driven', 'space_based'];
    for (const U of distributed) for (const L of distributed) if (U !== L) expect(c(U, L).grade, `${U}|${L}`).toBe('risky');
    for (const s of [...distributed, 'orchestration_soa']) expect(c(s, s)).toMatchObject({ grade: 'same_style', value: 1 });
  });

  it('two risky families give should_not: a central orchestrator inside a distributed unit', () => {
    expect(c('microservices', 'orchestration_soa')).toMatchObject({ grade: 'should_not', value: 0.1 });
    expect(fired(c('microservices', 'orchestration_soa')).sort()).toEqual(['D1', 'G1']);
  });

  it('at one level, microservices + event-driven fit naturally and single-node + distributed styles cannot share the level', () => {
    expect(a('microservices', 'event_driven')).toMatchObject({ grade: 'fits_naturally', value: 1 });
    expect(a('layered', 'microkernel')).toMatchObject({ grade: 'fits_naturally', value: 1 });
    expect(a('layered', 'event_driven')).toMatchObject({ grade: 'should_not' });
    expect(a('event_driven', 'space_based')).toMatchObject({ grade: 'extra_effort' }); // two event systems
  });

  it('at one level, the units of a non-triggering style take events at their port (#9/#12 is a note, not a cost)', () => {
    expect(a('event_driven', 'service_based')).toMatchObject({ grade: 'fits_naturally', value: 1 });
    expect(a('event_driven', 'service_based').checks.filter((k) => k.family === '#9/#12').map((k) => k.status)).toContain('note');
  });

  it('#12 reads data transfers, not triggering: a target with implicit or explicit data connectors passes', () => {
    const check = (cell: ReturnType<typeof crossCell>) => cell.checks.find((k) => k.family === '#9/#12')!;
    expect(check(crossCell(inp, 'event_driven', 'service_based')).via).toContain('data_transfers');
    const m = clone(inp);
    m.features.get('layered')!.triggering = 'yes'; // #9 off; layered still has no data connectors, so #12 alone must fire
    expect(check(crossCell(m, 'event_driven', 'layered')).status).toBe('note');
    m.features.get('layered')!.dataTransfers = ['explicit_data_connectors'];
    expect(check(crossCell(m, 'event_driven', 'layered')).status).toBe('pass');
  });

  it('escalation counts distinct families: one risky family seen in both directions stays risky', () => {
    const m = clone(inp);
    m.decisions = new Map(inp.decisions);
    for (const n of ['5', '7']) m.decisions.set(n, { ...inp.decisions.get(n)!, peer: 'risky' });
    const cell = peerCell(m, 'event_driven', 'space_based'); // #5/#7 fires in both directions
    expect(cell.checks.filter((k) => k.status === 'fail').length).toBe(2);
    expect(cell.grade).toBe('risky');
    m.decisions.set('G1', { ...inp.decisions.get('G1')!, peer: 'risky' });
    expect(peerCell(m, 'event_driven', 'orchestration_soa').grade).toBe('risky'); // G1 alone
  });

  it('A is symmetric by construction and every value is an E19 answer value', () => {
    for (const x of built.peer) expect(peerCell(inp, x.b, x.a).value).toBe(x.value);
    const allowed = new Set([...Object.values(inp.values), 0, 1]);
    for (const x of [...built.cross, ...built.peer]) expect(allowed.has(x.value), `${x.a}|${x.b}`).toBe(true);
  });

  it('mutation: grading #11 as fits_naturally raises service_based|pipeline, so the grade column decides the value', () => {
    const m = clone(inp);
    m.decisions = new Map(inp.decisions);
    m.decisions.set('11', { ...inp.decisions.get('11')!, cross: 'fits_naturally' });
    expect(crossCell(m, 'service_based', 'pipeline').value).toBe(1);
    expect(c('service_based', 'pipeline').value).toBe(0.7);
  });
});
