import type { Finding, Severity } from '../../contracts/finding.js';
import { LlmIssue, OPTION_COUNT } from './contract.js';

// Rules of step 1. Per-record rules never block: a bad record is dropped or
// fixed and the rest goes on. The only blocking case is a response without an
// issue list at all (notAList).

export const RULES = {
  /** The record does not fit LlmIssue: the record is dropped. Or `issues` is not an array: blocking. */
  SCHEMA: 'STEP1-SCHEMA',
  /** kind or neededBy held a value outside the list; normalize turned it into 'unknown'. The record stays. */
  UNKNOWN_VALUE: 'STEP1-UNKNOWN-VALUE',
  /** A requirement id that is not in the input. The id is removed, the record stays. */
  UNKNOWN_REQ: 'STEP1-UNKNOWN-REQ',
  /** business_gap or conflict with question = null. The record stays. */
  NO_QUESTION: 'STEP1-NO-QUESTION',
  /** design_alternative with a question. The question is set to null. */
  QUESTION_ON_DESIGN: 'STEP1-QUESTION-ON-DESIGN',
  /**
   * A question for the Solution Architect without exactly OPTION_COUNT options. Fewer than two: the options are
   * removed and the question is asked as an open one. More: the first OPTION_COUNT are kept.
   */
  OPTIONS: 'STEP1-OPTIONS',
  /** A question with options but no recommended one among them: nothing is assumed when the Solution Architect does not answer. */
  NO_RECOMMENDATION: 'STEP1-NO-RECOMMENDATION',
  /** Options or a recommendation on an issue that asks nothing. They are removed. */
  OPTIONS_WITHOUT_QUESTION: 'STEP1-OPTIONS-WITHOUT-QUESTION',
  /** requirementIds is empty (after unknown ids were removed). The record stays. */
  NO_SOURCE: 'STEP1-NO-SOURCE',
  /** Same kind, same set of requirement ids and same question as an earlier record. The later one is dropped. */
  DUPLICATE_ISSUE: 'STEP1-DUPLICATE-ISSUE',
  /** The input has requirements but no issue is left. Not an error by itself, but worth a look at raw.json. */
  EMPTY_RESULT: 'STEP1-EMPTY-RESULT',
  /** The first response left no issue, so the call was made once more. */
  RETRIED: 'STEP1-RETRIED',
} as const;

const SEVERITY: Record<(typeof RULES)[keyof typeof RULES], Severity> = {
  [RULES.SCHEMA]: 'warning',
  [RULES.UNKNOWN_VALUE]: 'warning',
  [RULES.UNKNOWN_REQ]: 'warning',
  [RULES.NO_QUESTION]: 'warning',
  [RULES.QUESTION_ON_DESIGN]: 'info',
  [RULES.OPTIONS]: 'warning',
  [RULES.NO_RECOMMENDATION]: 'warning',
  [RULES.OPTIONS_WITHOUT_QUESTION]: 'info',
  [RULES.NO_SOURCE]: 'info',
  [RULES.DUPLICATE_ISSUE]: 'info',
  [RULES.EMPTY_RESULT]: 'warning',
  [RULES.RETRIED]: 'info',
};

/** A finding of this step; `index` is the position of the record in the normalized list. */
export interface IssueFinding extends Finding {
  index: number | null;
}

export interface CheckedIssue {
  /** Position in the normalized list. */
  index: number;
  issue: LlmIssue;
}

function finding(ruleId: (typeof RULES)[keyof typeof RULES], index: number | null, subPath: string, message: string): IssueFinding {
  return { ruleId, severity: SEVERITY[ruleId], path: index === null ? '/issues' : `/issues/${index}${subPath}`, message, index };
}

export function notAList(): IssueFinding {
  return { ...finding(RULES.SCHEMA, null, '', "Field '/issues' must be an array of issues, so no issue was read."), severity: 'blocking' };
}

export function retried(keptIn: string): IssueFinding {
  return finding(RULES.RETRIED, null, '', `Field '/issues' held no usable issue in the first response, so the call was repeated once; the first request and response are kept in ${keptIn}/.`);
}

export function emptyResult(requirementCount: number): IssueFinding {
  return finding(RULES.EMPTY_RESULT, null, '', `Field '/issues' holds no usable issue although the input has ${requirementCount} requirements.`);
}

/**
 * The options of one issue, fixed in place: a question for the Solution Architect carries exactly OPTION_COUNT
 * options and names one of them as recommended; an issue that asks nothing carries none.
 */
function checkOptions(issue: LlmIssue, index: number): IssueFinding[] {
  const findings: IssueFinding[] = [];
  if (issue.question === null) {
    if (issue.options.length > 0 || issue.recommended !== null) {
      issue.options = [];
      issue.recommended = null;
      findings.push(finding(RULES.OPTIONS_WITHOUT_QUESTION, index, '/options', "Fields 'options' and 'recommended' were cleared because the issue asks the Solution Architect nothing."));
    }
    return findings;
  }
  const given = issue.options.length;
  if (given !== OPTION_COUNT) {
    if (given < 2) {
      issue.options = [];
      issue.recommended = null;
      findings.push(finding(RULES.OPTIONS, index, '/options', `Field 'options' holds ${given} answer(s) instead of ${OPTION_COUNT}, so the question is asked as an open one and nothing is assumed.`));
      return findings;
    }
    issue.options = issue.options.slice(0, OPTION_COUNT);
    findings.push(finding(RULES.OPTIONS, index, '/options', `Field 'options' holds ${given} answers instead of ${OPTION_COUNT}; ${given > OPTION_COUNT ? `the first ${OPTION_COUNT} were kept` : 'they were kept as they are'}.`));
  }
  if (issue.recommended === null || issue.recommended >= issue.options.length) {
    issue.recommended = null;
    findings.push(finding(RULES.NO_RECOMMENDATION, index, '/recommended', "Field 'recommended' names none of the options, so nothing is assumed when the Solution Architect does not answer this question."));
  }
  return findings;
}

/**
 * Checks normalized records one by one. Returns the records that survive
 * (possibly fixed) in the order of the response, and one finding per violation;
 * step.ts puts them in the order they are asked in and gives them their ids.
 */
export function checkIssues(records: readonly unknown[], requirementIds: readonly string[]): { kept: CheckedIssue[]; findings: IssueFinding[] } {
  const known = new Set(requirementIds);
  const seen = new Map<string, number>();
  const kept: CheckedIssue[] = [];
  const findings: IssueFinding[] = [];

  records.forEach((record, index) => {
    const parsed = LlmIssue.safeParse(record);
    if (!parsed.success) {
      const reasons = parsed.error.issues.map((i) => `'${['', ...i.path].join('/') || '/'}' ${i.message}`).join('; ');
      findings.push(finding(RULES.SCHEMA, index, '', `Issue at '/issues/${index}' does not fit the contract and was dropped: ${reasons}.`));
      return;
    }
    const issue: LlmIssue = { ...parsed.data };

    issue.requirementIds = parsed.data.requirementIds.filter((id, position) => {
      if (known.has(id)) return true;
      findings.push(finding(RULES.UNKNOWN_REQ, index, `/requirementIds/${position}`, `Field 'requirementIds' names ${JSON.stringify(id)}, which is not a requirement id of the input, so the id was removed.`));
      return false;
    });

    for (const field of ['kind', 'neededBy'] as const) {
      if (issue[field] === 'unknown') {
        findings.push(finding(RULES.UNKNOWN_VALUE, index, `/${field}`, `Field '${field}' held a value outside its list and was set to "unknown"; the original value is in raw.json.`));
      }
    }
    if (issue.kind === 'design_alternative' && issue.question !== null) {
      issue.question = null;
      findings.push(finding(RULES.QUESTION_ON_DESIGN, index, '/question', "Field 'question' was set to null because a design_alternative is recorded, not asked to the Solution Architect."));
    }
    if ((issue.kind === 'business_gap' || issue.kind === 'conflict') && issue.question === null) {
      findings.push(finding(RULES.NO_QUESTION, index, '/question', `Field 'question' is null on a ${issue.kind}, so there is nothing to ask the Solution Architect.`));
    }
    findings.push(...checkOptions(issue, index));
    if (issue.requirementIds.length === 0) {
      findings.push(finding(RULES.NO_SOURCE, index, '/requirementIds', "Field 'requirementIds' is empty, so the issue has no source requirement."));
    }

    // Records without a question (design alternatives) are told apart by their summary.
    const key = JSON.stringify([issue.kind, [...issue.requirementIds].sort(), issue.question ?? ['summary', issue.summary]]);
    const first = seen.get(key);
    if (first !== undefined) {
      // Findings already raised for this record go with it.
      while (findings.at(-1)?.index === index) findings.pop();
      findings.push(finding(RULES.DUPLICATE_ISSUE, index, '', `Issue at '/issues/${index}' repeats the kind, requirement ids and question of '/issues/${first}' and was dropped.`));
      return;
    }
    seen.set(key, index);
    kept.push({ index, issue });
  });

  return { kept, findings };
}
