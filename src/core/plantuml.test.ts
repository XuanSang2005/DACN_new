import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { escapeText, PLANTUML_SKIN, runPlantUml } from './plantuml.js';
import { textWidth } from './text-width.js';

describe('escapeText', () => {
  it('keeps letters, digits and plain punctuation, and writes every PlantUML or creole marker as <U+XXXX>', () => {
    expect(escapeText('Hồ sơ · CON-010 (v2)')).toBe('Hồ sơ · CON-010 (v2)');
    expect(escapeText('a\n<b>"c"')).toBe('a<U+000A><U+003C>b<U+003E><U+0022>c<U+0022>');
    expect(escapeText('x -- y // z')).toBe('x <U+002D><U+002D> y <U+002F><U+002F> z');
  });
});

const JAR = new URL('../../tools/plantuml.jar', import.meta.url);

describe.skipIf(!existsSync(JAR))('the font, with the real plantuml.jar', { timeout: 60_000 }, () => {
  const text = 'Quản lý lịch hẹn, hồ sơ và thư của người bệnh (CON-010)';
  const puml = ['@startuml', ...PLANTUML_SKIN, `component "${text}" as C1`, '@enduml'].join('\n');
  const width = (svg = '') => Number(/textLength="([\d.]+)"/.exec(svg)![1]);
  const fonts = (svg = '') => [...new Set([...svg.matchAll(/<text\b[^>]* font-family="([^"]*)"/g)].map(([, font]) => font))];

  // Without it the rules of a table end before its frame, and a browser stretches the letters. On Linux it takes the package fonts-liberation.
  it('has the widths of Arial that the texts are laid out for', async () => {
    const { svg } = await runPlantUml(puml);
    expect(Math.abs(width(svg) - textWidth(text, 13))).toBeLessThan(0.5);
    expect(fonts(svg)).toEqual(['Arial']);
  });

  it('is Arial in the SVG, also where PlantUML measures with another one', async () => {
    const { svg } = await runPlantUml(puml, { font: 'NoSuchFont' });
    expect(Math.abs(width(svg) - textWidth(text, 13))).toBeGreaterThan(2);
    expect(fonts(svg)).toEqual(['Arial']);
  });
});
