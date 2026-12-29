import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validateInput } from '../../../../src/steps/0-input/step';
import { openInput } from './open-input';
import { problemsOf } from './problems';
import { DETAILS, LISTS, PRIORITIES, RECORD_FIELDS, TOP_FIELDS } from './shape';
import { TEMPLATE } from './template';
import { writeInput } from './write-input';

describe('the template to download', () => {
  it('is an input step 0 takes as it is, and the same after a visit to the form', () => {
    expect(validateInput(TEMPLATE)).toMatchObject({ ok: true, findings: [] });
    const { form, left } = openInput(TEMPLATE)!;
    expect([left, problemsOf(form)]).toEqual([[], []]);
    expect(writeInput(form)).toEqual(TEMPLATE);
  });

  it('shows every field of the contract, and both ways to say "not given"', () => {
    const records = LISTS.flatMap((list): any[] => TEMPLATE[list]);
    expect(Object.keys(TEMPLATE).sort()).toEqual([...TOP_FIELDS].sort());
    for (const r of records) expect(Object.keys(r).sort()).toEqual([...RECORD_FIELDS].sort());
    expect(records.some((r) => r.details && Object.keys(r.details).length === DETAILS.length)).toBe(true);
    expect(records.some((r) => r.acceptance_criteria.length === 0)).toBe(true);
    expect(new Set(records.map((r) => r.priority))).toEqual(new Set([...PRIORITIES.slice(0, 2), null]));
  });

  it('is about none of the shipped cases', () => {
    const casesDir = new URL('../../../../cases/', import.meta.url);
    for (const e of readdirSync(casesDir, { withFileTypes: true }).filter((d) => d.isDirectory())) {
      const input = JSON.parse(readFileSync(new URL(`${e.name}/input.json`, casesDir), 'utf8'));
      expect(input.title).not.toBe(TEMPLATE.title);
      for (const actor of input.actors) expect(TEMPLATE.actors).not.toContain(actor);
    }
  });
});
