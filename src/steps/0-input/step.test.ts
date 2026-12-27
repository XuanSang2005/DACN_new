import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validateInput } from './step.js';

const clinic: Record<string, any> = JSON.parse(
  readFileSync(new URL('../../../cases/clinic/input.json', import.meta.url), 'utf8'),
);

/** Fresh mutable copy of the clinic input, to break in one place per test. */
function clone(): Record<string, any> {
  return structuredClone(clinic);
}

function ruleIds(raw: unknown): string[] {
  return validateInput(raw).findings.map((f) => f.ruleId);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

describe('0-input validateInput', () => {
  it('1. accepts the clinic case with no findings', () => {
    const result = validateInput(clone());
    expect(result.findings).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.input).toEqual(clinic);
  });

  it('says a field with a fixed set of values is missing instead of naming the value it does not have', () => {
    const raw = clone();
    delete raw.functional_requirements[0].priority;
    raw.functional_requirements[1].priority = 'high';
    const messages = validateInput(raw).findings.map((f) => f.message);
    expect(messages).toEqual([
      `Field '/functional_requirements/0/priority' is required but missing; it must be one of "must", "should", "could".`,
      `Field '/functional_requirements/1/priority' must be one of "must", "should", "could", got "high".`,
    ]);
  });

  it('2. reports a missing top-level field at its path', () => {
    for (const field of [
      'title',
      'context',
      'actors',
      'functional_requirements',
      'non_functional_requirements',
      'constraints',
      'design_preferences',
      'operating_conditions',
    ]) {
      const raw = clone();
      delete raw[field];
      const result = validateInput(raw);
      expect(result.ok, field).toBe(false);
      expect(result.input).toBeUndefined();
      expect(result.findings, field).toEqual([
        expect.objectContaining({ ruleId: 'STEP0-SCHEMA', severity: 'blocking', path: `/${field}` }),
      ]);
      expect(result.findings[0]!.message).toContain(`/${field}`);
    }
  });

  it('2b. accepts input without the optional top-level fields', () => {
    const raw = clone();
    delete raw.schema_version;
    delete raw.project_details;
    expect(validateInput(raw)).toMatchObject({ ok: true, findings: [] });
  });

  it('3. rejects empty actors and empty functional_requirements', () => {
    const noActors = clone();
    noActors.actors = [];
    expect(validateInput(noActors)).toMatchObject({
      ok: false,
      findings: [{ ruleId: 'STEP0-SCHEMA', path: '/actors' }],
    });

    const noFrs = clone();
    noFrs.functional_requirements = [];
    expect(validateInput(noFrs)).toMatchObject({
      ok: false,
      findings: [{ ruleId: 'STEP0-SCHEMA', path: '/functional_requirements' }],
    });
  });

  it('3b. rejects a duplicated actor at the repeated element', () => {
    const raw = clone();
    raw.actors.push(raw.actors[0]);
    const result = validateInput(raw);
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP0-DUPLICATE-ACTOR', severity: 'blocking', path: '/actors/2' }),
    ]);
    expect(result.findings[0]!.message).toContain('/actors/0');
  });

  it('4. accepts empty non_functional_requirements and constraints', () => {
    const raw = clone();
    raw.non_functional_requirements = [];
    raw.constraints = [];
    expect(validateInput(raw)).toMatchObject({ ok: true, findings: [] });
  });

  it('5. reports an id shared by a FR and a constraint, naming both locations', () => {
    const raw = clone();
    raw.constraints[0].id = 'R1';
    const result = validateInput(raw);
    expect(result.ok).toBe(false);
    expect(result.findings).toHaveLength(1);
    const [finding] = result.findings;
    expect(finding).toMatchObject({ ruleId: 'STEP0-DUPLICATE-ID', recordId: 'R1' });
    expect(finding!.message).toContain('/functional_requirements/0/id');
    expect(finding!.message).toContain('/constraints/0/id');
  });

  it('6. rejects an unknown priority, keeps null priority as null', () => {
    const bad = clone();
    bad.functional_requirements[1].priority = 'high';
    const badResult = validateInput(bad);
    expect(badResult.ok).toBe(false);
    expect(badResult.findings).toEqual([
      expect.objectContaining({
        ruleId: 'STEP0-SCHEMA',
        path: '/functional_requirements/1/priority',
        recordId: 'R2',
      }),
    ]);

    const nullPriority = clone();
    nullPriority.non_functional_requirements[0].priority = null;
    const result = validateInput(nullPriority);
    expect(result.ok).toBe(true);
    expect(result.input!.non_functional_requirements[0]!.priority).toBeNull();
    expect(result.input!.functional_requirements[0]!.priority).toBeNull();
  });

  it('6b. rejects a missing priority (unknown must be explicit null)', () => {
    const raw = clone();
    delete raw.functional_requirements[0].priority;
    expect(validateInput(raw).findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP0-SCHEMA', path: '/functional_requirements/0/priority' }),
    ]);
  });

  it('7. accepts empty acceptance_criteria, rejects a missing one', () => {
    const empty = clone();
    empty.functional_requirements[0].acceptance_criteria = [];
    expect(validateInput(empty)).toMatchObject({ ok: true, findings: [] });

    const missing = clone();
    delete missing.functional_requirements[0].acceptance_criteria;
    expect(validateInput(missing)).toMatchObject({
      ok: false,
      findings: [
        { ruleId: 'STEP0-SCHEMA', path: '/functional_requirements/0/acceptance_criteria' },
      ],
    });
  });

  it('8. rejects empty and whitespace-only text', () => {
    for (const text of ['', '   ']) {
      const raw = clone();
      raw.functional_requirements[0].text = text;
      expect(validateInput(raw), JSON.stringify(text)).toMatchObject({
        ok: false,
        findings: [{ ruleId: 'STEP0-SCHEMA', path: '/functional_requirements/0/text' }],
      });
    }
  });

  it('8b. rejects an id with surrounding whitespace without trimming it', () => {
    const raw = clone();
    raw.functional_requirements[0].id = ' R1';
    const result = validateInput(raw);
    expect(result.findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP0-SCHEMA', path: '/functional_requirements/0/id' }),
    ]);
    expect(raw.functional_requirements[0].id).toBe(' R1');
  });

  it('8c. rejects empty string or 0 used instead of null for unknown', () => {
    const emptyString = clone();
    emptyString.operating_conditions.expected_load = '';
    expect(validateInput(emptyString).findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP0-SCHEMA', path: '/operating_conditions/expected_load' }),
    ]);

    const zero = clone();
    zero.operating_conditions.data_volume = 0;
    expect(validateInput(zero).findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP0-SCHEMA', path: '/operating_conditions/data_volume' }),
    ]);

    const omitted = clone();
    delete omitted.operating_conditions.growth;
    expect(validateInput(omitted).findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP0-SCHEMA', path: '/operating_conditions/growth' }),
    ]);
  });

  it('9. reports unknown fields with their path, at any depth', () => {
    const top = clone();
    top.owner = 'someone';
    expect(validateInput(top)).toMatchObject({
      ok: false,
      findings: [{ ruleId: 'STEP0-UNKNOWN-FIELD', path: '/owner' }],
    });

    const nested = clone();
    nested.functional_requirements[0].details = { trigger: 'Patient books', note: 'x' };
    expect(validateInput(nested).findings).toEqual([
      expect.objectContaining({
        ruleId: 'STEP0-UNKNOWN-FIELD',
        path: '/functional_requirements/0/details/note',
        recordId: 'R1',
      }),
    ]);

    // The old `constraint: { kind, value }` field is not part of the contract.
    const legacy = clone();
    legacy.constraints[0].constraint = { kind: 'deployment', value: null };
    expect(validateInput(legacy).findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP0-UNKNOWN-FIELD', path: '/constraints/0/constraint' }),
    ]);
  });

  it('10. rejects metric_priorities with a missing or repeated metric', () => {
    const missing = clone();
    missing.design_preferences.metric_priorities.pop();
    expect(validateInput(missing)).toMatchObject({
      ok: false,
      findings: [{ ruleId: 'STEP0-METRIC-PRIORITIES', path: '/design_preferences/metric_priorities' }],
    });

    const repeated = clone();
    repeated.design_preferences.metric_priorities[3] = 'response_time_p95';
    const result = validateInput(repeated);
    expect(result.findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP0-METRIC-PRIORITIES', path: '/design_preferences/metric_priorities' }),
    ]);
    expect(result.findings[0]!.message).toContain('scaling_gain');
    expect(result.findings[0]!.message).toContain('response_time_p95');
  });

  it('10b. a metric name outside the enum yields only the schema finding at that element', () => {
    const raw = clone();
    raw.design_preferences.metric_priorities[2] = 'latency';
    expect(validateInput(raw)).toMatchObject({
      ok: false,
      findings: [{ ruleId: 'STEP0-SCHEMA', path: '/design_preferences/metric_priorities/2' }],
    });
    expect(validateInput(raw).findings).toHaveLength(1);
  });

  it('10c. with a metric name outside the enum, repeats are still reported but not missing', () => {
    const raw = clone();
    raw.design_preferences.metric_priorities = ['latency', 'scaling_gain', 'scaling_gain'];
    const result = validateInput(raw);
    expect(result.findings.map((f) => [f.ruleId, f.path])).toEqual([
      ['STEP0-SCHEMA', '/design_preferences/metric_priorities/0'],
      ['STEP0-METRIC-PRIORITIES', '/design_preferences/metric_priorities'],
    ]);
    const message = result.findings[1]!.message;
    expect(message).toContain('repeated: scaling_gain');
    expect(message).not.toContain('missing');
  });

  it('11. rejects a constraint whose priority is not must', () => {
    for (const priority of ['should', null]) {
      const raw = clone();
      raw.constraints[0].priority = priority;
      expect(validateInput(raw), String(priority)).toMatchObject({
        ok: false,
        findings: [{ ruleId: 'STEP0-CONSTRAINT-PRIORITY', path: '/constraints/0/priority', recordId: 'R5' }],
      });
    }
  });

  it('12. reports every error, not only the first', () => {
    const raw = clone();
    delete raw.title;
    raw.functional_requirements[0].colour = 'red';
    raw.non_functional_requirements[0].id = 'R2';
    const result = validateInput(raw);
    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => f.ruleId).sort()).toEqual([
      'STEP0-DUPLICATE-ID',
      'STEP0-SCHEMA',
      'STEP0-UNKNOWN-FIELD',
    ]);
  });

  it('13. does not mutate the object passed in', () => {
    const raw = deepFreeze(clone());
    const result = validateInput(raw);
    expect(result.ok).toBe(true);
    expect(raw).toEqual(clinic);

    const broken = clone();
    broken.functional_requirements[0].text = '  ';
    broken.extra = 1;
    const snapshot = structuredClone(broken);
    validateInput(deepFreeze(broken));
    expect(broken).toEqual(snapshot);
  });

  it('handles non-object input without throwing', () => {
    for (const raw of [null, 'x', 42, []]) {
      const result = validateInput(raw);
      expect(result.ok).toBe(false);
      expect(ruleIds(raw)).toEqual(['STEP0-SCHEMA']);
      expect(result.findings[0]!.path).toBe('');
    }
  });

  it('every finding message is one English sentence naming the field', () => {
    const raw = clone();
    raw.functional_requirements[0].priority = 'high';
    raw.actors = [];
    raw.constraints[0].priority = 'could';
    raw.design_preferences.metric_priorities = ['scaling_gain'];
    raw.zzz = true;
    for (const f of validateInput(raw).findings) {
      expect(f.message).toMatch(/^[A-Z].*\.$/);
      expect(f.message).toContain(f.path);
    }
  });
});

describe('cases directory', () => {
  it('16. every cases/*/input.json passes validateInput with no findings', () => {
    const casesDir = new URL('../../../cases/', import.meta.url);
    const names = readdirSync(casesDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    expect(names).toEqual(expect.arrayContaining(['clinic', 'mama-crm']));
    for (const name of names) {
      const raw = JSON.parse(readFileSync(new URL(`${name}/input.json`, casesDir), 'utf8'));
      const result = validateInput(raw);
      expect(result.findings, name).toEqual([]);
      expect(result.ok, name).toBe(true);
    }
  });
});
