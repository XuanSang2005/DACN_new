import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PLANTUML_SKIN, runPlantUml } from './plantuml.js';
import { areaOf, attribute, commandsOf, distance, inPairs, overlap, type Point, readDrawing, type Rect } from './svg-drawing.js';
import { tidyLines } from './tidy-lines.js';

// Small drawings in the form PlantUML and plantuml-svg.ts give them.

const box = (id: string, x: number, y: number, width = 160, height = 60, path = id) =>
  `<g class="entity" data-qualified-name="${path}" id="${id}"><rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#FFF"/></g>`;
/** A cube of a deployment diagram: 10 px of its top and of its right side show. */
const cube = (id: string, x: number, y: number, width: number, height: number, path = id) =>
  `<g class="entity" data-qualified-name="${path}" id="${id}"><polygon points="${[
    x, y + 10, x + 10, y, x + width, y, x + width, y + height - 10, x + width - 10, y + height, x, y + height, x, y + 10,
  ].join(',')}" fill="#FFF"/></g>`;
const frame = (id: string, x: number, y: number, width: number, height: number, name: string) =>
  `<g class="cluster" data-qualified-name="${id}" id="${id}"><rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#EEE"/>` +
  `<text x="${x + 10}" y="${y + 16}" font-size="13" textLength="${name.length * 7}">${name}</text></g>`;

const text = (content: string, x: number, y: number, size = 12) =>
  `<text x="${x}" y="${y}" fill="#333" font-size="${size}" textLength="${content.length * 6}">${content}</text>`;
const link = (id: string, from: string, to: string, inside: string, d = 'M10,10 C40,80 90,20 120,120') =>
  `<g class="link" data-entity-1="${from}" data-entity-2="${to}" id="${id}">` +
  `<path d="${d}" style="stroke:#888;stroke-width:1;" fill="none" id="${from}-${to}"/>${inside}</g>`;
/** Halfway on an upright line from (80,60) down to (80,160); the box that needs the interface is above. */
const UPRIGHT = 'M80,60 C80,90 80,130 80,160';
const BALL = '<path d="M88,110 A8,8 0 0 0 72 110" fill="#FFF" style="stroke:#888;"/><ellipse cx="80" cy="110" rx="4.5" ry="4.5" fill="#FFF"/>';
const PLANTUML_BALL = '<path d="M87.071,102.929 A10,10 0 0 0 72.929 102.929" fill="none" style="stroke:#888;"/>' +
  '<ellipse cx="80" cy="110" rx="6" ry="6" fill="#FFF"/>';
const HEAD = '<path d="M76,151 L80,160 L84,151 M80,155 L80,160" fill="none" style="stroke:#888;"/>';
const PLANTUML_HEAD = '<polygon points="80,160,84,151,80,155,76,151,80,160" fill="#888"/>';

const drawing = (...parts: string[]) => `<svg viewBox="0 0 900 700"><g>${parts.join('')}</g></svg>`;
const groupOf = (svg: string, id: string) => new RegExp(`<g class="link"[^>]* id="${id}"[^>]*>.*?</g>`, 's').exec(svg)![0];
const tags = (group: string, name: string) => group.match(new RegExp(`<${name}\\b[^>]*>`, 'g')) ?? [];
/** The ends and corners of a line. A round corner is a curve with both inner points at the corner. */
function cornersOf(svg: string, id: string): Point[] {
  const steps = commandsOf(attribute(tags(groupOf(svg, id), 'path')[0]!, 'd')!);
  return steps.flatMap(({ name, values }, i) => (name === 'C' || name === 'M' || i === steps.length - 1 ? [inPairs(values)[0]!] : []));
}
const piecesOf = (svg: string, id: string) => cornersOf(svg, id).slice(1).map((end, i) => ({ start: cornersOf(svg, id)[i]!, end }));
const boxOf = (svg: string, id: string) => readDrawing(svg).boxes.find((b) => b.id === id)!;
const onEdge = (p: Point, r: Rect) => p.x >= r.left - 0.01 && p.x <= r.right + 0.01 && p.y >= r.top - 0.01 && p.y <= r.bottom + 0.01
  && [p.x - r.left, r.right - p.x, p.y - r.top, r.bottom - p.y].some((d) => Math.abs(d) < 0.01);
/** From an area to a level or upright piece, in px. */
const gap = (r: Rect, { start, end }: { start: Point; end: Point }) => Math.hypot(
  Math.max(r.left - Math.max(start.x, end.x), Math.min(start.x, end.x) - r.right, 0),
  Math.max(r.top - Math.max(start.y, end.y), Math.min(start.y, end.y) - r.bottom, 0),
);
const labelOf = (svg: string, index: number) => readDrawing(svg).lines[index]!.label!;

describe('tidyLines: routes', () => {
  it('draws a curve as level and upright pieces from one box to the other', () => {
    const svg = tidyLines(drawing(box('a', 0, 0), box('b', 300, 200), link('l', 'a', 'b', text('1', 60, 60))));
    expect(piecesOf(svg, 'l').length).toBeGreaterThan(0);
    for (const { start, end } of piecesOf(svg, 'l')) expect(start.x === end.x || start.y === end.y).toBe(true);
    expect(onEdge(cornersOf(svg, 'l')[0]!, boxOf(svg, 'a'))).toBe(true);
    expect(onEdge(cornersOf(svg, 'l').at(-1)!, boxOf(svg, 'b'))).toBe(true);
  });

  it('draws one level line at the middle of the smaller box when the two stand beside each other', () => {
    const svg = tidyLines(drawing(box('a', 0, 100), box('b', 300, 0, 160, 400), link('l', 'a', 'b', text('1', 60, 60))));
    expect(cornersOf(svg, 'l')).toEqual([{ x: 160, y: 130 }, { x: 300, y: 130 }]);
  });

  it('goes around a box that stands between its two', () => {
    const boxes = [box('a', 100, 0), box('between', 100, 160), box('b', 100, 320), box('aside', 400, 160)];
    const svg = tidyLines(drawing(...boxes, link('l', 'a', 'b', text('1', 60, 60))));
    for (const piece of piecesOf(svg, 'l')) expect(gap(boxOf(svg, 'between'), piece)).toBeGreaterThanOrEqual(11);
  });

  it('keeps two lines between the same boxes apart, and lines that need not cross from crossing', () => {
    const svg = tidyLines(drawing(
      box('a', 100, 0), box('b', 100, 200), box('c', 400, 200),
      link('one', 'a', 'b', text('1', 60, 60)), link('back', 'b', 'a', text('2', 60, 60)), link('aside', 'a', 'c', text('3', 60, 60)),
    ));
    const pairs = [['one', 'back'], ['one', 'aside'], ['back', 'aside']] as const;
    for (const [p, q] of pairs) {
      for (const { start, end } of piecesOf(svg, p)) for (const other of piecesOf(svg, q)) {
        expect(gap(areaOf([start, end]), other)).toBeGreaterThanOrEqual(12);
      }
    }
  });

  it('lets two steps in the same gap follow each other without crossing, down and up', () => {
    const [upper, lower] = [[0, 100], [330, 430]] as const;
    for (const [left, right] of [[upper, lower], [lower, upper]] as const) {
      const svg = tidyLines(drawing(
        box('a1', 0, left[0]), box('a2', 0, left[1]), box('b1', 300, right[0]), box('b2', 300, right[1]),
        link('one', 'a1', 'b1', text('1', 60, 60)), link('two', 'a2', 'b2', text('2', 60, 60)),
      ));
      for (const { start, end } of piecesOf(svg, 'one')) for (const other of piecesOf(svg, 'two')) {
        expect(gap(areaOf([start, end]), other)).toBeGreaterThan(5);
      }
    }
  });

  it('takes another way of the same length rather than cross a line', () => {
    const svg = tidyLines(drawing(
      box('a', 300, 0), box('b', 800, 300), box('c', 0, 150), box('d', 500, 150),
      link('around', 'a', 'b', text('1', 60, 60)), link('level', 'c', 'd', text('2', 60, 60)),
    ));
    expect(cornersOf(svg, 'level')).toEqual([{ x: 160, y: 180 }, { x: 500, y: 180 }]);
    expect(cornersOf(svg, 'around')).toEqual([{ x: 460, y: 30 }, { x: 880, y: 30 }, { x: 880, y: 300 }]);
  });

  it('makes a way with room for a label that does not fit between the boxes', () => {
    const boxes = [box('a', 0, 100), box('b', 200, 100), box('far', 200, 400)];
    const svg = tidyLines(drawing(...boxes, link('l', 'a', 'b', text('REL35, REL37, REL38', 60, 60))));
    for (const id of ['a', 'b']) expect(overlap(labelOf(svg, 0), boxOf(svg, id))).toBe(false);
  });

  it('touches the front of a cube on its left and the edge of its side on its right', () => {
    const boxes = [cube('left', 0, 0, 200, 70), cube('right', 300, 0, 200, 70)];
    const svg = tidyLines(drawing(...boxes, link('l', 'left', 'right', text('P1', 60, 60, 11))));
    const [start, end] = cornersOf(svg, 'l');
    expect([start!.x, end!.x]).toEqual([200, 300]);
    expect(start!.y).toBeLessThanOrEqual(60);
    expect(end!.y).toBeGreaterThanOrEqual(10);
    expect(start!.y).toBe(end!.y);
  });

  describe('with a frame around one of the boxes', () => {
    const env = frame('env', 200, 100, 500, 400, 'Production environment');
    const line = link('l', 'in', 'out', text('1', 60, 60));

    it('crosses the edge of the frame', () => {
      const svg = tidyLines(drawing(env, box('in', 260, 250, 160, 60, 'env.in'), box('out', 260, 600), line));
      expect(cornersOf(svg, 'l')).toEqual([{ x: 340, y: 310 }, { x: 340, y: 600 }]);
    });

    it('does not cross the name of the frame', () => {
      const svg = tidyLines(drawing(env, box('in', 215, 250, 100, 60, 'env.in'), box('out', 200, 0, 130, 50), line));
      for (const piece of piecesOf(svg, 'l')) expect(gap(boxOf(svg, 'env').title!, piece)).toBeGreaterThan(0);
    });

    it('does not run along its edge', () => {
      // The shortest way without a corner more would lead from the middle of `out`, x = 200, down along the edge.
      const inside = [box('in', 400, 250, 160, 60, 'env.in'), box('above', 400, 130, 160, 60, 'env.above')];
      const svg = tidyLines(drawing(env, ...inside, box('out', 120, 0), line));
      const upright = piecesOf(svg, 'l').filter(({ start, end }) => start.x === end.x);
      expect(upright).not.toEqual([]);
      for (const { start } of upright) expect(Math.abs(start.x - 200)).toBeGreaterThanOrEqual(12);
    });
  });
});

describe('tidyLines: room between the lines', () => {
  const at = (svg: string, id: string, i: number) => cornersOf(svg, id).at(i)!;

  it('ends the lines on one side of a box at even distances', () => {
    const uppers = [box('a', 0, 0), box('b', 300, 0), box('c', 600, 0)];
    const svg = tidyLines(drawing(...uppers, box('hub', 250, 300, 260), ...['a', 'b', 'c'].map((from) => link(from, from, 'hub', text('1', 60, 60) + BALL, UPRIGHT))));
    const ends = ['a', 'b', 'c'].map((from) => at(svg, from, -1)).filter((p) => p.y === 300).map((p) => p.x).sort((p, q) => p - q);
    const gaps = [250, ...ends, 510].slice(1).map((x, i) => x - [250, ...ends, 510][i]!);
    for (const g of gaps) expect(g).toBeCloseTo(gaps[0]!, 0);
  });

  it('steps well away from the boxes: in the middle of a narrow gap, of which the ball takes 18 px, and 28 px off the nearest in a wide one', () => {
    // Two boxes in each row, so the line has to step in the gap between the rows.
    const stepIn = (height: number) => {
      const lower = 60 + height;
      const svg = tidyLines(drawing(box('a', 0, 0), box('beside', 180, 0), box('below', 0, lower), box('b', 180, lower), link('l', 'a', 'b', text('1', 60, 60) + BALL, UPRIGHT)));
      expect(cornersOf(svg, 'l')).toHaveLength(4);
      return at(svg, 'l', 1).y - 60;
    };
    expect(stepIn(60)).toBeCloseTo((60 - 18) / 2, 0);
    expect(stepIn(200)).toBeGreaterThanOrEqual(28);
    expect(stepIn(200)).toBeLessThanOrEqual(200 - 18 - 28);
  });

  it('keeps every end on its box, also where two boxes only just stand above each other', () => {
    const svg = tidyLines(drawing(box('a', 0, 0), box('b', 145, 200), link('l', 'a', 'b', text('1', 60, 60) + BALL, UPRIGHT)));
    expect(onEdge(at(svg, 'l', 0), boxOf(svg, 'a'))).toBe(true);
    expect(onEdge(at(svg, 'l', -1), boxOf(svg, 'b'))).toBe(true);
    expect(at(svg, 'l', -1).x).toBeGreaterThanOrEqual(145);
  });
});

describe('tidyLines: labels and signs', () => {
  it('puts the ball right in front of the box that provides, whichever way the line comes', () => {
    const boxes = [box('hub', 300, 300), box('above', 300, 0), box('left', 0, 300), box('below', 300, 600)];
    const svg = tidyLines(drawing(...boxes, ...['above', 'left', 'below'].map((from) => link(from, from, 'hub', text('12', 60, 60) + BALL, UPRIGHT))));
    for (const from of ['above', 'left', 'below']) {
      const [ellipse] = tags(groupOf(svg, from), 'ellipse');
      const ball = { x: Number(attribute(ellipse!, 'cx')), y: Number(attribute(ellipse!, 'cy')) };
      expect(distance(ball, cornersOf(svg, from).at(-1)!), from).toBeCloseTo(12, 0);
    }
    for (const [i] of boxes.slice(1).entries()) expect(overlap(labelOf(svg, i), boxOf(svg, 'hub'))).toBe(false);
  });


  it('puts every label nearer to its own line than to any other, and on no box', () => {
    const svg = tidyLines(drawing(
      box('a', 100, 0), box('b', 100, 200), box('c', 400, 200),
      link('one', 'a', 'b', text('1 (?) s', 60, 60)), link('back', 'b', 'a', text('2 s', 60, 60)), link('aside', 'a', 'c', text('3 s', 60, 60)),
    ));
    const ids = ['one', 'back', 'aside'];
    ids.forEach((id, i) => {
      const toLine = (other: string) => Math.min(...piecesOf(svg, other).map((piece) => gap(labelOf(svg, i), piece)));
      for (const other of ids.filter((x) => x !== id)) expect(toLine(id)).toBeLessThan(toLine(other));
      expect(toLine(id)).toBeGreaterThan(0);
    });
  });

  it('puts a label that is wider than the room between two lines on the outer side', () => {
    const svg = tidyLines(drawing(
      box('a', 200, 0), box('b', 200, 200), box('beside', 500, 0), box('below', 0, 400),
      link('one', 'a', 'b', text('1 (?) «sync» and more', 160, 60)), link('two', 'b', 'a', text('2 (?) «sync» and more', 160, 60)),
    ));
    ['one', 'two'].forEach((_, i) => {
      for (const id of ['one', 'two']) for (const piece of piecesOf(svg, id)) expect(gap(labelOf(svg, i), piece)).toBeGreaterThan(0);
    });
  });

  it('lines up the labels of level lines through the same gap, where the boxes on one side are not equally wide', () => {
    const svg = tidyLines(drawing(
      box('one', 0, 0, 160), box('two', 0, 100, 130), box('three', 0, 200, 145), box('node', 280, 0, 200, 400),
      ...['one', 'two', 'three'].map((from) => link(`from-${from}`, from, 'node', text(from, 60, 60, 11))),
    ));
    for (const from of ['one', 'two', 'three']) expect(cornersOf(svg, `from-${from}`)).toHaveLength(2);
    for (const i of [0, 1, 2]) expect((labelOf(svg, i).left + labelOf(svg, i).right) / 2).toBeCloseTo(220, 0);
  });

  it('moves the texts of one label together', () => {
    const texts = text('12', 60, 60) + text('s', 78, 60.4, 10) + text('second line', 60, 74);
    const svg = tidyLines(drawing(box('a', 0, 0), box('b', 300, 200), link('l', 'a', 'b', texts)));
    const places = tags(groupOf(svg, 'l'), 'text').map((t) => ({ x: Number(attribute(t, 'x')), y: Number(attribute(t, 'y')) }));
    const offsets = places.map((p) => ({ x: Math.round((p.x - places[0]!.x) * 10) / 10, y: Math.round((p.y - places[0]!.y) * 10) / 10 }));
    expect(offsets).toEqual([{ x: 0, y: 0 }, { x: 18, y: 0.4 }, { x: 0, y: 14 }]);
    expect(places[0]).not.toEqual({ x: 60, y: 60 });
  });

  it.each([
    ['fine', BALL, 8], ['PlantUML draws', PLANTUML_BALL, 10],
  ])('turns ball and socket (%s) with the line: the socket looks to the box that needs the interface', (_, ball, radius) => {
    // Upright before, level afterwards. First the box on the left needs the interface, then the one on the right.
    for (const [needs, offers, toNeeds] of [['left', 'right', -1], ['right', 'left', 1]] as const) {
      const svg = tidyLines(drawing(box('left', 0, 0), box('right', 400, 0), link('l', needs, offers, text('1', 90, 110) + ball, UPRIGHT)));
      const [, socket] = tags(groupOf(svg, 'l'), 'path');
      const [ellipse] = tags(groupOf(svg, 'l'), 'ellipse');
      const at = { x: Number(attribute(ellipse!, 'cx')), y: Number(attribute(ellipse!, 'cy')) };
      const [start, end] = commandsOf(attribute(socket!, 'd')!).map(({ values }) => inPairs(values.slice(-2))[0]!);
      expect(at.y).toBe(30);
      expect(distance(at, start!)).toBeCloseTo(radius, 1);
      expect(distance(at, end!)).toBeCloseTo(radius, 1);
      // Counterclockwise from start to end, so the arc passes left of the ball when it starts above and ends below it.
      expect(Math.sign(start!.y - end!.y)).toBe(toNeeds);
      expect(tags(groupOf(svg, 'l'), 'path')).toHaveLength(2);
    }
  });

  it.each([
    ['an open arrowhead', HEAD], ['the arrowhead of PlantUML', PLANTUML_HEAD],
  ])('puts the tip of %s on the box it points to', (_, head) => {
    for (const d of [UPRIGHT, 'M80,160 C80,130 80,90 80,60']) {
      // The head stands at the end of the line in the first case and at its start in the second.
      const svg = tidyLines(drawing(box('a', 0, 0), box('b', 400, 0), link('l', 'a', 'b', head + text('1', 90, 110), d)));
      const element = /<(?:path|polygon)\b[^>]*(?:L[^>]*M|points)[^>]*>/.exec(groupOf(svg, 'l').replace(/<path\b[^>]*>/, ''))![0];
      const points = inPairs((attribute(element, 'd') ?? attribute(element, 'points'))!.match(/-?[\d.]+/g)!.map(Number));
      const [tipX, outward] = d === UPRIGHT ? [400, 1] : [160, -1];
      expect(points.filter((p) => p.x === tipX && p.y === 30)).toHaveLength(2);
      for (const p of points) expect((tipX - p.x) * outward).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('tidyLines: what stays', () => {
  const parts = [
    box('a', 0, 0), box('b', 300, 200),
    link('l', 'a', 'b', text('1 (?)', 60, 60) + BALL, UPRIGHT), link('m', 'b', 'a', HEAD + text('2', 60, 60), UPRIGHT),
  ];

  it('changes only where the parts of a line are: classes, ids, texts, colours and the order of the elements stay', () => {
    const places = /\s(?:d|x|y|cx|cy|points)="[^"]*"/g;
    const svg = tidyLines(drawing(...parts));
    expect(svg.replace(places, '')).toBe(drawing(...parts).replace(places, ''));
    expect(svg).toContain(box('a', 0, 0));
    expect(tags(groupOf(svg, 'l'), 'path')[0]).toContain('id="a-b"');
  });

  it('draws the same input the same way', () => {
    expect(tidyLines(drawing(...parts))).toBe(tidyLines(drawing(...parts)));
  });

  it.each([
    ['a drawing without lines', drawing(box('a', 0, 0), box('b', 300, 0))],
    ['a text that is no drawing', 'PlantUML failed'],
    ['an empty text', ''],
    ['a line to a box that is not there', drawing(box('a', 0, 0), link('l', 'a', 'gone', text('1', 60, 60)))],
    ['a line between a box and one inside it',
      drawing(frame('env', 0, 0, 400, 300, 'env'), box('in', 100, 100, 100, 60, 'env.in'), link('l', 'env', 'in', text('1', 60, 60)))],
    ['a line from a box to itself', drawing(box('a', 0, 0), link('l', 'a', 'a', text('1', 60, 60)))],
    ['a line with a text that has no place', drawing(box('a', 0, 0), box('b', 300, 200), link('l', 'a', 'b', '<text font-size="12">1</text>'))],
    ['a line without a path', drawing(box('a', 0, 0), box('b', 300, 200), link('l', 'a', 'b', text('1', 60, 60)).replace(/<path[^>]*>/, ''))],
    ['a box without a shape', drawing('<g class="entity" id="a"></g>', box('b', 0, 0), link('l', 'a', 'b', ''))],
  ])('gives back unchanged: %s', (_, svg) => {
    expect(tidyLines(svg)).toBe(svg);
  });
});

const JAR = new URL('../../tools/plantuml.jar', import.meta.url);

// The small drawings above are written by hand; this says that PlantUML still writes boxes, frames and lines in that form.
describe.skipIf(!existsSync(JAR))('tidyLines on drawings of the real plantuml.jar', { timeout: 60_000 }, () => {
  it.each([
    ['a component diagram', [
      'package "System" {', 'component "Loans" as a', 'component "Members" as b', '}', 'component "Bank" as c',
      'a -(0- b : 1 s', 'a ..> c : 2', 'c --> b : 3',
    ]],
    ['a deployment diagram', [
      'left to right direction', 'frame "Production" as env {', 'node "Server" as a {', 'artifact "app" as x', '}', '}',
      'node "Client" as b', 'node "Bank" as c', 'b -- a : P1', 'a -- c : P2',
    ]],
  ])('gives every line of %s level and upright pieces from box to box', async (_, source) => {
    const { svg = '' } = await runPlantUml(['@startuml', '!pragma layout smetana', ...PLANTUML_SKIN, ...source, '@enduml'].join('\n'));
    const { boxes, lines } = readDrawing(tidyLines(svg));
    expect(lines).toHaveLength(source.filter((l) => l.includes(' : ')).length);
    for (const { from, to, points, label } of lines) {
      const [start, end] = [boxes.find((b) => b.id === from)!, boxes.find((b) => b.id === to)!];
      expect([onEdge(points[0]!, start), onEdge(points.at(-1)!, end)]).toEqual([true, true]);
      expect(boxes.filter((b) => !b.title && overlap(b, label!))).toEqual([]);
    }
    const ids = [...svg.matchAll(/<g class="link"[^>]* id="([^"]*)"/g)].map((m) => m[1]!);
    const pieces = ids.flatMap((id) => piecesOf(tidyLines(svg), id));
    for (const { start, end } of pieces) expect(Math.min(Math.abs(start.x - end.x), Math.abs(start.y - end.y))).toBeLessThan(0.02);
  });
});
