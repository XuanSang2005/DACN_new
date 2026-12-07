import { describe, expect, it } from 'vitest';
import { recommendStyles } from '../src/steps/12-style/step.js';
import { compareCase, loadParityCases, loadParityKnowledge } from './style-parity.js';

// The TS style stage against the Python engine of the style report on 60 seeded random profiles
// (knowledge/style-selection/parity/cases.json). Every number must agree to 1e-9.

describe('style stage parity with the reference engine', () => {
  const k = loadParityKnowledge();
  for (const c of loadParityCases()) {
    it(`${c.id} agrees`, () => {
      const result = recommendStyles(c.input, k);
      expect(result.ok).toBe(true);
      expect(compareCase(result.recommendation!, c.expected)).toEqual([]);
    });
  }
});
