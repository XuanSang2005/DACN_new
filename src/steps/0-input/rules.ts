import type { z } from 'zod';
import type { Finding } from '../../contracts/finding.js';
import { Metric } from '../../contracts/input.js';

// Step 0 is the only step allowed to block: every rule here is `blocking`.
// Cross-field rules read the raw input defensively so they still run when the
// shape check fails elsewhere, and every error is reported in one pass.

export const RULES = {
  /** Wrong type, missing required field, empty string, value outside an enum. */
  SCHEMA: 'STEP0-SCHEMA',
  /** A field that is not part of the input contract. */
  UNKNOWN_FIELD: 'STEP0-UNKNOWN-FIELD',
  /** Same id used more than once across FR, NFR and constraints. */
  DUPLICATE_ID: 'STEP0-DUPLICATE-ID',
  /** Same actor listed more than once. */
  DUPLICATE_ACTOR: 'STEP0-DUPLICATE-ACTOR',
  /** metric_priorities is not a permutation of the four metrics. */
  METRIC_PRIORITIES: 'STEP0-METRIC-PRIORITIES',
  /** A constraint whose priority is present but not `must`. */
  CONSTRAINT_PRIORITY: 'STEP0-CONSTRAINT-PRIORITY',
} as const;

const REQUIREMENT_LISTS = ['functional_requirements', 'non_functional_requirements', 'constraints'] as const;

type Path = readonly PropertyKey[];

// ---------------------------------------------------------------- helpers

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** RFC 6901 JSON pointer; the root is ''. */
export function pointer(path: Path): string {
  return path.map((k) => '/' + String(k).replaceAll('~', '~0').replaceAll('/', '~1')).join('');
}

function label(path: Path): string {
  return path.length === 0 ? 'Input root' : `Field '${pointer(path)}'`;
}

function valueAt(root: unknown, path: Path): unknown {
  let current: unknown = root;
  for (const key of path) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<PropertyKey, unknown>)[key];
  }
  return current;
}

function isPresent(root: unknown, path: Path): boolean {
  if (path.length === 0) return true;
  const parent = valueAt(root, path.slice(0, -1));
  return parent !== null && typeof parent === 'object' && Object.hasOwn(parent, path[path.length - 1]!);
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'object') return 'an object';
  return `${typeof value} ${String(value)}`;
}

/** The id of the requirement/constraint a path points into, if it has a string id. */
function recordIdAt(root: unknown, path: Path): string | undefined {
  const [list, index] = path;
  if (!REQUIREMENT_LISTS.includes(list as (typeof REQUIREMENT_LISTS)[number]) || typeof index !== 'number') {
    return undefined;
  }
  const id = valueAt(root, [list!, index, 'id']);
  return typeof id === 'string' ? id : undefined;
}

function finding(raw: unknown, ruleId: string, path: Path, message: string): Finding {
  const recordId = recordIdAt(raw, path);
  return {
    ruleId,
    severity: 'blocking',
    path: pointer(path),
    message,
    ...(recordId === undefined ? {} : { recordId }),
  };
}

// ---------------------------------------------------- Zod issue → Finding

function isConstraintPriority(path: Path): boolean {
  return path.length === 3 && path[0] === 'constraints' && typeof path[1] === 'number' && path[2] === 'priority';
}

function schemaMessage(issue: z.core.$ZodIssue, raw: unknown): string {
  const path = issue.path;
  const actual = valueAt(raw, path);
  switch (issue.code) {
    case 'invalid_type':
      if (!isPresent(raw, path)) return `${label(path)} is required but missing.`;
      return `${label(path)} must be of type ${issue.expected}, got ${describe(actual)}.`;
    case 'too_small':
      return `${label(path)} must contain at least ${String(issue.minimum)} item(s).`;
    case 'invalid_value': {
      const allowed = `must be one of ${issue.values.map((v) => JSON.stringify(v)).join(', ')}`;
      if (!isPresent(raw, path)) return `${label(path)} is required but missing; it ${allowed}.`;
      return `${label(path)} ${allowed}, got ${describe(actual)}.`;
    }
    case 'invalid_format':
      return `${label(path)} ${issue.message}, got ${describe(actual)}.`;
    default:
      return `${label(path)} is invalid: ${issue.message}.`;
  }
}

/** Converts Zod issues into findings whose path points at the offending field. */
export function issuesToFindings(issues: readonly z.core.$ZodIssue[], raw: unknown): Finding[] {
  const findings: Finding[] = [];
  for (const issue of issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        const path = [...issue.path, key];
        findings.push(
          finding(raw, RULES.UNKNOWN_FIELD, path, `${label(path)} is not part of the input contract.`),
        );
      }
    } else if (isConstraintPriority(issue.path) && isPresent(raw, issue.path)) {
      findings.push(
        finding(
          raw,
          RULES.CONSTRAINT_PRIORITY,
          issue.path,
          `${label(issue.path)} must be "must" because constraints are mandatory, got ${describe(valueAt(raw, issue.path))}.`,
        ),
      );
    } else {
      findings.push(finding(raw, RULES.SCHEMA, issue.path, schemaMessage(issue, raw)));
    }
  }
  return findings;
}

// ------------------------------------------------------- cross-field rules

/** Ids must be unique across FR, NFR and constraints; compared exactly, no trimming. */
export function checkDuplicateIds(raw: unknown): Finding[] {
  if (!isRecord(raw)) return [];
  const seen = new Map<string, Path[]>();
  for (const list of REQUIREMENT_LISTS) {
    const items = raw[list];
    if (!Array.isArray(items)) continue;
    items.forEach((item, index) => {
      if (isRecord(item) && typeof item.id === 'string') {
        const paths = seen.get(item.id) ?? [];
        paths.push([list, index, 'id']);
        seen.set(item.id, paths);
      }
    });
  }
  const findings: Finding[] = [];
  for (const [id, paths] of seen) {
    if (paths.length < 2) continue;
    const where = paths.map(pointer);
    const listed = `${where.slice(0, -1).join(', ')} and ${where[where.length - 1]}`;
    findings.push({
      ...finding(raw, RULES.DUPLICATE_ID, paths[paths.length - 1]!, ''),
      message: `Id ${JSON.stringify(id)} is used at ${listed} but must be unique across functional_requirements, non_functional_requirements and constraints.`,
      recordId: id,
    });
  }
  return findings;
}

/** Actors must be unique; compared exactly, no case folding. */
export function checkDuplicateActors(raw: unknown): Finding[] {
  if (!isRecord(raw) || !Array.isArray(raw.actors)) return [];
  const firstIndex = new Map<string, number>();
  const findings: Finding[] = [];
  raw.actors.forEach((actor, index) => {
    if (typeof actor !== 'string') return;
    const first = firstIndex.get(actor);
    if (first === undefined) {
      firstIndex.set(actor, index);
      return;
    }
    const path = ['actors', index];
    findings.push(
      finding(raw, RULES.DUPLICATE_ACTOR, path, `${label(path)} repeats actor ${JSON.stringify(actor)} already listed at ${pointer(['actors', first])}.`),
    );
  });
  return findings;
}

/**
 * metric_priorities must list each of the four metrics exactly once.
 * When an element is not a known metric, the schema finding at that element
 * already explains the gap, so only repeats are reported here.
 */
export function checkMetricPriorities(raw: unknown): Finding[] {
  const path = ['design_preferences', 'metric_priorities'];
  const metrics = valueAt(raw, path);
  if (!Array.isArray(metrics)) return [];
  const count = (m: string) => metrics.filter((x) => x === m).length;
  const allKnown = metrics.every((x) => (Metric.options as readonly unknown[]).includes(x));
  const missing = allKnown ? Metric.options.filter((m) => count(m) === 0) : [];
  const repeated = Metric.options.filter((m) => count(m) > 1);
  if (missing.length === 0 && repeated.length === 0) return [];
  const problems = [
    ...(missing.length ? [`missing: ${missing.join(', ')}`] : []),
    ...(repeated.length ? [`repeated: ${repeated.join(', ')}`] : []),
  ];
  return [
    finding(
      raw,
      RULES.METRIC_PRIORITIES,
      path,
      `${label(path)} must list each of ${Metric.options.join(', ')} exactly once (${problems.join('; ')}).`,
    ),
  ];
}

export function checkCrossField(raw: unknown): Finding[] {
  return [...checkDuplicateActors(raw), ...checkDuplicateIds(raw), ...checkMetricPriorities(raw)];
}
