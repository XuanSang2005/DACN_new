import { PATCH_LISTS, type PatchList } from './contract.js';

// Tolerant fixes applied to one raw record before it is validated. Never
// throws, never mutates; anything it does not understand is passed on for the rules.

const isRecord = (raw: unknown): raw is Record<string, unknown> => typeof raw === 'object' && raw !== null && !Array.isArray(raw);

/** Exact match first, then the first known id equal ignoring case, else the text itself. */
function canonical(text: string, known: readonly string[]): string {
  return known.find((k) => k === text) ?? known.find((k) => k.toLowerCase() === text.toLowerCase()) ?? text;
}

/** Missing/null -> []; one string -> [string]; lists: trim, known spelling, drop empty and repeated strings. Other types pass on. */
function normalizeList(value: unknown, known: readonly string[]): unknown {
  if (value === undefined || value === null) return [];
  const list = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(list)) return value;
  const out: unknown[] = [];
  for (const member of list) {
    if (typeof member !== 'string') {
      out.push(member);
      continue;
    }
    const text = canonical(member.trim(), known);
    if (text !== '' && !out.includes(text)) out.push(text);
  }
  return out;
}

/** Folds case, spaces and hyphens: ' Not-Covered ' -> 'not_covered'. */
const enumValue = (text: string): string => text.trim().toLowerCase().replace(/[\s-]+/g, '_');

export interface KnownIds {
  /** Existing component ids and the new-component keys. */
  componentIds: readonly string[];
  operationIds: readonly string[];
  responsibilityIds: readonly string[];
  relationshipIds: readonly string[];
  requirementIds: readonly string[];
  issueIds: readonly string[];
}

type Kind = 'component' | 'holder' | 'movable' | 'responsibility' | 'relationship' | 'issue';
interface Spec {
  /** Single id fields and the catalog they are spelled against. */
  ids: Partial<Record<string, Kind>>;
  /** Enum fields, their values, and what a value outside them becomes (null: left for the rules). A missing mode is unknown. */
  enums: Partial<Record<string, { values: readonly string[]; fallback: string | null }>>;
  texts: readonly string[];
  requirementLists: boolean;
}

const BASIS = { values: ['explicit', 'inferred', 'unknown'], fallback: 'unknown' };
const MODE = { values: ['sync', 'async', 'unknown'], fallback: 'unknown' };
const SPECS: Record<PatchList, Spec> = {
  newComponents: { ids: { key: 'component' }, enums: { kind: { values: ['component', 'external_system'], fallback: null } }, texts: ['name', 'purpose', 'boundaryRationale', 'reason'], requirementLists: false },
  moves: { ids: { id: 'movable', toComponentId: 'component' }, enums: {}, texts: ['reason'], requirementLists: false },
  mergeResponsibilities: { ids: { responsibilityId: 'responsibility', intoResponsibilityId: 'responsibility' }, enums: {}, texts: ['text'], requirementLists: false },
  addResponsibilities: { ids: { componentId: 'holder' }, enums: { basis: BASIS }, texts: ['text', 'reason'], requirementLists: true },
  updateRationales: { ids: { componentId: 'component' }, enums: {}, texts: ['boundaryRationale', 'reason'], requirementLists: false },
  addRelationships: { ids: { from: 'component', to: 'component' }, enums: { basis: BASIS, mode: MODE }, texts: ['capability', 'rationale'], requirementLists: true },
  dropRelationships: { ids: { relationshipId: 'relationship' }, enums: {}, texts: ['reason'], requirementLists: false },
  declined: { ids: { issueId: 'issue' }, enums: {}, texts: ['reason', 'question'], requirementLists: false },
};

function catalog(kind: Kind, known: KnownIds): readonly string[] {
  if (kind === 'component') return known.componentIds;
  // On a comment of the reviewer a responsibility to say anew (contract.ts buildPatchSchema).
  if (kind === 'holder') return [...known.componentIds, ...known.responsibilityIds];
  if (kind === 'movable') return [...known.operationIds, ...known.responsibilityIds];
  if (kind === 'responsibility') return known.responsibilityIds;
  if (kind === 'relationship') return known.relationshipIds;
  return known.issueIds;
}

/** One change record of the given list. A basis or mode outside the offered values becomes unknown and is marked in `replaced`. */
export function normalizeChange(list: PatchList, raw: unknown, known: KnownIds): unknown {
  if (!isRecord(raw)) return raw;
  const spec = SPECS[list];
  const { replaced: _raw, ...out } = raw;
  const replaced: Record<string, string> = {};
  for (const field of spec.texts) if (typeof out[field] === 'string') out[field] = (out[field] as string).trim();
  for (const [field, kind] of Object.entries(spec.ids)) if (typeof out[field] === 'string') out[field] = canonical((out[field] as string).trim(), catalog(kind!, known));
  // Missing or null: the input did not show whether the caller waits.
  if ('mode' in spec.enums && (out.mode === undefined || out.mode === null)) out.mode = 'unknown';
  for (const [field, rule] of Object.entries(spec.enums)) {
    const value = out[field];
    if (typeof value !== 'string') continue;
    const folded = enumValue(value);
    if (rule!.values.includes(folded)) out[field] = folded;
    else if (rule!.fallback !== null) {
      out[field] = rule!.fallback;
      replaced[field] = value.trim();
    }
  }
  if (spec.requirementLists) out.requirementIds = normalizeList(out.requirementIds, known.requirementIds);
  if (list !== 'declined') out.issueIds = normalizeList(out.issueIds, known.issueIds);
  // A merge without its sentence: missing or null is empty, and rules.ts keeps the original sentences.
  if (list === 'mergeResponsibilities' && (out.text === undefined || out.text === null)) out.text = '';
  // A decline without a question: missing, null or 'null' is the empty string the contract asks for.
  if (list === 'declined' && (out.question === undefined || out.question === null || (typeof out.question === 'string' && out.question.toLowerCase() === 'null'))) out.question = '';
  if (Object.keys(replaced).length > 0) out.replaced = replaced;
  return out;
}

/** Every patch list of the parsed response, each record normalized; a list that is not an array is null. */
export function normalizePatch(data: Record<string, unknown> | undefined, known: KnownIds): Record<PatchList, unknown[] | null> {
  const out = {} as Record<PatchList, unknown[] | null>;
  for (const list of PATCH_LISTS) {
    const value = data?.[list];
    out[list] = Array.isArray(value) ? value.map((record) => normalizeChange(list, record, known)) : null;
  }
  return out;
}

export interface RemapIds {
  targetKeys: readonly string[];
  responsibilityIds: readonly string[];
}

export function normalizeMapping(raw: unknown, known: RemapIds): unknown {
  if (!isRecord(raw)) return raw;
  const { replaced: _raw, ...out } = raw;
  if (typeof out.target === 'string') out.target = canonical(out.target.trim(), known.targetKeys);
  out.primaryResponsibilityIds = normalizeList(out.primaryResponsibilityIds, known.responsibilityIds);
  out.supportingResponsibilityIds = normalizeList(out.supportingResponsibilityIds, known.responsibilityIds);
  if (typeof out.uncovered === 'string') out.uncovered = out.uncovered.trim();
  if (out.uncovered === undefined || out.uncovered === null || out.uncovered === '') out.uncovered = null;
  if (typeof out.status === 'string') {
    const folded = enumValue(out.status);
    if (['covered', 'partial', 'not_covered', 'system_wide'].includes(folded)) out.status = folded;
    else {
      out.replaced = { status: out.status.trim() };
      out.status = 'unknown';
    }
  }
  return out;
}

export function normalizeMappings(data: Record<string, unknown> | undefined, known: RemapIds): unknown[] | null {
  return Array.isArray(data?.mappings) ? data.mappings.map((record) => normalizeMapping(record, known)) : null;
}
