import { readdirSync, readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ComponentModel } from '../../contracts/model.js';
import { legendRows } from '../../core/read-legend.js';
import { generate } from './generate.js';
import { renderSvg } from './render.js';
import { checkRendered } from './rules.js';
import { renderModel } from './step.js';

// Spy on the real renderer: jar tests still run it, pure tests can assert it was not called.
vi.mock('./render.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./render.js')>();
  return { ...actual, renderSvg: vi.fn(actual.renderSvg) };
});

const CASES = new URL('../../../cases/', import.meta.url);

function readJson(relative: string): any {
  return JSON.parse(readFileSync(new URL(relative, CASES), 'utf8'));
}

const clinic = readJson('clinic/gold/model.json');
const mama = readJson('mama-crm/reference/model.json');
const TITLE = 'Hệ thống đặt lịch phòng khám';

function component(id: string, name = `Component ${id}`, kind = 'component') {
  return { id, name, kind, purpose: 'Test purpose.', responsibilities: [], boundaryRationale: null };
}

/** Without a mode, as a model stored before the field existed. */
function relationship(id: string, from: string, to: string, basis = 'explicit', capability = 'uses') {
  return { id, from, to, capability, sourceRequirementIds: [], basis, rationale: null };
}

function ruleIds(findings: { ruleId: string }[]): string[] {
  return findings.map((f) => f.ruleId);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

/** Lines between `package "..." {` and its closing `}`. */
function packageBody(puml: string): string[] {
  const lines = puml.split('\n');
  const start = lines.findIndex((l) => l.startsWith('package '));
  const end = lines.indexOf('}', start);
  return start === -1 ? [] : lines.slice(start + 1, end);
}

/** The look-up table of the legend, without the notes above it. */
const tableOf = (puml: string) => legendRows(puml).filter((r) => r.length > 2);

function countEntities(svg: string): number {
  return (svg.match(/class="entity"/g) ?? []).length;
}

function countLinks(svg: string): number {
  return (svg.match(/class="link"/g) ?? []).length;
}

beforeEach(() => {
  vi.mocked(renderSvg).mockClear();
});

describe('8-render generate (pure)', () => {
  it('1. clinic gold: 3 components in the package, 3 arrows styled by basis and marked by mode, legend', () => {
    const { puml, displayed, findings } = generate(clinic, { title: TITLE, layout: 'smetana' });
    expect(findings).toEqual([]);
    const lines = puml.split('\n');
    expect(lines.slice(0, 4)).toEqual([
      '@startuml',
      '!pragma layout smetana',
      'skinparam componentStyle uml2',
      'skinparam shadowing false',
    ]);
    expect(lines.some((l) => l.startsWith('title'))).toBe(false);
    expect(puml).toContain(`package "${TITLE}" {`);
    expect(packageBody(puml)).toEqual([
      '  component "Quản lý lịch hẹn" as n1',
      '  component "Kiểm soát truy cập" as n2',
      '  component "Tra cứu dữ liệu" as n3',
    ]);
    expect(lines).toContain('n3 .[#888888].> n2 : kiểm tra quyền xem dữ liệu\\n«sync»');
    expect(lines).toContain('n1 .[#888888].> n2 : xác định người thực hiện\\nthao tác «sync»');
    expect(lines).toContain('n3 .[#D9480F].> n1 : đọc lịch hẹn để hiển thị (?)');
    expect(legendRows(puml).slice(0, 1)).toEqual([['Lines', 'dashed arrow: the component at the tail depends on the one at the head']]);
    expect(legendRows(puml)).toContainEqual(['Mode', '«sync»: waits for the answer · «async»: hands the work on without waiting for it none: not known']);
    expect(puml).toMatch(/legend[\s\S]*explicit[\s\S]*inferred[\s\S]*unknown[\s\S]*endlegend\n@enduml\n$/);
    expect(displayed).toEqual({ componentIds: ['C1', 'C2', 'C3'], relationshipIds: ['REL1', 'REL2', 'REL3'], foldedRelationshipIds: [] });
    // Neither rationale nor responsibilities leak into the diagram.
    expect(puml).not.toContain('R4 yêu cầu');
    expect(puml).not.toContain('Chặn bệnh nhân');
  });

  it('1b. explicit arrows are plain, layout other than smetana omits the pragma', () => {
    const model = { components: [component('a'), component('b')], relationships: [relationship('r', 'a', 'b')] };
    const smetana = generate(model, { title: 'T' }).puml;
    expect(smetana).toContain('!pragma layout smetana');
    expect(smetana).toContain('n1 ..> n2 : uses');
    expect(smetana).not.toContain('linetype ortho');
    const dot = generate(model, { title: 'T', layout: 'dot' }).puml;
    expect(dot).not.toContain('!pragma');
    expect(dot).toContain('skinparam linetype ortho');
  });

  it('1c. dot: ball-and-socket between internal components (socket on the consumer), dashed arrow to an external system', () => {
    const model = {
      components: [component('a', 'Orders'), component('b', 'Stock'), component('c', 'Audit'), component('x', 'Bank', 'external_system')],
      relationships: [relationship('REL1', 'a', 'b'), relationship('REL2', 'a', 'c', 'inferred'), relationship('REL5', 'b', 'c', 'unknown'), relationship('REL17', 'a', 'x')],
    };
    const { puml } = generate(model, { title: 'T', layout: 'dot' });
    const lines = puml.split('\n');
    // dot always numbers the connections and lists the capabilities under the diagram.
    expect(lines).toContain('n1 -(0- n2 : 1');
    expect(lines).toContain('n1 -[#888888](0- n3 : 2');
    // The number is the one of the id, not the place in the list: ids have gaps once step 7 dropped a dependency.
    expect(lines).toContain('n2 -[#D9480F](0- n3 : 5 (?)');
    expect(lines).toContain('n1 ..> n4 : 17');
    // The table is looked up by the component a line starts at, named once; a number has the colour of its line.
    expect(tableOf(puml)).toEqual([
      ['Component', 'REL', 'Depends on', 'For'],
      ['Orders', '1', 'Stock', 'uses'], ['', '2', 'Audit', 'uses'], ['', '17', 'Bank', 'uses'], ['Stock', '5 (?)', 'Audit', 'uses'],
    ]);
    for (const number of ['<color:#000000><b>17</b></color>', '<color:#888888><b>2</b></color>', '<color:#D9480F><b>5 (?)</b></color>']) expect(puml).toContain(number);
    expect(legendRows(puml)[0]![0]).toBe('Lines');
    expect(legendRows(puml)[0]![1]).toMatch(/^ball: provides the interface · socket: requires it/);
  });

  it('1d. a model written by hand, whose ids are not REL<n>, numbers its dependencies in order', () => {
    const model = {
      components: [component('a', 'Orders'), component('b', 'Stock')],
      relationships: [relationship('rel_orders_stock_01', 'a', 'b'), relationship('REL9', 'b', 'a')],
    };
    const { puml } = generate(model, { title: 'T', layout: 'dot' });
    const lines = puml.split('\n');
    expect(lines).toContain('n1 -(0- n2 : 1');
    expect(lines).toContain('n2 -(0- n1 : 2');
    expect(tableOf(puml)).toEqual([['Component', '#', 'Depends on', 'For'], ['Orders', '1', 'Stock', 'uses'], ['Stock', '2', 'Orders', 'uses']]);
  });

  it('2. same model gives byte-identical puml', () => {
    const a = generate(mama, { title: 'MaMa-CRM', layout: 'smetana' });
    const b = generate(structuredClone(mama), { title: 'MaMa-CRM', layout: 'smetana' });
    expect(a.puml).toBe(b.puml);
    expect(a).toEqual(b);
  });

  it('3. external_system sits outside the package with <<external>>', () => {
    const model = {
      components: [component('ext', 'Payment Gateway', 'external_system'), component('in', 'Billing')],
      relationships: [relationship('r', 'in', 'ext')],
    };
    const { puml } = generate(model, { title: 'Shop' });
    expect(packageBody(puml)).toEqual(['  component "Billing" as n2']);
    expect(puml.split('\n')).toContain('component "Payment Gateway" <<external>> as n1');
  });

  it('4. duplicate component id: first kept, later one dropped', () => {
    const model = {
      components: [component('a', 'First'), component('a', 'Second'), component('b')],
      relationships: [relationship('r', 'a', 'b'), relationship('r', 'b', 'a')],
    };
    const { puml, displayed, findings } = generate(model, { title: 'T' });
    expect(findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP8-DUPLICATE-ID', severity: 'warning', path: '/components/1/id', recordId: 'a' }),
      expect.objectContaining({ ruleId: 'STEP8-DUPLICATE-ID', severity: 'warning', path: '/relationships/1/id', recordId: 'r' }),
    ]);
    expect(puml).toContain('"First"');
    expect(puml).not.toContain('"Second"');
    expect(displayed).toEqual({ componentIds: ['a', 'b'], relationshipIds: ['r'], foldedRelationshipIds: [] });
  });

  it('5. dangling reference drops only that relationship', () => {
    const model = {
      components: [component('a'), component('b')],
      relationships: [relationship('bad', 'a', 'ghost'), relationship('good', 'a', 'b')],
    };
    const { puml, displayed, findings } = generate(model, { title: 'T' });
    expect(findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP8-DANGLING-REF', severity: 'warning', path: '/relationships/0/to', recordId: 'bad' }),
    ]);
    expect(puml).toContain('n1 ..> n2 : uses');
    expect(displayed.relationshipIds).toEqual(['good']);
  });

  it('6. from = to is a self relation', () => {
    const model = {
      components: [component('a'), component('b')],
      relationships: [relationship('self', 'a', 'a'), relationship('ok', 'a', 'b')],
    };
    const { displayed, findings } = generate(model, { title: 'T' });
    expect(findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP8-SELF-RELATION', severity: 'warning', path: '/relationships/0', recordId: 'self' }),
    ]);
    expect(displayed.relationshipIds).toEqual(['ok']);
  });

  it('8. isolated component is reported and still displayed', () => {
    const model = {
      components: [component('a'), component('b'), component('alone')],
      relationships: [relationship('r', 'a', 'b')],
    };
    const { puml, displayed, findings } = generate(model, { title: 'T' });
    expect(findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP8-ISOLATED-COMPONENT', severity: 'info', path: '/components/2', recordId: 'alone' }),
    ]);
    expect(displayed.componentIds).toEqual(['a', 'b', 'alone']);
    expect(puml).toContain('component "Component alone" as n3');
  });

  it('9. component without name: schema finding at the field, its relationship dangles', () => {
    const broken: Record<string, unknown> = component('b');
    delete broken.name;
    const model = {
      components: [component('a'), broken, component('c')],
      relationships: [relationship('r1', 'a', 'b'), relationship('r2', 'a', 'c')],
    };
    const { displayed, findings } = generate(model, { title: 'T' });
    expect(findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP8-SCHEMA', severity: 'warning', path: '/components/1/name', recordId: 'b' }),
      expect.objectContaining({ ruleId: 'STEP8-DANGLING-REF', path: '/relationships/0/to', recordId: 'r1' }),
    ]);
    expect(displayed).toEqual({ componentIds: ['a', 'c'], relationshipIds: ['r2'], foldedRelationshipIds: [] });
  });

  it('9b. schema findings point at the exact field, including unknown and nested ones', () => {
    const model = {
      components: [
        { ...component('a'), colour: 'red' },
        { ...component('b'), responsibilities: [{ id: 'b.R1', text: ' ', sourceRequirementIds: [], basis: 'explicit' }] },
        component('c'),
        component('d'),
      ],
      relationships: [{ ...relationship('r', 'c', 'd'), basis: 'maybe' }, relationship('r2', 'c', 'd')],
      extra: 1,
    };
    const { findings, displayed } = generate(model, { title: 'T' });
    expect(findings.filter((f) => f.ruleId === 'STEP8-SCHEMA').map((f) => f.path)).toEqual([
      '/extra',
      '/components/0/colour',
      '/components/1/responsibilities/0/text',
      '/relationships/0/basis',
    ]);
    expect(displayed).toEqual({ componentIds: ['c', 'd'], relationshipIds: ['r2'], foldedRelationshipIds: [] });
  });

  it('10. displayed matches exactly what the puml declares', () => {
    const model = structuredClone(mama);
    model.components.push(component('cmp_import_handler', 'Duplicate'));
    model.relationships.push(relationship('ghost', 'cmp_reporting', 'nowhere'));
    const { puml, displayed } = generate(model, { title: 'MaMa-CRM' });
    const lines = puml.split('\n');
    const declared = lines.filter((l) => /^\s*component ".*" (<<external>> )?as n\d+$/.test(l));
    const arrows = lines.filter((l) => /^n\d+ \.(\[#[0-9A-F]{6}\]\.)?> n\d+ : /.test(l));
    expect(declared).toHaveLength(11);
    expect(arrows).toHaveLength(18);
    expect(displayed.componentIds).toEqual(mama.components.map((c: any) => c.id));
    expect(displayed.relationshipIds).toEqual(mama.relationships.map((r: any) => r.id));
    // Aliases follow model order and ids are never used as aliases.
    const aliasOf = (id: string) => `n${mama.components.findIndex((c: any) => c.id === id) + 1}`;
    expect(declared.map((l) => l.slice(l.lastIndexOf(' ') + 1)).sort()).toEqual(
      mama.components.map((c: any) => aliasOf(c.id)).sort(),
    );
    expect(lines).toContain('component "Mandator" <<external>> as n1');
    expect(lines).toContain('  component "Import Handler" as n3');
    expect(puml).not.toContain('cmp_import_handler');
  });

  it('a known mode is appended to the label and has a column in the table; unknown or missing adds nothing and no legend line', () => {
    const model = {
      components: [component('a'), component('b'), component('c')],
      relationships: [{ ...relationship('r1', 'a', 'b'), mode: 'async' }, { ...relationship('r2', 'b', 'c', 'unknown'), mode: 'sync' }, { ...relationship('r3', 'a', 'c'), mode: 'unknown' }],
    };
    const { puml, findings } = generate(model, { title: 'T' });
    expect(findings).toEqual([]);
    const lines = puml.split('\n');
    expect(lines).toContain('n1 ..> n2 : uses «async»');
    expect(lines).toContain('n2 .[#D9480F].> n3 : uses (?) «sync»');
    expect(lines).toContain('n1 ..> n3 : uses');
    expect(legendRows(puml).some(([name]) => name === 'Mode')).toBe(true);
    const compact = generate(model, { title: 'T', layout: 'dot' }).puml;
    expect(compact).toContain('\nn1 -(0- n2 : 1 «async»\n');
    expect(tableOf(compact)).toEqual([
      ['Component', '#', 'Depends on', 'For', 'Mode'],
      ['Component a', '1', 'Component b', 'uses', 'async'], ['', '3', 'Component c', 'uses', ''], ['Component b', '2 (?)', 'Component c', 'uses', 'sync'],
    ]);
    const plain = generate({ components: model.components, relationships: [relationship('r', 'a', 'b')] }, { title: 'T' }).puml;
    expect(plain).toContain('n1 ..> n2 : uses\n');
    expect(plain).not.toContain('«');
  });

  it('wraps component names near 22 and arrow labels near 28 characters', () => {
    const model = {
      components: [component('a', 'Campaign Configuration Management Service'), component('b')],
      relationships: [relationship('r', 'a', 'b', 'explicit', 'sends the nightly export of all campaign results')],
    };
    const { puml } = generate(model, { title: 'T' });
    expect(puml).toContain('component "Campaign Configuration\\nManagement Service" as n1');
    expect(puml).toContain('n1 ..> n2 : sends the nightly export of\\nall campaign results');
  });

  /** Nine dependencies between four components: one more than FULL_LABELS_MAX. */
  const large = (mode: (i: number) => string = () => 'unknown') => ({
    components: ['a', 'b', 'c', 'd'].map((id) => component(id, `Comp ${id}`)),
    relationships: [['a', 'b'], ['b', 'c'], ['c', 'd'], ['a', 'c'], ['b', 'd'], ['d', 'a'], ['c', 'a'], ['d', 'b'], ['a', 'd']]
      .map(([f, t], i) => ({ ...relationship(`REL${i + 1}`, f!, t!, i === 8 ? 'unknown' : 'inferred', `capability number ${i + 1}`), mode: mode(i) })),
  });

  it('16. above FULL_LABELS_MAX relationships, arrows carry numbers and the capabilities go into a table', () => {
    const { puml, displayed } = generate(large(), { title: 'T' });
    const lines = puml.split('\n');
    expect(lines).toContain('n1 .[#888888].> n2 : 1');
    expect(lines).toContain('n1 .[#D9480F].> n4 : 9 (?)');
    expect(lines).toContain('legend bottom');
    expect(tableOf(puml).slice(0, 4)).toEqual([
      ['Component', 'REL', 'Depends on', 'For'],
      ['Comp a', '1', 'Comp b', 'capability number 1'], ['', '4', 'Comp c', 'capability number 4'], ['', '9 (?)', 'Comp d', 'capability number 9'],
    ]);
    // Four internal components: too few for a shared one.
    expect(puml).not.toContain('used by');
    expect(displayed.relationshipIds).toHaveLength(9);
    expect(displayed.foldedRelationshipIds).toEqual([]);
  });

  it('16a. above FULL_LABELS_MAX the mode on a line is one letter, said in the legend; the table keeps the word', () => {
    for (const layout of ['smetana', 'dot'] as const) {
      const { puml } = generate(large((i) => (i === 0 ? 'sync' : i === 8 ? 'async' : 'unknown')), { title: 'T', layout });
      const labels = puml.split('\n').filter((l) => /^n\d+ /.test(l)).map((l) => l.slice(l.indexOf(' : ') + 3));
      expect(labels, layout).toEqual(['1 s', '2', '3', '4', '5', '6', '7', '8', '9 (?) a']);
      expect(legendRows(puml).find(([name]) => name === 'Letter')![1]).toMatch(/^s: sync, waits for the answer · a: async, hands the work on without waiting for it (· )?none: not known$/);
      expect(tableOf(puml).slice(0, 4)).toEqual([
        ['Component', 'REL', 'Depends on', 'For', 'Mode'],
        ['Comp a', '1', 'Comp b', 'capability number 1', 'sync'], ['', '4', 'Comp c', 'capability number 4', ''], ['', '9 (?)', 'Comp d', 'capability number 9', 'async'],
      ]);
      // No mode known: no letter, no note about letters and no column.
      const without = generate(large(), { title: 'T', layout }).puml;
      expect(without).not.toMatch(/sync/);
      expect(legendRows(without).flat()).not.toContain('Mode');
    }
  });

  /** Policy (n6) is needed by four internal components, by another shared one (Log, n8) and by a partner (n7). */
  const shared = () => ({
    components: [...['a', 'b', 'c', 'd', 'e'].map((id) => component(id, `Comp ${id}`)), component('s', 'Policy'), component('x', 'Partner', 'external_system'), component('l', 'Log')],
    relationships: [
      relationship('REL1', 'a', 'b'), relationship('REL2', 'b', 'c'), relationship('REL4', 'c', 'd'),
      relationship('REL5', 'a', 's'), relationship('REL6', 'b', 's'), relationship('REL7', 'c', 's'), relationship('REL8', 'd', 's'),
      relationship('REL9', 's', 'e'), relationship('REL10', 'x', 's'), relationship('REL11', 'l', 's'),
      relationship('REL12', 'a', 'l'), relationship('REL13', 'b', 'l'), relationship('REL14', 'c', 'l'), relationship('REL15', 'd', 'l'), relationship('REL16', 'e', 'l'),
    ],
  });

  it('16b. arrows into a component most others depend on are folded; its mark says how many use it and how many of them have no line', () => {
    const { puml, displayed } = generate(shared(), { title: 'T' });
    const lines = puml.split('\n');
    // Six depend on Policy, the drawn arrows of Partner and Log included; four of the six have no arrow.
    expect(lines).toContain('  component "Policy" <<used by 6>> <<4 not drawn>> as n6 #E7F0F5');
    expect(lines).toContain('  component "Log" <<used by 5>> <<5 not drawn>> as n8 #E7F0F5');
    expect(displayed.foldedRelationshipIds).toEqual(['REL5', 'REL6', 'REL7', 'REL8', 'REL12', 'REL13', 'REL14', 'REL15', 'REL16']);
    expect(displayed.relationshipIds).toEqual(['REL1', 'REL2', 'REL4', 'REL9', 'REL10', 'REL11']);
    // The shared component's own dependency, an external caller and another shared component still get arrows.
    expect(lines).toContain('n6 ..> n5 : 9');
    expect(lines).toContain('n7 ..> n6 : 10');
    expect(lines).toContain('n8 ..> n6 : 11');
    expect(lines.filter((l) => /^n\d+ /.test(l))).toHaveLength(6);
    const rows = tableOf(puml);
    expect(rows[0]).toEqual(['Component', 'REL', 'Depends on', 'For', 'Line']);
    expect(rows).toContainEqual(['', '5', 'Policy', 'uses', 'not drawn']);
    expect(rows).toContainEqual(['Partner', '10', 'Policy', 'uses', '']);
    expect(rows.filter((r) => r[4] === 'not drawn')).toHaveLength(displayed.foldedRelationshipIds.length);
    // The note on the marks has the tint of the boxes.
    expect(puml).toContain('<back:#E7F0F5>«used by N»</back>: N components depend on it');
    expect(legendRows(puml).find(([name]) => name === 'Marks')![1]).toContain('«M not drawn»: M of these have no line, the table says which');
  });

  it('16c. arrows between shared components are all drawn, so where every user is shared the mark only counts them', () => {
    // Five components that all need each other: each is shared, nothing is folded.
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const pairs = ids.flatMap((from) => ids.filter((to) => to !== from).map((to) => [from, to] as const));
    const { puml, displayed } = generate({ components: ids.map((id) => component(id)), relationships: pairs.map(([f, t], i) => relationship(`REL${i + 1}`, f, t)) }, { title: 'T' });
    expect(displayed.relationshipIds).toHaveLength(20);
    expect(puml).toContain('component "Component a" <<used by 4>> as n1 #E7F0F5');
    expect(legendRows(puml)).toContainEqual(['Marks', '«used by N»: N components depend on it']);
    expect(puml).not.toContain('not drawn');
  });

  it('non-object model yields schema + no-components findings without throwing', () => {
    for (const raw of [null, 'x', 42, [], {}]) {
      const result = generate(raw, { title: 'T' });
      expect(ruleIds(result.findings)).toContain('STEP8-NO-COMPONENTS');
      expect(ruleIds(result.findings)).toContain('STEP8-SCHEMA');
      expect(result.puml).toBe('');
    }
  });
});

describe('8-render open questions', () => {
  const small = { components: [component('A'), component('B')], relationships: [relationship('R', 'A', 'B')] };

  it('says in the legend of both layouts how many are open', () => {
    for (const layout of ['smetana', 'dot'] as const) {
      const open = (openQuestions: number) => legendRows(generate(small, { title: TITLE, layout, openQuestions }).puml).find(([name]) => name === 'Open')?.[1];
      expect(open(8)).toBe('8 questions for the Solution Architect: the diagram may change once they are answered');
      expect(open(1)).toBe('1 question for the Solution Architect: the diagram may change once it is answered');
    }
  });

  it('says nothing when there is none', () => {
    expect(generate(small, { title: TITLE, openQuestions: 0 }).puml).toBe(generate(small, { title: TITLE }).puml);
  });
});

describe('8-render revision', () => {
  const small = { components: [component('A'), component('B')], relationships: [relationship('REL1', 'A', 'B')] };

  it('names the revision of the model in the title of both layouts, revision 0 included', () => {
    for (const layout of ['smetana', 'dot'] as const) {
      expect(generate(small, { title: TITLE, layout, revision: 3 }).puml.split('\n')).toContain('title Component model (rev 3)');
      expect(generate(small, { title: TITLE, layout, revision: 0 }).puml.split('\n')).toContain('title Component model (rev 0)');
    }
  });

  it('has no title without a revision, and the rest of the drawing is the same either way', () => {
    const without = generate(small, { title: TITLE }).puml;
    expect(without).not.toMatch(/^title /m);
    expect(generate(small, { title: TITLE, revision: 3 }).puml.replace(/^title .*\n/m, '')).toBe(without);
  });
});

describe('8-render renderModel (pure paths)', () => {
  it('7. no components: ok = false, STEP8-NO-COMPONENTS, renderer not called', async () => {
    const result = await renderModel({ components: [], relationships: [] }, { title: 'T' });
    expect(result.ok).toBe(false);
    expect(result.puml).toBeUndefined();
    expect(result.svg).toBeUndefined();
    expect(result.displayed).toEqual({ componentIds: [], relationshipIds: [], foldedRelationshipIds: [] });
    expect(result.findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP8-NO-COMPONENTS', severity: 'blocking' }),
    ]);
    expect(renderSvg).not.toHaveBeenCalled();
  });

  it('7b. only invalid components: still no-components, renderer not called', async () => {
    const result = await renderModel({ components: [{ id: 'a' }], relationships: [] }, { title: 'T' });
    expect(result.ok).toBe(false);
    expect(ruleIds(result.findings)).toContain('STEP8-NO-COMPONENTS');
    expect(renderSvg).not.toHaveBeenCalled();
  });

  it('11. does not mutate the object passed in', async () => {
    vi.mocked(renderSvg).mockResolvedValueOnce({ findings: [] });
    const raw = structuredClone(clinic);
    raw.components.push(component('C1', 'Dup'));
    raw.relationships.push(relationship('x', 'C1', 'nope'));
    const snapshot = structuredClone(raw);
    await renderModel(deepFreeze(raw), { title: TITLE });
    expect(raw).toEqual(snapshot);
  });

  it('reports STEP8-RENDER-MISMATCH when the svg shows fewer entities than displayed', async () => {
    vi.mocked(renderSvg).mockResolvedValueOnce({
      svg: '<svg><g class="entity" data-qualified-name="T.n1" id="e1"></g></svg>',
      findings: [],
    });
    const model = { components: [component('a'), component('b')], relationships: [relationship('r', 'a', 'b')] };
    const result = await renderModel(model, { title: 'T' });
    expect(result.ok).toBe(true);
    expect(result.svg).toContain('<svg');
    expect(result.findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP8-RENDER-MISMATCH', severity: 'warning' }),
    ]);
    expect(result.findings[0]!.message).toMatch(/1 of 2 components.*0 of 1 relationships.*not: b, r\)/);
  });
});

describe('8-render with the real plantuml.jar', { timeout: 120_000 }, () => {
  it('12. clinic gold renders 3 entities and 3 links', async () => {
    const result = await renderModel(clinic, { title: TITLE });
    expect(result.findings).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.svg!.startsWith('<svg')).toBe(true);
    expect(countEntities(result.svg!)).toBe(3);
    expect(countLinks(result.svg!)).toBe(3);
    expect(result.svg).toContain('Quản lý lịch hẹn');
  });

  it('13. MaMa-CRM reference renders 11 entities and 18 links, nothing blocking', async () => {
    const result = await renderModel(mama, { title: 'MaMa-CRM' });
    expect(result.ok).toBe(true);
    expect(result.findings.filter((f) => f.severity !== 'info')).toEqual([]);
    expect(countEntities(result.svg!)).toBe(11);
    expect(countLinks(result.svg!)).toBe(18);
    expect(result.displayed.componentIds).toHaveLength(11);
    expect(result.displayed.relationshipIds).toHaveLength(18);
  });

  it('13b. a compact model with a shared component renders without mismatch', async () => {
    const comps = [...['a', 'b', 'c', 'd', 'e'].map((id) => component(id, `Comp ${id}`)), component('s', 'Policy')];
    const rels = [...['a', 'b', 'c', 'd'].map((f, i) => relationship(`f${i}`, f, 's')), relationship('r1', 'a', 'b'), relationship('r2', 'b', 'c'),
      relationship('r3', 'c', 'd'), relationship('r4', 'd', 'e'), relationship('r5', 'e', 'a')];
    const result = await renderModel({ components: comps, relationships: rels }, { title: 'T' });
    expect(result.ok).toBe(true);
    expect(result.findings.filter((f) => f.severity !== 'info')).toEqual([]);
    expect(countLinks(result.svg!)).toBe(5);
    expect(result.svg).toContain('used by 4');
  });

  it('13c. the check of the SVG reads the number, the mode and the ends of every line and the marks of every box', async () => {
    const comps = [...['a', 'b', 'c', 'd', 'e'].map((id) => component(id, `Comp ${id}`)), component('s', 'Policy'), component('x', 'Partner', 'external_system')];
    const rels = [...['a', 'b', 'c', 'd'].map((f, i) => relationship(`REL${i + 21}`, f, 's')), relationship('REL3', 'a', 'b'), { ...relationship('REL4', 'b', 'c'), mode: 'sync' },
      { ...relationship('REL9', 'c', 'd', 'unknown'), mode: 'async' }, relationship('REL10', 'd', 'e'), relationship('REL11', 'x', 's')];
    const { puml, drawing } = generate({ components: comps, relationships: rels }, { title: 'T', layout: 'smetana', revision: 2 });
    const svg = (await renderSvg(puml)).svg!;
    expect(checkRendered(svg, drawing)).toEqual([]);

    const wrong = (from: string, to: string) => {
      expect(svg).toContain(from);
      return checkRendered(svg.replace(from, to), drawing);
    };
    const mismatch = (named: string) => [expect.objectContaining({ ruleId: 'STEP8-RENDER-MISMATCH', severity: 'warning', message: expect.stringContaining(`not: ${named})`) })];
    // Another number on a line, another mode, a mark that counts wrong.
    expect(wrong('>10</text>', '>11</text>')).toEqual(mismatch('REL10'));
    expect(wrong('>9 (?) a</text>', '>9 (?) s</text>')).toEqual(mismatch('REL9'));
    expect(wrong('«4 not drawn»', '«5 not drawn»')).toEqual(mismatch('s'));
    // The line of REL3 between two other boxes, and a line the model does not have.
    const line = /<g class="link"[^>]*>(?:(?!<\/g>).)*>3<\/text>.*?<\/g>/s.exec(svg)![0];
    expect(wrong(line, line.replace(/data-entity-1="[^"]*"/, 'data-entity-1="ent0009"'))).toEqual(mismatch('REL3'));
    expect(checkRendered(svg.replace(line, line + line), drawing)).toEqual([expect.objectContaining({ message: expect.stringContaining('5 of 5 relationships') })]);
  });

  it('14. names with quotes, tags, creole and newlines still render', async () => {
    const model = {
      components: [
        component('a', 'Say "hello" <b>bold</b>'),
        component('b', '**strong** //it// __u__ --s-- ~~w~~ [[link]]\nsecond line'),
        component('c', '!include x\n@enduml } { $var %date() : <<st>> \\n', 'external_system'),
      ],
      relationships: [
        relationship('r1', 'a', 'b', 'unknown', 'uses "x" <b>y</b> **z** : w\nnext'),
        relationship('r2', 'b', 'c', 'inferred', '--> n1 : fake'),
      ],
    };
    const result = await renderModel(model, { title: 'Title "q" <i>x</i> **b** {\n}' });
    expect(result.findings).toEqual([]);
    expect(result.ok).toBe(true);
    expect(countEntities(result.svg!)).toBe(3);
    expect(countLinks(result.svg!)).toBe(2);
    // Text is shown literally, not interpreted as markup.
    expect(result.svg).toContain('**strong**');
    expect(result.svg).toContain('&lt;b>bold&lt;/b>');
  });

  it('14b. & : ; + and a single / stay readable in the puml and render', async () => {
    const model = {
      components: [component('a', 'Import/Export & Sync: A+B; C'), component('b', 'a//b &lt; c')],
      relationships: [relationship('r', 'a', 'b', 'explicit', 'read/write & check')],
    };
    const result = await renderModel(model, { title: 'T', layout: 'smetana' });
    expect(result.findings).toEqual([]);
    expect(result.ok).toBe(true);
    // The name is 28 characters, so it wraps at 22; apart from the \n it is verbatim.
    expect(result.puml).toContain('component "Import/Export & Sync:\\nA+B; C" as n1');
    expect(result.puml).toContain('n1 ..> n2 : read/write & check');
    // `//` is creole italics and is still encoded.
    expect(result.puml).toContain('a<U+002F><U+002F>b');
    expect(result.svg).toContain('Import/Export &amp; Sync:');
    expect(result.svg).toContain('A+B; C');
    expect(result.svg).toContain('read/write &amp; check');
    expect(result.svg).toContain('a//b &amp;lt; c');
  });

  it('15. invalid puml straight into render.ts gives STEP8-RENDER-FAILED with the PlantUML message', async () => {
    const result = await renderSvg('@startuml\ncomponent "a" as n1\nthis is not plantuml\n@enduml\n');
    expect(result.svg).toBeUndefined();
    expect(result.findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP8-RENDER-FAILED', severity: 'blocking' }),
    ]);
    expect(result.findings[0]!.message).toMatch(/exit code 200/);
    expect(result.findings[0]!.message).toMatch(/Error line \d+/);
  });

  it('15b. a missing jar is reported, not thrown', async () => {
    const result = await renderSvg('@startuml\n@enduml\n', { jarPath: '/nonexistent/plantuml.jar' });
    expect(ruleIds(result.findings)).toEqual(['STEP8-RENDER-FAILED']);
  });
});

describe('cases directory', () => {
  it('17. every gold/model.json and reference/model.json parses as ComponentModel', () => {
    const files: string[] = [];
    for (const entry of readdirSync(CASES, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      for (const kind of ['gold', 'reference']) {
        try {
          readFileSync(new URL(`${entry.name}/${kind}/model.json`, CASES));
          files.push(`${entry.name}/${kind}/model.json`);
        } catch {
          // this case has no model of that kind
        }
      }
    }
    expect(files).toEqual(expect.arrayContaining(['clinic/gold/model.json', 'mama-crm/reference/model.json']));
    for (const file of files) {
      const parsed = ComponentModel.safeParse(readJson(file));
      expect(parsed.success ? [] : parsed.error.issues, file).toEqual([]);
    }
  });

  it('17b. a stored model whose relationships have no mode parses, each mode read as unknown; an odd mode does not', () => {
    const stored = { components: [component('a'), component('b')], relationships: [relationship('r', 'a', 'b')] };
    expect(ComponentModel.parse(stored).relationships[0]!.mode).toBe('unknown');
    expect(ComponentModel.safeParse({ ...stored, relationships: [{ ...relationship('r', 'a', 'b'), mode: 'queued' }] }).success).toBe(false);
    expect(ComponentModel.parse(readJson('mama-crm/reference/model.json')).relationships.every((r) => r.mode === 'unknown')).toBe(true);
  });
});
