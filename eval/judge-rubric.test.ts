import { describe, expect, it } from 'vitest';
import { TERMS } from '../src/contracts/glossary.js';
import { criteriaOf, FACT_KINDS, issuesOf, RUBRIC } from './judge-rubric.js';

// The judge prompt is rendered from the rubric, so a criterion that is incomplete or inconsistent with itself
// would reach the judge unnoticed. These checks are about the rubric's shape, not about its wording.

describe('judge rubric', () => {
  it('has unique ids, grouped by diagram', () => {
    expect(new Set(RUBRIC.map((c) => c.id)).size).toBe(RUBRIC.length);
    expect(criteriaOf('component').map((c) => c.id)).toEqual(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7']);
    expect(criteriaOf('deployment').map((c) => c.id)).toEqual(['D1', 'D2', 'D3', 'D4', 'D5']);
  });

  it.each(RUBRIC.map((c) => [c.id, c] as const))('%s is complete', (_id, c) => {
    for (const text of [c.name, c.question, c.unit, c.scope, c.levels.yes, c.levels.partial, c.levels.no, c.levels.cannot_judge]) expect(text).toMatch(/\S/);
    expect(c.question.endsWith('?')).toBe(true);
    expect(c.shown.length).toBeGreaterThan(0);
    expect(c.boundaries.length).toBeGreaterThan(0);
    for (const term of c.terms) expect(TERMS).toHaveProperty(term);
  });

  it.each(RUBRIC.map((c) => [c.id, c] as const))('%s has an issue for both failing levels and reserves `other`', (_id, c) => {
    const levels = Object.values(c.issues).map((i) => i.level);
    expect(levels).toContain('partial');
    expect(levels).toContain('no');
    expect(c.issues).not.toHaveProperty('other');
    expect(issuesOf(c)).toHaveProperty('other');
  });

  it.each(RUBRIC.map((c) => [c.id, c] as const))('%s has an example of every level, each with an issue of that level', (_id, c) => {
    expect(new Set(c.examples.map((e) => e.verdict))).toEqual(new Set(['yes', 'partial', 'no']));
    for (const e of c.examples) {
      if (e.verdict === 'yes' || e.verdict === 'cannot_judge') expect(e.issue).toBeUndefined();
      else expect(c.issues[e.issue ?? '']?.level).toBe(e.verdict);
    }
  });

  it('restates the fact kinds the facts call may answer', async () => {
    const { LLM_FACT_KINDS } = await import('../src/steps/14-deployment/contract.js');
    expect(Object.keys(FACT_KINDS).sort()).toEqual([...LLM_FACT_KINDS].sort());
  });
});
