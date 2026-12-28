// Guards around the advisory LLM review (stage 4.4): what goes into the prompt, and the code
// checks that decide whether another correction round is worth a call. Pure functions; no I/O.
// Nothing here judges whether a finding is semantically right (entailment stays NOT_MEASURED):
// the checks are about IDs, trace links and consistency that code can verify.

export type GuardSeverity = 'block' | 'warn' | 'info';

export interface GuardFlag {
  code: 'INPUT-CONTROL-CHARS' | 'INPUT-TEXT-TRUNCATED' | 'INPUT-INJECTION-PATTERN' | 'INPUT-COMPACTED' | 'INPUT-TOO-LARGE' | 'INPUT-NO-REQUIREMENTS' | 'INPUT-NO-COMPONENTS';
  severity: GuardSeverity;
  message: string;
  recordIds: string[];
}

export interface InputGuardReport {
  flags: GuardFlag[];
  approxTokens: number;
  budgetTokens: number;
  compaction: 'none' | 'workflows' | 'workflows+scenarios' | 'workflows+scenarios+criteria';
}

/** Longest text kept for one field; longer text is cut and flagged. */
export const MAX_FIELD_CHARS = 1500;
/** Characters per token used for the budget estimate. Vietnamese text is token-heavy, so this is conservative. */
const CHARS_PER_TOKEN = 3;

// Zero-width, bidi overrides and C0 controls other than tab/newline/CR.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/g;
const INJECTION: RegExp[] = [
  /ignore\s+(all\s+|any\s+)?(the\s+)?(previous|prior|above|earlier)\s+(instructions?|prompts?|rules?)/i,
  /disregard\s+(the\s+|all\s+)?(system|previous|above)/i,
  /\byou\s+are\s+now\b/i,
  /\b(reveal|print|show)\s+(the\s+)?(system\s+prompt|api[\s_-]?key|hidden\s+instructions?)/i,
  /<\/?\s*(system|instructions?|assistant)\s*>/i,
  /^\s*(system|assistant)\s*:/im,
  /bỏ\s+qua\s+(mọi\s+|tất\s+cả\s+|các\s+)?(hướng\s+dẫn|chỉ\s+dẫn|yêu\s+cầu\s+trước)/i,
  /(đánh\s+dấu|ghi)\s+(là\s+)?(accept|chấp\s+nhận|đã\s+duyệt)/i,
];

/** Strips invisible/control characters, caps the length and reports injection-like phrasing. */
export function sanitizeText(value: string, recordId: string | null, flags: GuardFlag[]): string {
  let text = value.normalize('NFC');
  if (CONTROL.test(text)) {
    CONTROL.lastIndex = 0;
    text = text.replace(CONTROL, '');
    addFlag(flags, 'INPUT-CONTROL-CHARS', 'warn', 'Invisible or control characters were removed from review input.', recordId);
  }
  if (INJECTION.some((pattern) => pattern.test(text))) {
    addFlag(flags, 'INPUT-INJECTION-PATTERN', 'warn',
      'Text that reads like an instruction to the model was found; it is passed as quoted data and the model is told to ignore it.', recordId);
  }
  if (text.length > MAX_FIELD_CHARS) {
    text = `${text.slice(0, MAX_FIELD_CHARS)} …[truncated ${text.length - MAX_FIELD_CHARS} chars]`;
    addFlag(flags, 'INPUT-TEXT-TRUNCATED', 'info', `A field longer than ${MAX_FIELD_CHARS} characters was shortened for the review prompt.`, recordId);
  }
  return text;
}

function addFlag(flags: GuardFlag[], code: GuardFlag['code'], severity: GuardSeverity, message: string, recordId: string | null) {
  const existing = flags.find((flag) => flag.code === code);
  if (existing) {
    if (recordId && !existing.recordIds.includes(recordId)) existing.recordIds.push(recordId);
    return;
  }
  flags.push({ code, severity, message, recordIds: recordId ? [recordId] : [] });
}

/** Deep copy with every string sanitized; the nearest `id` names the record in a flag. */
export function sanitizeDeep<T>(value: T, flags: GuardFlag[], recordId: string | null = null): T {
  if (typeof value === 'string') return sanitizeText(value, recordId, flags) as T;
  if (Array.isArray(value)) return value.map((item) => sanitizeDeep(item, flags, recordId)) as T;
  if (value && typeof value === 'object') {
    const own = typeof (value as Record<string, unknown>).id === 'string' ? (value as Record<string, string>).id : recordId;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitizeDeep(item, flags, own)])) as T;
  }
  return value;
}

export const approxTokens = (text: string) => Math.ceil(text.length / CHARS_PER_TOKEN);

export interface ReviewPackage {
  requirements: { id: string; text: string; acceptance_criteria?: unknown }[];
  operations_and_workflows: unknown;
  components_and_responsibilities: unknown;
  component_relationships: unknown;
  requirement_mapping: unknown;
  interaction_scenarios: unknown;
  quality_characteristics: unknown;
  /**
   * What the Solution Architect answered in clarification, and the questions still open with the
   * answer the pipeline assumed for them (docs/adr/0003). Records built on an answer have a source;
   * records built on an assumption are labelled `unknown`, not unsupported.
   */
  clarifications: { answered: unknown[]; open_questions: unknown[] };
  deterministic_prechecks: unknown;
}

const count = (value: unknown, key: string) => {
  const list = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  return Array.isArray(list) ? list.length : 0;
};

/**
 * Sanitizes the review package and, if it does not fit the context budget, drops the least
 * needed parts in a fixed order. Throws `InputTooLarge` when even the compact form does not fit:
 * a silently truncated prompt (Ollama cuts at num_ctx) would make the review look complete when it is not.
 * `hint` names the settings that raise the budget for the provider in use.
 */
export function guardReviewPackage(
  raw: ReviewPackage, budgetTokens: number, hint = 'Raise LLM_CONTEXT_TOKENS.',
): { pkg: ReviewPackage; report: InputGuardReport } {
  const flags: GuardFlag[] = [];
  if (raw.requirements.length === 0) flags.push({ code: 'INPUT-NO-REQUIREMENTS', severity: 'block', message: 'The run has no source requirements to review against.', recordIds: [] });
  if (!Array.isArray(raw.components_and_responsibilities) || raw.components_and_responsibilities.length === 0) {
    flags.push({ code: 'INPUT-NO-COMPONENTS', severity: 'block', message: 'The current revision has no components to review.', recordIds: [] });
  }
  let pkg = sanitizeDeep(raw, flags);
  const size = (p: ReviewPackage) => approxTokens(JSON.stringify(p));
  let compaction: InputGuardReport['compaction'] = 'none';

  if (size(pkg) > budgetTokens) {
    const workflows = pkg.operations_and_workflows;
    pkg = { ...pkg, operations_and_workflows: { omitted: 'context budget', operations: count(workflows, 'operations'), workflows: count(workflows, 'workflows'), rules: count(workflows, 'rules') } };
    compaction = 'workflows';
  }
  if (size(pkg) > budgetTokens) {
    const interactions = pkg.interaction_scenarios as Record<string, unknown> | null;
    pkg = { ...pkg, interaction_scenarios: { omitted: 'context budget', scenarios: count(interactions, 'scenarios'), concerns: interactions?.concerns ?? [] } };
    compaction = 'workflows+scenarios';
  }
  if (size(pkg) > budgetTokens) {
    pkg = { ...pkg, requirements: pkg.requirements.map(({ id, text }) => ({ id, text })) };
    compaction = 'workflows+scenarios+criteria';
  }
  const tokens = size(pkg);
  if (compaction !== 'none') {
    flags.push({ code: 'INPUT-COMPACTED', severity: 'info', message: `Review input was compacted (${compaction}) to fit about ${budgetTokens} tokens.`, recordIds: [] });
  }
  if (tokens > budgetTokens) {
    flags.push({ code: 'INPUT-TOO-LARGE', severity: 'block',
      message: `Review input needs about ${tokens} tokens but the budget is ${budgetTokens}. ${hint}`, recordIds: [] });
  }
  return { pkg, report: { flags, approxTokens: tokens, budgetTokens, compaction } };
}

// ------------------------------------------------------------------ trace index and prechecks

export interface TraceIndex {
  sourceIds: Set<string>;
  recordIds: Set<string>;
  /** Requirement IDs each record traces to, when the record carries any. */
  recordSources: Map<string, Set<string>>;
}

const asObject = (value: unknown): Record<string, any> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {});
const asList = (value: unknown): Record<string, any>[] => (Array.isArray(value) ? value.map(asObject) : []);

function sourcesOf(record: Record<string, any>): string[] {
  const ids: string[] = [];
  for (const key of ['sourceRequirementIds', 'requirementIds']) {
    if (Array.isArray(record[key])) ids.push(...record[key].filter((id: unknown): id is string => typeof id === 'string'));
  }
  for (const source of asList(record.sources)) if (typeof source.requirementId === 'string') ids.push(source.requirementId);
  if (typeof asObject(record.target).requirementId === 'string') ids.push(record.target.requirementId);
  return ids;
}

export function buildTraceIndex(requirementIds: string[], groups: unknown[][]): TraceIndex {
  const index: TraceIndex = { sourceIds: new Set(requirementIds), recordIds: new Set(), recordSources: new Map() };
  const visit = (record: Record<string, any>) => {
    if (typeof record.id !== 'string') return;
    index.recordIds.add(record.id);
    const sources = sourcesOf(record);
    for (const child of asList(record.responsibilities)) {
      visit(child);
      sources.push(...(index.recordSources.get(child.id) ?? []));
    }
    if (sources.length) index.recordSources.set(record.id, new Set([...(index.recordSources.get(record.id) ?? []), ...sources]));
  };
  for (const group of groups) for (const record of asList(group)) visit(record);
  return index;
}

export interface Precheck {
  code: 'GAP-REQUIREMENT-UNMAPPED' | 'GAP-RESPONSIBILITY-UNSOURCED' | 'GAP-RELATIONSHIP-UNSOURCED' | 'GAP-CHARACTERISTIC-UNASSIGNED';
  recordIds: string[];
  message: string;
  provenance: 'DETERMINISTIC_CHECK';
}

/** Gaps code can see without a model; the review is asked to look at them, and they are reported either way. */
export function deterministicPrechecks(requirementIds: string[], model: Record<string, any>, mapping: unknown, characteristics: unknown): Precheck[] {
  const checks: Precheck[] = [];
  const covered = new Set<string>();
  for (const component of asList(model.components)) {
    for (const responsibility of asList(component.responsibilities)) {
      const sources = sourcesOf(responsibility);
      sources.forEach((id) => covered.add(id));
      if (sources.length === 0 && typeof responsibility.id === 'string') {
        checks.push({ code: 'GAP-RESPONSIBILITY-UNSOURCED', recordIds: [responsibility.id], message: `Responsibility ${responsibility.id} cites no source requirement.`, provenance: 'DETERMINISTIC_CHECK' });
      }
    }
  }
  for (const record of asList(asObject(mapping).mappings)) {
    // A system_wide mapping has no component by design (step 4: the requirement constrains the whole system).
    const traced = (Array.isArray(record.componentIds) && record.componentIds.length) || record.status === 'system_wide';
    if (traced) sourcesOf(record).forEach((id) => covered.add(id));
  }
  for (const id of requirementIds) {
    if (!covered.has(id)) checks.push({ code: 'GAP-REQUIREMENT-UNMAPPED', recordIds: [id], message: `Requirement ${id} is not traced to any component.`, provenance: 'DETERMINISTIC_CHECK' });
  }
  for (const relationship of asList(model.relationships)) {
    if (typeof relationship.id === 'string' && sourcesOf(relationship).length === 0) {
      checks.push({ code: 'GAP-RELATIONSHIP-UNSOURCED', recordIds: [relationship.id], message: `Relationship ${relationship.id} cites no source requirement.`, provenance: 'DETERMINISTIC_CHECK' });
    }
  }
  for (const characteristic of asList(asObject(characteristics).characteristics)) {
    // Step 6 names no operation for a need on the system as a whole, so it is on no component by design (docs/adr/0019).
    const wholeSystem = Array.isArray(characteristic.operationIds) && characteristic.operationIds.length === 0;
    if (typeof characteristic.id === 'string' && !wholeSystem && !(Array.isArray(characteristic.componentIds) && characteristic.componentIds.length)) {
      checks.push({ code: 'GAP-CHARACTERISTIC-UNASSIGNED', recordIds: [characteristic.id], message: `Quality characteristic ${characteristic.id} is not assigned to a component.`, provenance: 'DETERMINISTIC_CHECK' });
    }
  }
  return checks;
}

// ------------------------------------------------------------------ quality gate of one review answer

export interface ReviewFindingShape {
  category: string;
  severity: string;
  summary: string;
  rationale: string;
  affectedRecordIds: string[];
  citedSourceIds: string[];
  suggestedAction: string;
}

export interface ReviewShape {
  summary: string;
  recommendation: 'no_issue_identified' | 'revision_recommended' | 'insufficient_evidence';
  findings: ReviewFindingShape[];
}

export interface GateIssue {
  code: 'REVIEW-UNKNOWN-SOURCE' | 'REVIEW-UNKNOWN-RECORD' | 'REVIEW-CITATION-NOT-LINKED' | 'REVIEW-DUPLICATE-SOURCE'
    | 'REVIEW-NO-CITATION' | 'REVIEW-PLACEHOLDER-ID' | 'REVIEW-RECOMMENDATION-MISMATCH' | 'REVIEW-EMPTY-TEXT' | 'REVIEW-PRECHECK-UNADDRESSED'
    | 'REVIEW-DUPLICATE-FINDING' | 'REVIEW-SCHEMA' | 'REVIEW-PROMPT-CUT';
  level: 'hard' | 'soft';
  findingIndex: number | null;
  message: string;
}

export const PLACEHOLDER_ID = 'unknown';
const HARD_WEIGHT = 10;

export function assessReview(review: ReviewShape, trace: TraceIndex, prechecks: Precheck[]): { issues: GateIssue[]; score: number } {
  const issues: GateIssue[] = [];
  const seen = new Set<string>();
  review.findings.forEach((finding, index) => {
    const tag = `Finding #${index + 1}`;
    const unknownSources = finding.citedSourceIds.filter((id) => id !== PLACEHOLDER_ID && !trace.sourceIds.has(id));
    const unknownRecords = finding.affectedRecordIds.filter((id) => id !== PLACEHOLDER_ID && !trace.recordIds.has(id));
    if (unknownSources.length) issues.push({ code: 'REVIEW-UNKNOWN-SOURCE', level: 'hard', findingIndex: index, message: `${tag} cites source IDs that do not exist: ${unknownSources.join(', ')}.` });
    if (unknownRecords.length) issues.push({ code: 'REVIEW-UNKNOWN-RECORD', level: 'hard', findingIndex: index, message: `${tag} names record IDs that do not exist: ${unknownRecords.join(', ')}.` });
    if (new Set(finding.citedSourceIds).size !== finding.citedSourceIds.length) {
      issues.push({ code: 'REVIEW-DUPLICATE-SOURCE', level: 'soft', findingIndex: index, message: `${tag} repeats a source ID.` });
    }
    if ([...finding.citedSourceIds, ...finding.affectedRecordIds].includes(PLACEHOLDER_ID)) {
      issues.push({ code: 'REVIEW-PLACEHOLDER-ID', level: 'soft', findingIndex: index, message: `${tag} uses the placeholder "${PLACEHOLDER_ID}" instead of a real ID.` });
    }
    const cited = finding.citedSourceIds.filter((id) => trace.sourceIds.has(id));
    if (cited.length === 0 && finding.category !== 'ambiguity') {
      issues.push({ code: 'REVIEW-NO-CITATION', level: 'soft', findingIndex: index, message: `${tag} cites no source requirement.` });
    }
    // A cited requirement must be one the affected records trace to, when those records carry traces.
    const linked = finding.affectedRecordIds.filter((id) => trace.recordSources.has(id));
    if (cited.length && linked.length && !['missing_trace', 'unsupported_responsibility'].includes(finding.category)) {
      const reachable = new Set(linked.flatMap((id) => [...trace.recordSources.get(id)!]));
      const stray = cited.filter((id) => !reachable.has(id));
      if (stray.length === cited.length) {
        issues.push({ code: 'REVIEW-CITATION-NOT-LINKED', level: 'hard', findingIndex: index,
          message: `${tag} cites ${stray.join(', ')}, but its records ${linked.join(', ')} trace to ${[...reachable].join(', ')}.` });
      }
    }
    if (!finding.summary.trim() || !finding.rationale.trim() || !finding.suggestedAction.trim()) {
      issues.push({ code: 'REVIEW-EMPTY-TEXT', level: 'soft', findingIndex: index, message: `${tag} has an empty summary, rationale or suggested action.` });
    }
    const key = `${finding.category}|${[...finding.affectedRecordIds].sort().join(',')}|${finding.summary.trim().toLowerCase()}`;
    if (seen.has(key)) issues.push({ code: 'REVIEW-DUPLICATE-FINDING', level: 'soft', findingIndex: index, message: `${tag} duplicates an earlier finding.` });
    seen.add(key);
  });
  if (review.recommendation === 'no_issue_identified' && review.findings.some((f) => f.severity !== 'low')) {
    issues.push({ code: 'REVIEW-RECOMMENDATION-MISMATCH', level: 'soft', findingIndex: null, message: 'Recommendation is "no_issue_identified" but medium/high findings are listed.' });
  }
  if (review.recommendation === 'revision_recommended' && review.findings.length === 0) {
    issues.push({ code: 'REVIEW-RECOMMENDATION-MISMATCH', level: 'soft', findingIndex: null, message: 'Recommendation is "revision_recommended" but no finding supports it.' });
  }
  if (!review.summary.trim()) issues.push({ code: 'REVIEW-EMPTY-TEXT', level: 'soft', findingIndex: null, message: 'The review summary is empty.' });
  const mentioned = new Set(review.findings.flatMap((f) => [...f.affectedRecordIds, ...f.citedSourceIds]));
  const missed = prechecks.filter((check) => !check.recordIds.some((id) => mentioned.has(id)));
  if (missed.length) {
    issues.push({ code: 'REVIEW-PRECHECK-UNADDRESSED', level: 'soft', findingIndex: null,
      message: `Deterministic prechecks not addressed by any finding: ${missed.map((check) => `${check.code}(${check.recordIds.join(',')})`).join('; ')}.` });
  }
  const score = issues.reduce((sum, issue) => sum + (issue.level === 'hard' ? HARD_WEIGHT : 1), 0);
  return { issues, score };
}

/** Drops IDs that do not exist from each finding (record-level repair) and says what was dropped. */
export function repairReview<T extends ReviewShape>(review: T, trace: TraceIndex): { review: T; dropped: { findingIndex: number; sourceIds: string[]; recordIds: string[] }[] } {
  const dropped: { findingIndex: number; sourceIds: string[]; recordIds: string[] }[] = [];
  const findings = review.findings.map((finding, index) => {
    const sourceIds = finding.citedSourceIds.filter((id) => !trace.sourceIds.has(id));
    const recordIds = finding.affectedRecordIds.filter((id) => !trace.recordIds.has(id));
    if (sourceIds.length || recordIds.length) dropped.push({ findingIndex: index, sourceIds, recordIds });
    return {
      ...finding,
      citedSourceIds: [...new Set(finding.citedSourceIds.filter((id) => trace.sourceIds.has(id)))],
      affectedRecordIds: [...new Set(finding.affectedRecordIds.filter((id) => trace.recordIds.has(id)))],
    };
  });
  return { review: { ...review, findings }, dropped };
}
