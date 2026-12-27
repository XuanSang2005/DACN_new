import { describe, expect, it } from 'vitest';
import { escapeText } from './plantuml.js';

describe('escapeText', () => {
  it('keeps letters, digits and plain punctuation, and writes every PlantUML or creole marker as <U+XXXX>', () => {
    expect(escapeText('Hồ sơ · CON-010 (v2)')).toBe('Hồ sơ · CON-010 (v2)');
    expect(escapeText('a\n<b>"c"')).toBe('a<U+000A><U+003C>b<U+003E><U+0022>c<U+0022>');
    expect(escapeText('x -- y // z')).toBe('x <U+002D><U+002D> y <U+002F><U+002F> z');
  });
});
