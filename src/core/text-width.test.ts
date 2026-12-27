import { describe, expect, it } from 'vitest';
import { creoleWidth } from './creole.js';
import { fillLines, textWidth, wrapText } from './text-width.js';

// The expected widths are those PlantUML 1.2026.10 wrote into the SVG of a diagram (`textLength`), at 12 px unless another size is given.
describe('textWidth', () => {
  it.each([
    ['Depends on', 12, false, 64.717], ['used by 8 components', 11, false, 110.682], ['Data Exchange Configuration', 12, true, 168.018],
    ['Kiểm soát phạm', 13, true, 100.414], ['Quản lý lịch hẹn', 12, false, 86.051],
  ])('measures %s as PlantUML does', (text, size, bold, width) => {
    expect(textWidth(text, size, bold)).toBeCloseTo(width, 1);
  });

  it('counts a letter with accents as the letter, whichever way it is written, and ơ and ư a little wider', () => {
    expect(textWidth('Hồ sơ bệnh nhân'.normalize('NFD'), 12)).toBe(textWidth('Hồ sơ bệnh nhân'.normalize('NFC'), 12));
    expect(textWidth('ệ', 12)).toBe(textWidth('e', 12));
    expect(textWidth('ư', 12)).toBeGreaterThan(textWidth('u', 12));
  });
});

describe('wrapText and fillLines', () => {
  it('breaks between two words where the next one no longer fits, and collapses white space', () => {
    const lines = wrapText('Accepted  revision and\ncomputed integration requirements', 170, 12);
    expect(lines).toEqual(['Accepted revision and', 'computed integration', 'requirements']);
    for (const line of lines) expect(textWidth(line, 12)).toBeLessThanOrEqual(170);
  });

  it('keeps a word that is wider than the line on a line of its own', () => {
    expect(wrapText('a VeryLongIdentifierWithoutSpaces b', 60, 12)).toEqual(['a', 'VeryLongIdentifierWithoutSpaces', 'b']);
  });

  it('breaks a list between two items only', () => {
    expect(fillLines(['Biking activity', 'Image', 'Cycling topic'], ', ', 120, (l) => textWidth(l, 12))).toEqual(['Biking activity, Image', 'Cycling topic']);
  });
});

describe('creoleWidth', () => {
  it('counts what is printed, in the weight and size it is printed in', () => {
    expect(creoleWidth('<b>17</b> <color:#C2410C>(?)</color>', 12)).toBeCloseTo(textWidth('17', 12, true) + textWidth(' (?)', 12), 5);
    expect(creoleWidth('<size:11>small</size> rest', 13)).toBeCloseTo(textWidth('small', 11) + textWidth(' rest', 13), 5);
    expect(creoleWidth('<U+201C>x<U+201D>', 12)).toBeCloseTo(textWidth('“x”', 12), 5);
  });
});
