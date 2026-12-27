import type { Finding, Severity } from '../../contracts/finding.js';
import { LlmMapping } from './contract.js';

// Rules of step 4. Per-record rules never block: a bad record is dropped or
// fixed and the rest goes on. Blocking cases: a response without its list, a
// step 3 output with no responsibility, and a run that keeps no mapping.

export const RULES = {
  /** The record does not fit the contract: the record is dropped. Or `mappings` is not an array: blocking. */
  SCHEMA: 'STEP4-SCHEMA',
  /** status held a value outside the offered ones; normalize replaced it by 'unknown'. The record stays. */
  UNKNOWN_VALUE: 'STEP4-UNKNOWN-VALUE',
  /** A target key that is not a target of the input. The record is dropped. */
  UNKNOWN_TARGET: 'STEP4-UNKNOWN-TARGET',
  /** A responsibility id that is not in the step 3 output. The id is removed, the record stays. */
  UNKNOWN_RESPONSIBILITY: 'STEP4-UNKNOWN-RESPONSIBILITY',
  /** The target of an earlier kept record. The later record is dropped. */
  DUPLICATE_TARGET: 'STEP4-DUPLICATE-TARGET',
  /** A responsibility listed as both primary and supporting. Removed from supporting. */
  ROLE_CONFLICT: 'STEP4-ROLE-CONFLICT',
  /** covered or partial with no primary responsibility left. The record stays; covered becomes unknown, since nobody is named who covers it. */
  NO_RESPONSIBILITY: 'STEP4-NO-RESPONSIBILITY',
  /** partial or not_covered without an uncovered text. The record stays. */
  NO_GAP_TEXT: 'STEP4-NO-GAP-TEXT',
  /** covered with an uncovered text. The text is cleared. */
  GAP_ON_COVERED: 'STEP4-GAP-ON-COVERED',
  /** A target of a usable call that has no kept mapping. */
  UNMAPPED: 'STEP4-UNMAPPED',
  /** A responsibility of a component that no kept mapping lists. */
  UNUSED_RESPONSIBILITY: 'STEP4-UNUSED-RESPONSIBILITY',
  /** The step 3 output has no responsibility, so no call is made. Blocking. */
  EMPTY_INPUT: 'STEP4-EMPTY-INPUT',
  /** Every call completed but no mapping is kept. Blocking: nothing to build on. */
  EMPTY_RESULT: 'STEP4-EMPTY-RESULT',
} as const;

type RuleId = (typeof RULES)[keyof typeof RULES];

const SEVERITY: Record<RuleId, Severity> = {
  [RULES.SCHEMA]: 'warning',
  [RULES.UNKNOWN_VALUE]: 'warning',
  [RULES.UNKNOWN_TARGET]: 'warning',
  [RULES.UNKNOWN_RESPONSIBILITY]: 'warning',
  [RULES.DUPLICATE_TARGET]: 'info',
  [RULES.ROLE_CONFLICT]: 'info',
  [RULES.NO_RESPONSIBILITY]: 'warning',
  [RULES.NO_GAP_TEXT]: 'warning',
  [RULES.GAP_ON_COVERED]: 'info',
  [RULES.UNMAPPED]: 'warning',
  [RULES.UNUSED_RESPONSIBILITY]: 'info',
  [RULES.EMPTY_INPUT]: 'blocking',
  [RULES.EMPTY_RESULT]: 'blocking',
};

/** A finding of this step; `record` is the JSON pointer of the kept record it belongs to (null for dropped records and set level). */
export interface StepFinding extends Finding {
  record: string | null;
}

export interface Checked<T> {
  /** Position in the normalized list. */
  index: number;
  record: T;
}

function finding(ruleId: RuleId, path: string, record: string | null, message: string): StepFinding {
  return { ruleId, severity: SEVERITY[ruleId], path, message, record };
}

const reasons = (issues: { path: PropertyKey[]; message: string }[]) => issues.map((i) => `'${['', ...i.path.map(String)].join('/') || '/'}' ${i.message}`).join('; ');

export function notAList(): StepFinding {
  return { ...finding(RULES.SCHEMA, '/mappings', null, "Field '/mappings' must be an array of records, so no mapping was read."), severity: 'blocking' };
}

export function emptyInput(): StepFinding {
  return finding(RULES.EMPTY_INPUT, '', null, 'The step 3 output lists no responsibility, so there is nothing to map requirements to.');
}

export function emptyResult(): StepFinding {
  return finding(RULES.EMPTY_RESULT, '/mappings', null, "Field '/mappings' holds no usable mapping, so there is nothing to build on.");
}

export function unmapped(key: string): StepFinding {
  return finding(RULES.UNMAPPED, '/mappings', null, `Field 'target' of no kept mapping is ${key}, so that target is not mapped.`);
}

export function unusedResponsibility(id: string): StepFinding {
  return finding(RULES.UNUSED_RESPONSIBILITY, '/mappings', null, `Fields 'primaryResponsibilityIds' and 'supportingResponsibilityIds' of no kept mapping list responsibility ${id}.`);
}

/** Splits the `replaced` mark off a plain object so the strict contract never sees it. */
function splitMark(raw: unknown): { record: unknown; replaced: Record<string, string> } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { record: raw, replaced: {} };
  const { replaced, ...record } = raw as Record<string, unknown>;
  const marks: Record<string, string> = {};
  if (typeof replaced === 'object' && replaced !== null) {
    for (const [key, value] of Object.entries(replaced)) if (typeof value === 'string') marks[key] = value;
  }
  return { record, replaced: marks };
}

export interface MappingContext {
  /** Number of records of earlier calls: the global index of the first record here. */
  offset: number;
  targetKeys: ReadonlySet<string>;
  responsibilityIds: ReadonlySet<string>;
  /** Targets of kept records of this and earlier calls; extended here. */
  keptTargets: Set<string>;
}

/** Checks normalized mapping records one by one. Returns the survivors (possibly fixed) and one finding per violation. */
export function checkMappings(records: readonly unknown[], context: MappingContext): { kept: Checked<LlmMapping>[]; findings: StepFinding[] } {
  const kept: Checked<LlmMapping>[] = [];
  const findings: StepFinding[] = [];

  records.forEach((raw, position) => {
    const index = context.offset + position;
    const at = `/mappings/${index}`;
    const { record: plain, replaced } = splitMark(raw);
    const parsed = LlmMapping.safeParse(plain);
    if (!parsed.success) {
      findings.push(finding(RULES.SCHEMA, at, null, `The record at '${at}' does not fit the contract: ${reasons(parsed.error.issues)}.`));
      return;
    }
    const record = parsed.data;
    if (!context.targetKeys.has(record.target)) {
      findings.push(finding(RULES.UNKNOWN_TARGET, `${at}/target`, null, `Field 'target' holds ${record.target}, which is not a target of the input, so the record was dropped.`));
      return;
    }
    if (context.keptTargets.has(record.target)) {
      findings.push(finding(RULES.DUPLICATE_TARGET, `${at}/target`, null, `Field 'target' holds ${record.target}, which an earlier record already maps, so the record was dropped.`));
      return;
    }
    context.keptTargets.add(record.target);

    const own = (path: string, message: string, ruleId: RuleId) => findings.push(finding(ruleId, path, at, message));
    const primary: string[] = [];
    record.primaryResponsibilityIds.forEach((id, j) => {
      if (context.responsibilityIds.has(id)) primary.push(id);
      else own(`${at}/primaryResponsibilityIds/${j}`, `Field 'primaryResponsibilityIds' holds ${id}, which is not a responsibility of the step 3 output, so the id was removed.`, RULES.UNKNOWN_RESPONSIBILITY);
    });
    const supporting: string[] = [];
    record.supportingResponsibilityIds.forEach((id, j) => {
      const path = `${at}/supportingResponsibilityIds/${j}`;
      if (!context.responsibilityIds.has(id)) own(path, `Field 'supportingResponsibilityIds' holds ${id}, which is not a responsibility of the step 3 output, so the id was removed.`, RULES.UNKNOWN_RESPONSIBILITY);
      else if (record.primaryResponsibilityIds.includes(id)) own(path, `Field 'supportingResponsibilityIds' holds ${id}, which is also primary, so it was removed from supporting.`, RULES.ROLE_CONFLICT);
      else supporting.push(id);
    });
    if (replaced.status !== undefined) {
      own(`${at}/status`, `Field 'status' held ${replaced.status}, which is not one of the offered values, so it was replaced by unknown.`, RULES.UNKNOWN_VALUE);
    }
    let status = record.status;
    if ((status === 'covered' || status === 'partial') && primary.length === 0) {
      own(`${at}/primaryResponsibilityIds`, `Field 'primaryResponsibilityIds' is empty although status is ${status}${status === 'covered' ? ', so the status was replaced by unknown' : ''}.`, RULES.NO_RESPONSIBILITY);
      if (status === 'covered') status = 'unknown';
    }
    let uncovered = record.uncovered;
    if ((record.status === 'partial' || record.status === 'not_covered') && uncovered === null) {
      own(`${at}/uncovered`, `Field 'uncovered' is null although status is ${record.status}.`, RULES.NO_GAP_TEXT);
    }
    if (record.status === 'covered' && uncovered !== null) {
      own(`${at}/uncovered`, "Field 'uncovered' holds a text although status is covered, so it was cleared.", RULES.GAP_ON_COVERED);
      uncovered = null;
    }
    kept.push({ index, record: { ...record, status, primaryResponsibilityIds: primary, supportingResponsibilityIds: supporting, uncovered } });
  });

  return { kept, findings };
}
