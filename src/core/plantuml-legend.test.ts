import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PLANTUML_SKIN, runPlantUml } from './plantuml.js';
import { bold, type Legend, legendLines, muted, tint } from './plantuml-legend.js';
import { legendRows } from './read-legend.js';

const table: Legend['table'] = {
  head: ['Component', 'Depends on'],
  groups: [
    [[[bold('Quản lý lịch hẹn')], ['Kiểm soát truy cập', 'của phòng khám']], [[], [muted('Tra cứu dữ liệu')]]],
    [[[bold('Loans')], ['Members']]],
  ],
};
const full: Legend = {
  above: [{ name: 'Lines', notes: ['solid: sync call', 'dashed: async message'] }, { name: 'Colour', notes: [`${tint('#888888', 'grey')}: inferred`] }],
  table,
  below: [{ notes: ['(?) unknown', '(inferred) derived, not stated'] }],
};

describe('legendLines', () => {
  it('is nothing when there is nothing to say', () => {
    expect(legendLines({})).toEqual([]);
    expect(legendLines({ above: [{ name: 'Lines', notes: [] }], table: { head: ['Component'], groups: [[]] }, below: [] })).toEqual([]);
  });

  it('draws a rule under the column names, between two groups and next to the notes, and none inside a group', () => {
    const lines = legendLines(full);
    expect([lines[0], lines.at(-1)]).toEqual(['legend bottom', 'endlegend']);
    expect(lines.slice(1, -1).map((l) => (l.includes('<$hair>') ? 'rule' : l.includes('|') ? 'row' : 'space'))).toEqual([
      'space', 'row', 'row', 'space', // the notes above
      'rule', 'row', 'rule', 'row', 'row', 'rule', 'row', 'rule', // the names of the columns, then the two groups
      'space', 'row', 'space',
    ]);
  });

  it('keeps notes and table apart, and reads as its rows', () => {
    expect(legendRows(legendLines(full).join('\n'))).toEqual([
      ['Lines', 'solid: sync call · dashed: async message'], ['Colour', 'grey: inferred'],
      ['Component', 'Depends on'], ['Quản lý lịch hẹn', 'Kiểm soát truy cập của phòng khám'], ['', 'Tra cứu dữ liệu'], ['Loans', 'Members'],
      ['(?) unknown · (inferred) derived, not stated'],
    ]);
  });

  it('breaks notes between two signs only, at 90 characters and further out under a wide table', () => {
    const notes = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)];
    const linesOf = (legend: Legend) => legendRows(legendLines(legend, 'right').join('\n')).at(-1)!.at(-1)!;
    const two = `${notes[0]} · ${notes[1]} ${notes[2]}`;
    expect(linesOf({ above: [{ name: 'Lines', notes }] })).toBe(two);
    expect(linesOf({ table, below: [{ notes }] })).toBe(two);
    expect(linesOf({ table: { head: ['Component'], groups: [[[['w'.repeat(200)]]]] }, below: [{ notes }] })).toBe(notes.join(' · '));
  });

  it('leaves the words of a muted line that have a colour of their own as they are: PlantUML cannot nest colours', () => {
    expect(muted('plain')).toBe('<color:#5B6877>plain</color>');
    expect(muted(`${tint('#000000', 'black')}: explicit`)).toBe('<color:#000000>black</color><color:#5B6877>: explicit</color>');
  });
});

const JAR = new URL('../../tools/plantuml.jar', import.meta.url);

describe.skipIf(!existsSync(JAR))('the legend with the real plantuml.jar', { timeout: 60_000 }, () => {
  // The second one has a note much wider than its table.
  it.each([['a table with notes', full], ['a narrow table', { ...full, above: [{ name: 'Open', notes: ['13 questions for the Solution Architect: the diagram may change once they are answered'] }] }]])('%s: one closed frame, its rules reach both sides, no spacer is left', async (_, legend) => {
    const { svg = '', error } = await runPlantUml(['@startuml', ...PLANTUML_SKIN, 'node "Host" as N1', ...legendLines(legend), '@enduml'].join('\n'));
    expect(error).toBeUndefined();
    expect(svg).not.toMatch(/<image|<text\b[^>]*>\s*<\/text>/);
    expect(svg).not.toMatch(/&lt;\/?(?:color|b|back)\b|&lt;\$|&lt;U\+/);
    const [frame, ...cells] = [...svg.slice(svg.indexOf('<g class="legend"')).matchAll(/<rect\b[^>]*>/g)].map(([rect]) => {
      const n = (name: string) => Number(new RegExp(` ${name}="([\\d.]+)"`).exec(rect)![1]);
      return { left: n('x'), right: n('x') + n('width'), y: n('y'), height: n('height') };
    });
    const lines = cells.filter((c) => c.height <= 1);
    const heights = [...new Set(lines.map((l) => l.y))];
    expect(heights).toHaveLength(4);
    for (const y of heights) {
      const parts = lines.filter((l) => l.y === y);
      expect(Math.min(...parts.map((p) => p.left))).toBeCloseTo(frame!.left, 0);
      expect(Math.max(...parts.map((p) => p.right))).toBeCloseTo(frame!.right, 0);
    }
  });
});
