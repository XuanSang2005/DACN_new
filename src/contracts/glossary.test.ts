import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ASSUMED_ANSWERS_RULE, BOUNDARY_CRITERIA, COVERAGE_RULE, definitions, OWN_DATA_RULE, PIPELINE_CONTEXT, QUALITY_TARGET, TERMS } from './glossary.js';
import { InteractionRecord } from './interactions.js';
import { MappingRecord, MappingStatus } from './mapping.js';
import { Basis, RelationshipMode } from './model.js';

const prompt = (step: string) => readFileSync(new URL(`../steps/${step}/prompt.ts`, import.meta.url), 'utf8');
/**
 * Words of the evaluation cases (cases/<case>/input.json), one line per case, and requirements of theirs that prompts once held as examples.
 * A word that is no sign of a case is left out: `member`, who is a library's own in the examples, and what a prompt needs to say at all, such
 * as `console` or `screen` for an interface and `cloud` or `container` for a node.
 */
const CASE_TERMS = new RegExp([
  'slot', 'clinic', 'patient', 'appointment', 'phòng khám', 'bệnh nhân', 'their own records', 'runs? locally', 'local machine',
  'bicycle', 'biker', 'cyclist', 'odometer', 'mileage', 'gpx', 'gallery', 'understandable', 'recent location', 'code coverage',
  'campaign', 'mandator', 'administrator', 'auditor', 'scanned', 'importing files', 'own virtual machine', 'eclipse', 'plug-?in',
  'club', 'volunteer', 'forum', 'visitor', 'discussion area', 'file-and-folder', 'email address', 'public computer', 'loading indicator',
  'metadata', 'researcher', 'earth system', 'training material', 'user support', 'curation', 'loosely coupled',
].join('|'), 'iu');

describe('contracts/glossary.ts', () => {
  it('definitions() lists the given terms in order under one heading', () => {
    expect(definitions('dependency', 'basis')).toBe(`Definitions:\n- ${TERMS.dependency}\n- ${TERMS.basis}`);
  });

  it('every entry is one paragraph without ids or business facts of a case', () => {
    for (const text of [PIPELINE_CONTEXT, QUALITY_TARGET, COVERAGE_RULE, OWN_DATA_RULE, ...Object.values(ASSUMED_ANSWERS_RULE), ...Object.values(TERMS)]) {
      expect(text).not.toMatch(/\n/);
      expect(text).not.toMatch(/\b(R\d|C\d|OP\d|W\d)\b/iu);
      expect(text).not.toMatch(CASE_TERMS);
    }
    expect(BOUNDARY_CRITERIA).not.toMatch(CASE_TERMS);
  });

  it('no prompt takes an example from an evaluation case: a better score would then only show that the prompt gave the answer', () => {
    const steps = readdirSync(new URL('../steps/', import.meta.url)).filter((step) => existsSync(new URL(`../steps/${step}/prompt.ts`, import.meta.url)));
    expect(steps.length).toBeGreaterThan(8);
    for (const step of steps) {
      const text = prompt(step).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect({ step, found: text.match(CASE_TERMS)?.[0] ?? null }).toEqual({ step, found: null });
    }
  });

  it('the list has words of every evaluation case, so one added later is looked for too', () => {
    const cases = new URL('../../cases/', import.meta.url);
    // A case somebody added in the UI has only its input: nothing is measured on it.
    const evaluated = readdirSync(cases).filter((name) => ['source.json', 'gold'].some((part) => existsSync(new URL(`${name}/${part}`, cases))));
    expect(evaluated).toEqual(expect.arrayContaining(['clinic', 'mama-crm', 'biking2']));
    for (const name of evaluated) {
      const found = readFileSync(new URL(`${name}/input.json`, cases), 'utf8').matchAll(new RegExp(CASE_TERMS, 'giu'));
      expect(new Set([...found].map((m) => m[0].toLowerCase())).size, name).toBeGreaterThanOrEqual(3);
    }
  });

  it('the fields and values a definition names exist in the contracts, so a prompt never asks for one the schema does not offer', () => {
    const known = new Set([...Object.keys(InteractionRecord.shape), ...Object.keys(MappingRecord.shape), ...Basis.options, ...RelationshipMode.options, ...MappingStatus.options]);
    const named = [COVERAGE_RULE, ...Object.values(TERMS)].flatMap((text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]!));
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((name) => !known.has(name))).toEqual([]);
    // Step 6 reads this definition and its answer has no mapping status.
    for (const status of MappingStatus.options) expect(TERMS.systemWide).not.toContain(`\`${status}\``);
  });

  it('the boundary criteria hold the report rules and the ADR 0001 additions', () => {
    for (const phrase of ['same main data', 'Shared data alone is not a reason', 'different actors', 'one component of its own', 'does not require it', 'as a matter of taste', 'consistent with each other at once', 'Too narrow:', 'Too broad:', 'logic or data of its own', 'only limits who may start an operation', 'each component for its own data']) {
      expect(BOUNDARY_CRITERIA).toContain(phrase);
    }
  });

  it('a difference in quality needs: step 6 proposes a boundary for it, and step 7 weighs that instead of sending it back', () => {
    // Runs of 2026-12-27: step 7 declined all 13 proposals of step 6, 10 of them because "the characteristics step judges it", as these criteria said.
    expect(BOUNDARY_CRITERIA).not.toMatch(/characteristics step/i);
    const rule = prompt('7-restructure').split('\n').find((l) => l.startsWith('- An issue marked \\`proposal\\`')) ?? '';
    for (const phrase of ['a judgement of the characteristics step', 'Weigh its benefit against its trade-offs', 'is not a reason']) expect(rule).toContain(phrase);
    expect(prompt('6-characteristics')).toContain('you propose the boundary changes that differing quality needs justify');
  });

  it('an obligation on the data every component holds is worded once, for the boundaries and for the responsibilities', () => {
    // In 9 of 10 mama-crm runs of 2026-12-27 step 5 found that owners do not delete their own data: the call of step 3 that states responsibilities had never read this.
    expect(BOUNDARY_CRITERIA).toContain(`- ${OWN_DATA_RULE}\n`);
    for (const phrase of ['each component for its own data', 'not of one component that reaches into all the others', 'states only when and what']) expect(OWN_DATA_RULE).toContain(phrase);
    expect(prompt('3-components')).toContain('- ${OWN_DATA_RULE}');
  });

  it('a quality target is never uncovered; an action or an interface a requirement names besides it is', () => {
    // biking2 and mama-crm runs of 2026-12-27: "no responsibility states ... within at most 90 minutes" made a covered requirement partial, and step 7 added
    // "requires nothing beyond reading the odometer" as a responsibility. In 7 of 10 biking2 models nothing offered the API the input asks for, unreported.
    for (const phrase of ['For any requirement, a quality target', 'is never what is uncovered', '`covered`, or `system_wide` as defined above', 'not `system_wide` but `not_covered`']) expect(COVERAGE_RULE).toContain(phrase);
    for (const text of [COVERAGE_RULE, TERMS.responsibility, prompt('2-workflows'), prompt('3-components')]) expect(text).toMatch(/an interface the system must offer to other systems/i);
    // The same words for what counts as a target as in the prompts of step 2. A deadline of the business (keep a file for some days) is a rule, not a target.
    expect(TERMS.responsibility).toContain(`A ${QUALITY_TARGET}`);
    expect(QUALITY_TARGET).not.toMatch(/deadline|time limit/);
  });

  it('an assumed answer that offers nothing more adds nothing, said the same way in every step', () => {
    // 14 of 20 clinic and biking2 runs of 2026-12-27 turned one into a responsibility, for example "Does not allow a submitted odometer reading to be corrected".
    for (const text of Object.values(ASSUMED_ANSWERS_RULE)) {
      expect(text).toContain('only says that something is not offered, not limited or not needed adds nothing: no operation, rule, condition, responsibility or dependency, and no prohibition');
    }
    for (const step of ['2-workflows', '3-components', '4-mapping', '5-interactions', '6-characteristics', '7-restructure']) expect(prompt(step)).toContain('ASSUMED_ANSWERS_RULE.plain');
    // Step 2 judges the action of an operation only, so it does not read the rule that a detail makes a record unknown.
    expect(prompt('2-workflows')).not.toContain('ASSUMED_ANSWERS_RULE.basis');
  });

  it('the steps that build or review components use the shared text', () => {
    for (const step of ['3-components', '5-interactions', '7-restructure']) expect(prompt(step)).toContain('BOUNDARY_CRITERIA');
    for (const step of ['3-components', '4-mapping', '5-interactions', '6-characteristics', '7-restructure']) expect(prompt(step)).toContain('PIPELINE_CONTEXT');
    expect(prompt('1-clarify')).toContain('TERMS.question');
    expect(prompt('5-interactions')).toMatch(/definitions\([^)]*'mode'/);
    // Both mapping calls judge a requirement by the same definitions and the same rule on what can be uncovered.
    for (const step of ['4-mapping', '7-restructure']) expect(prompt(step)).toContain('${COVERAGE_RULE}');
    expect(prompt('6-characteristics')).not.toContain('COVERAGE_RULE');
    for (const step of ['4-mapping', '6-characteristics', '7-restructure']) expect(prompt(step)).toMatch(/definitions\([^)]*'systemWide'/);
    for (const step of ['4-mapping', '7-restructure']) expect(prompt(step)).toMatch(/definitions\('responsibility', 'systemWide'\)/);
  });
});
