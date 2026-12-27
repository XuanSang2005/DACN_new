import { describe, expect, it } from 'vitest';
import { pathPoints, readDrawing } from './svg-drawing.js';

const group = (cls: string, inside: string) => `<g class="${cls}" data-qualified-name="env.a" id="a">${inside}</g>`;

describe('readDrawing', () => {
  it('takes the edge under the tab of a package as its upper edge, and its texts as its title', () => {
    const outline = 'M8,43 L86,43 A3,3 0 0 1 89,45 L96,64 L400,64 A2,2 0 0 1 402,66 L402,300 L6,300 L6,45 A2,2 0 0 1 8,43';
    const [box] = readDrawing(group('cluster', `<path d="${outline}" fill="#EEE"/><line x1="6" y1="64" x2="96" y2="64"/>` +
      '<text x="10" y="57" font-size="10" textLength="70">MaMa-CRM</text>')).boxes;
    expect(box).toMatchObject({ id: 'a', path: 'env.a', left: 6, top: 64, right: 402, bottom: 300, depth: 0 });
    expect(box!.title).toEqual({ left: 10, top: 49.6, right: 80, bottom: 59 });
  });

  it('reads how much of its top and side a cube shows', () => {
    const outline = '0,110,10,100,200,100,200,170,190,180,0,180,0,110';
    const [box] = readDrawing(group('entity', `<polygon points="${outline}"/><line x1="0" y1="110" x2="190" y2="110"/>`)).boxes;
    expect(box).toMatchObject({ left: 0, top: 100, right: 200, bottom: 180, depth: 10, title: undefined });
  });

  it('reads the line of a link, the area of all its texts, and the radius of its socket', () => {
    const [line] = readDrawing('<g class="link" data-entity-1="a" data-entity-2="b" id="l"><path d="M0,0 C0,20 0,40 0,60"/>' +
      '<text x="10" y="30" font-size="10" textLength="20">12</text><text x="32" y="30" font-size="10">s</text>' +
      '<path d="M8,30 A8,8 0 0 0 -8 30"/><ellipse cx="0" cy="30" rx="4.5" ry="4.5"/></g>').lines;
    const label = { left: 10, top: 22.6, right: 37.6, bottom: 32 };
    expect(line).toEqual({ from: 'a', to: 'b', points: [{ x: 0, y: 0 }, { x: 0, y: 60 }], label, socket: 8, ball: { x: 0, y: 30 } });
  });

  it('finds nothing in a text that is no drawing', () => {
    expect(readDrawing('PlantUML failed')).toEqual({ boxes: [], lines: [] });
  });
});

describe('pathPoints', () => {
  it('reads a curve that is a straight line as its two ends, and any other as short pieces', () => {
    expect(pathPoints('M0,0 C10,0 20,0 30,0 C40,0 50,0 60,0')).toEqual([{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 60, y: 0 }]);
    const bent = pathPoints('M0,0 C0,40 60,40 60,0');
    expect(bent.length).toBeGreaterThan(8);
    expect(Math.max(...bent.map((p) => p.y))).toBeCloseTo(30, 0);
  });
});
