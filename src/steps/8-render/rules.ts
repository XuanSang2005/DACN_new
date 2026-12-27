import type { z } from 'zod';
import type { Finding, Severity } from '../../contracts/finding.js';
import { Component, type ComponentModel, Relationship } from '../../contracts/model.js';

// Step 8 validates per record: a bad component or relationship is dropped with
// a finding and the rest is still drawn. Only "nothing to draw" and a failed
// PlantUML run block.

export const RULES = {
  /** A record (or the model root) does not match contracts/model.ts. Record dropped. */
  SCHEMA: 'STEP8-SCHEMA',
  /** Component or relationship id already used by an earlier record. Later one dropped. */
  DUPLICATE_ID: 'STEP8-DUPLICATE-ID',
  /** Relationship from/to is not a component that is drawn. Relationship dropped. */
  DANGLING_REF: 'STEP8-DANGLING-REF',
  /** Relationship from = to. Relationship dropped. */
  SELF_RELATION: 'STEP8-SELF-RELATION',
  /** Component with no drawn relationship. Still drawn. */
  ISOLATED_COMPONENT: 'STEP8-ISOLATED-COMPONENT',
  /** No valid component left. Blocks: nothing is rendered. */
  NO_COMPONENTS: 'STEP8-NO-COMPONENTS',
  /** PlantUML did not produce an SVG. Blocks. */
  RENDER_FAILED: 'STEP8-RENDER-FAILED',
  /** The SVG does not show the boxes, marks, lines or numbers generate() declared. */
  RENDER_MISMATCH: 'STEP8-RENDER-MISMATCH',
  /** Graphviz is not installed: drawn with smetana (curved arrows, no ball-and-socket). */
  LAYOUT_FALLBACK: 'STEP8-LAYOUT-FALLBACK',
} as const;

export interface Displayed {
  componentIds: string[];
  /** Relationships drawn as arrows. */
  relationshipIds: string[];
  /** Relationships into a shared component: listed in the table and counted in its «N not drawn», no arrow. */
  foldedRelationshipIds: string[];
}

/** What the SVG has to show: each box by its alias with its marks, each line by the boxes it joins and, on a compact diagram, its label. */
export interface Drawing {
  boxes: { id: string; alias: string; marks: string[] }[];
  /** `label` is null when the line carries its capability: free text, not compared. */
  lines: { id: string; from: string; to: string; label: string | null }[];
}

type Path = readonly PropertyKey[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** RFC 6901 JSON pointer; the root is ''. */
function pointer(path: Path): string {
  return path.map((k) => '/' + String(k).replaceAll('~', '~0').replaceAll('/', '~1')).join('');
}

function label(path: Path): string {
  return path.length === 0 ? 'Model root' : `Field '${pointer(path)}'`;
}

function finding(ruleId: string, severity: Severity, path: Path, message: string, record?: unknown): Finding {
  const id = isRecord(record) && typeof record.id === 'string' ? record.id : undefined;
  return { ruleId, severity, path: pointer(path), message, ...(id === undefined ? {} : { recordId: id }) };
}

function isPresent(root: unknown, path: Path): boolean {
  let current: unknown = root;
  for (const key of path) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, key)) return false;
    current = (current as Record<PropertyKey, unknown>)[key];
  }
  return true;
}

/** One finding per Zod issue, with the path pointing at the offending field of the record. */
function schemaFindings(issues: readonly z.core.$ZodIssue[], base: Path, record: unknown): Finding[] {
  const findings: Finding[] = [];
  for (const issue of issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        const path = [...base, ...issue.path, key];
        findings.push(
          finding(RULES.SCHEMA, 'warning', path, `${label(path)} is not part of the component model contract.`, record),
        );
      }
      continue;
    }
    const path = [...base, ...issue.path];
    const message =
      issue.code === 'invalid_type' && !isPresent(record, issue.path)
        ? `${label(path)} is required but missing.`
        : `${label(path)} is invalid: ${issue.message.replace(/\.$/, '')}.`;
    findings.push(finding(RULES.SCHEMA, 'warning', path, message, record));
  }
  return findings;
}

function recordList(raw: Record<string, unknown>, key: 'components' | 'relationships', findings: Finding[]): unknown[] {
  const value = raw[key];
  if (Array.isArray(value)) return value;
  const reason = Object.hasOwn(raw, key) ? 'must be an array' : 'is required but missing';
  findings.push(finding(RULES.SCHEMA, 'warning', [key], `${label([key])} ${reason}.`));
  return [];
}

/**
 * Checks a raw model record by record and returns the records that can be drawn,
 * in model order, as fresh parsed copies. Never mutates `raw`, never throws.
 */
export function checkModel(raw: unknown): { model: ComponentModel; findings: Finding[] } {
  const findings: Finding[] = [];
  const model: ComponentModel = { components: [], relationships: [] };

  if (!isRecord(raw)) {
    findings.push(finding(RULES.SCHEMA, 'warning', [], 'Model root must be an object with components and relationships.'));
    findings.push(noComponents());
    return { model, findings };
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'components' && key !== 'relationships') {
      findings.push(finding(RULES.SCHEMA, 'warning', [key], `${label([key])} is not part of the component model contract.`));
    }
  }

  const componentIndex = new Map<string, number>();
  recordList(raw, 'components', findings).forEach((record, index) => {
    const base = ['components', index];
    const parsed = Component.safeParse(record);
    if (!parsed.success) {
      findings.push(...schemaFindings(parsed.error.issues, base, record));
      return;
    }
    if (componentIndex.has(parsed.data.id)) {
      const first = pointer(['components', componentIndex.get(parsed.data.id)!]);
      findings.push(
        finding(RULES.DUPLICATE_ID, 'warning', [...base, 'id'], `${label([...base, 'id'])} repeats component id ${JSON.stringify(parsed.data.id)} already used at ${first}; the later component is not drawn.`, record),
      );
      return;
    }
    componentIndex.set(parsed.data.id, index);
    model.components.push(parsed.data);
  });

  const relationshipIndex = new Map<string, number>();
  recordList(raw, 'relationships', findings).forEach((record, index) => {
    const base = ['relationships', index];
    const parsed = Relationship.safeParse(record);
    if (!parsed.success) {
      findings.push(...schemaFindings(parsed.error.issues, base, record));
      return;
    }
    const rel = parsed.data;
    if (relationshipIndex.has(rel.id)) {
      const first = pointer(['relationships', relationshipIndex.get(rel.id)!]);
      findings.push(
        finding(RULES.DUPLICATE_ID, 'warning', [...base, 'id'], `${label([...base, 'id'])} repeats relationship id ${JSON.stringify(rel.id)} already used at ${first}; the later relationship is not drawn.`, record),
      );
      return;
    }
    relationshipIndex.set(rel.id, index);
    if (rel.from === rel.to) {
      findings.push(
        finding(RULES.SELF_RELATION, 'warning', base, `${label(base)} has from and to both set to ${JSON.stringify(rel.from)}; the relationship is not drawn.`, record),
      );
      return;
    }
    const dangling = (['from', 'to'] as const).filter((end) => !componentIndex.has(rel[end]));
    for (const end of dangling) {
      findings.push(
        finding(RULES.DANGLING_REF, 'warning', [...base, end], `${label([...base, end])} refers to ${JSON.stringify(rel[end])}, which is not a drawn component; the relationship is not drawn.`, record),
      );
    }
    if (dangling.length === 0) model.relationships.push(rel);
  });

  if (model.components.length === 0) {
    findings.push(noComponents());
    return { model, findings };
  }

  const connected = new Set(model.relationships.flatMap((rel) => [rel.from, rel.to]));
  for (const component of model.components) {
    if (connected.has(component.id)) continue;
    const base = ['components', componentIndex.get(component.id)!];
    findings.push(
      finding(RULES.ISOLATED_COMPONENT, 'info', base, `${label(base)} (${JSON.stringify(component.name)}) has no drawn relationship.`, component),
    );
  }
  return { model, findings };
}

function noComponents(): Finding {
  return finding(RULES.NO_COMPONENTS, 'blocking', ['components'], `Field '/components' has no valid component, so there is nothing to render.`);
}

export function renderFailed(message: string): Finding {
  return finding(RULES.RENDER_FAILED, 'blocking', [], message);
}

/**
 * Compares the SVG with what generate() declared: every box with its marks, every line between its two boxes with its
 * number and mode. PlantUML 1.2026.10 draws a component as a `class="entity"` group whose data-qualified-name ends with
 * our alias, and a relationship as a `class="link"` group that names the two entities it joins. The web viewer finds
 * the line of a dependency by the same attributes (web/src/records/diagram/diagram-svg.ts).
 */
export function checkRendered(svg: string, drawing: Drawing): Finding[] {
  const alias = new Map<string | undefined, string>();
  const texts = new Map<string, string[]>();
  const links: { from?: string; to?: string; label: string }[] = [];
  for (const [, tag, kind, body] of svg.matchAll(/<g\b([^>]*\bclass="(entity|link)"[^>]*)>(.*?)<\/g>/gs)) {
    const attribute = (name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag!)?.[1];
    const text = [...body!.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!);
    if (kind === 'link') {
      links.push({ from: attribute('data-entity-1'), to: attribute('data-entity-2'), label: text.join(' ') });
      continue;
    }
    const n = /(?:^|\.)(n\d+)$/.exec(attribute('data-qualified-name') ?? '')?.[1];
    if (n === undefined) continue;
    alias.set(attribute('id'), n);
    texts.set(n, text);
  }

  const { boxes, lines } = drawing;
  const count = links.length;
  const wrongBoxes = boxes.filter((b) => !texts.has(b.alias) || b.marks.some((m) => !texts.get(b.alias)!.includes(`«${m}»`)));
  const wrongLines = lines.filter((line) => {
    const at = links.findIndex((l) => alias.get(l.from) === line.from && alias.get(l.to) === line.to && (line.label ?? l.label) === l.label);
    if (at !== -1) links.splice(at, 1);
    return at === -1;
  });
  if (wrongBoxes.length === 0 && wrongLines.length === 0 && links.length === 0) return [];
  const not = [...wrongBoxes, ...wrongLines].map((x) => x.id).join(', ') || 'none';
  return [
    finding(
      RULES.RENDER_MISMATCH,
      'warning',
      [],
      `The SVG shows ${boxes.length - wrongBoxes.length} of ${boxes.length} components and ${lines.length - wrongLines.length} of ${lines.length} relationships as the PlantUML source declares them (not: ${not}); it has ${count} lines.`,
    ),
  ];
}

export function layoutFallback(): Finding {
  return finding(
    RULES.LAYOUT_FALLBACK,
    'info',
    [],
    'Graphviz (dot) was not found, so the diagram uses the smetana layout: curved arrows instead of orthogonal lines and ball-and-socket connectors. Install Graphviz (README) for the UML 2 style.',
  );
}
