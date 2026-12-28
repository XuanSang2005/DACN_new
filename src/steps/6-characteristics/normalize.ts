// Tolerant fixes applied to one raw record before it is validated. Never
// throws, never mutates; anything it does not understand is passed on for the rules.

import { QualityKind } from '../../contracts/characteristics.js';
import { NO_ID } from './contract.js';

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

/** Folds case, spaces and hyphens: ' Data-Integrity ' -> 'data_integrity'. */
const enumValue = (text: string): string => text.trim().toLowerCase().replace(/[\s-]+/g, '_');

/** Shallow copy without a raw `replaced` key (the key belongs to this module) and with string fields trimmed. */
function copy(raw: Record<string, unknown>, strings: readonly string[]): Record<string, unknown> {
  const { replaced: _raw, ...out } = raw;
  for (const field of strings) if (typeof out[field] === 'string') out[field] = (out[field] as string).trim();
  return out;
}

/** Missing, null, '' and the string 'null' -> null. */
function nullable(out: Record<string, unknown>, field: string): void {
  const value = out[field];
  if (value === undefined || value === null || value === '' || (typeof value === 'string' && value.toLowerCase() === 'null')) out[field] = null;
}

/** The qualities the LLM is offered: the contract's, without `unknown`. */
const QUALITIES: readonly string[] = QualityKind.options.filter((quality) => quality !== 'unknown');

export interface CharacteristicIds {
  requirementIds: readonly string[];
  operationIds: readonly string[];
}

export function normalizeCharacteristic(raw: unknown, known: CharacteristicIds): unknown {
  if (!isRecord(raw)) return raw;
  const out = copy(raw, ['name', 'goal', 'conditions', 'effect', 'verification', 'question']);
  out.requirementIds = normalizeList(out.requirementIds, known.requirementIds);
  out.operationIds = normalizeList(out.operationIds, known.operationIds);
  for (const field of ['conditions', 'verification', 'question']) nullable(out, field);
  if (typeof out.architectural === 'string') {
    const text = out.architectural.trim().toLowerCase();
    if (text === 'true' || text === 'false') out.architectural = text === 'true';
  }
  if (typeof out.quality === 'string') {
    const folded = enumValue(out.quality);
    if (QUALITIES.includes(folded)) {
      out.quality = folded;
    } else {
      out.replaced = { quality: out.quality.trim() };
      out.quality = 'unknown';
    }
  }
  return out;
}

export interface ProposalIds {
  componentIds: readonly string[];
  operationIds: readonly string[];
  characteristicIds: readonly string[];
}

export function normalizeProposal(raw: unknown, known: ProposalIds): unknown {
  if (!isRecord(raw)) return raw;
  const out = copy(raw, ['reason', 'benefit']);
  if (typeof out.componentId === 'string') out.componentId = canonical(out.componentId.trim(), known.componentIds);
  nullable(out, 'targetComponentId');
  if (typeof out.targetComponentId === 'string' && out.targetComponentId.trim().toLowerCase() === NO_ID) out.targetComponentId = null;
  if (typeof out.targetComponentId === 'string') out.targetComponentId = canonical(out.targetComponentId.trim(), known.componentIds);
  out.operationIds = normalizeList(out.operationIds, known.operationIds);
  out.characteristicIds = normalizeList(out.characteristicIds, known.characteristicIds);
  out.tradeoffs = normalizeList(out.tradeoffs, []);
  out.assumptions = normalizeList(out.assumptions, []);
  return out;
}

const listOf = (data: Record<string, unknown> | undefined, field: string, each: (record: unknown) => unknown): unknown[] | null => {
  const value = data?.[field];
  return Array.isArray(value) ? value.map(each) : null;
};

export const normalizeCharacteristics = (data: Record<string, unknown> | undefined, known: CharacteristicIds) =>
  listOf(data, 'characteristics', (r) => normalizeCharacteristic(r, known));

export const normalizeProposals = (data: Record<string, unknown> | undefined, known: ProposalIds) => listOf(data, 'proposals', (r) => normalizeProposal(r, known));
