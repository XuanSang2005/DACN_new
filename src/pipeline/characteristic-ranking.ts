import type { SystemInput } from '../contracts/input.js';
import { ISO_OF_QUALITY } from './quantum-proposal.js';
import { list, strings } from './revision-artefacts.js';

// At handoff (stage 4.5): which architecture characteristics drive this system, ranked from the requirements so the
// ranking can be cited as the basis for the quantum decisions. Deterministic, from records only: the BA's input and
// step 6's characteristic records. Only BA-written text counts as evidence (priority, the requirement text and its
// acceptance criteria); text step 6's LLM wrote (goal, verification) is not, since it can invent targets.
//
// A quality that affects structure is ranked on the records that do: what a record without an effect cites (a memory
// limit that moves no boundary) gives it no priority, source or component, and is named in a flag when nothing else
// states the quality. Order, most important first, each key breaking the previous key's ties:
//   1. priority: the highest BA priority among the sources (must > should > could > not given > no source). A source
//      is an NFR or a constraint, as in key 3: a functional requirement step 6 cites gives no priority, so a
//      characteristic that only functional requirements mention ranks after every one that has a source
//   2. architectural: how many of its records step 6 marked as affecting boundaries, dependencies or coordination
//   3. sources: distinct requirements (NFR or constraint) that state it
//   4. measurable: sources whose text or acceptance criteria carry a number
//   5. breadth: distinct components it applies to
// Then S19 (keep the driving list short): the first 3 characteristics that affect structure drive, the next 2 are
// secondary, the rest are beyond the short list; one that affects no structure is implicit, whatever its rank.

const PRIORITY = { must: 3, should: 2, could: 1 } as const;
/** Priority key of a characteristic no NFR or constraint states: below a source whose priority is not given (0). */
const NO_SOURCE = -1;
const DRIVING = 3;
const SECONDARY = 2;

export interface CharacteristicRecordLike {
  id: string; quality: string; name: string; sourceRequirementIds: string[]; componentIds: string[];
  priority: 'must' | 'should' | 'could' | null; architectural: boolean;
}

export interface RankedCharacteristic {
  rank: number; quality: string; iso: string | null; role: 'driving' | 'secondary' | 'beyond' | 'implicit';
  priority: 'must' | 'should' | 'could' | null; architectural: number; records: number; sources: string[];
  measurable: string[]; components: string[]; characteristicIds: string[]; names: string[]; tiedWithNext: boolean; flags: string[];
}

const HAS_NUMBER = /\d/;

export function rankCharacteristics(input: SystemInput, records: CharacteristicRecordLike[]): RankedCharacteristic[] {
  const sources = new Map<string, { text: string; criteria: string[]; priority: 'must' | 'should' | 'could' | null; kind: 'NFR' | 'CON' | 'FR' }>();
  for (const item of input.non_functional_requirements) sources.set(item.id, { text: item.text, criteria: item.acceptance_criteria, priority: item.priority, kind: 'NFR' });
  for (const item of input.constraints) sources.set(item.id, { text: item.text, criteria: item.acceptance_criteria, priority: 'must', kind: 'CON' });
  for (const item of input.functional_requirements) sources.set(item.id, { text: item.text, criteria: item.acceptance_criteria, priority: item.priority, kind: 'FR' });

  const groups = new Map<string, CharacteristicRecordLike[]>();
  for (const record of records) groups.set(record.quality, [...groups.get(record.quality) ?? [], record]);
  /** The non-functional requirements and constraints the records cite; a functional requirement is no source of a quality. */
  const statedBy = (items: readonly CharacteristicRecordLike[]) =>
    [...new Set(items.flatMap((item) => item.sourceRequirementIds))].filter((id) => sources.has(id) && sources.get(id)!.kind !== 'FR');
  const rows = [...groups].map(([quality, items]) => {
    const structural = items.filter((item) => item.architectural);
    const evidence = structural.length ? structural : items;
    const quality_sources = statedBy(evidence);
    const best = Math.max(0, ...quality_sources.map((id) => PRIORITY[sources.get(id)!.priority ?? 'x' as never] ?? 0));
    const flags: string[] = [];
    if (!quality_sources.length) {
      const others = statedBy(items);
      flags.push(others.length
        ? `Only functional requirements state a need that affects structure; what ${others.join(', ')} state${others.length === 1 ? 's' : ''} does not affect it.`
        : 'No NFR or constraint states it; only functional requirements.');
    }
    if (quality === 'other' || quality === 'unknown') flags.push('Step 6 could not name the quality.');
    const dropped = items.flatMap((item) => item.sourceRequirementIds).filter((id) => !sources.has(id));
    if (dropped.length) flags.push(`Cites requirements that do not exist: ${[...new Set(dropped)].join(', ')}.`);
    return {
      quality, iso: ISO_OF_QUALITY[quality] ?? null, priority: (Object.keys(PRIORITY) as (keyof typeof PRIORITY)[]).find((key) => PRIORITY[key] === best) ?? null,
      architectural: structural.length, records: items.length, sources: quality_sources,
      measurable: quality_sources.filter((id) => { const s = sources.get(id)!; return HAS_NUMBER.test(s.text) || s.criteria.some((c) => HAS_NUMBER.test(c)); }),
      components: [...new Set(evidence.flatMap((item) => item.componentIds))].sort(), characteristicIds: items.map((item) => item.id),
      names: items.map((item) => item.name), flags,
    };
  });
  const key = (row: typeof rows[number]) => [row.sources.length ? PRIORITY[row.priority ?? 'x' as never] ?? 0 : NO_SOURCE, row.architectural, row.sources.length, row.measurable.length, row.components.length];
  const compare = (a: typeof rows[number], b: typeof rows[number]) => {
    const [ka, kb] = [key(a), key(b)];
    for (let i = 0; i < ka.length; i += 1) if (ka[i] !== kb[i]) return kb[i]! - ka[i]!;
    return 0;
  };
  rows.sort((a, b) => compare(a, b) || a.quality.localeCompare(b.quality));
  let structural = 0;
  return rows.map((row, i) => {
    const role = row.architectural === 0 ? 'implicit' : structural < DRIVING ? 'driving' : structural < DRIVING + SECONDARY ? 'secondary' : 'beyond';
    if (row.architectural > 0) structural += 1;
    const flags = [...row.flags];
    if (row.architectural === 0) flags.push('Step 6 found no effect on boundaries, dependencies or coordination: implicit, not a driver.');
    if (role === 'beyond') flags.push('Ranked below the first five structural characteristics (S19): check whether it really drives the design.');
    const next = rows[i + 1];
    return { rank: i + 1, ...row, role, flags, tiedWithNext: Boolean(next && compare(row, next) === 0) };
  });
}

/** Step 6 records (any revision artefact shape) → the fields the ranking reads; malformed fields become empty. */
export function rankingRecords(characteristics: Record<string, unknown>): CharacteristicRecordLike[] {
  return list(characteristics.characteristics).map((c) => ({
    id: String(c.id), quality: typeof c.quality === 'string' ? c.quality : 'unknown', name: String(c.name ?? c.id),
    sourceRequirementIds: strings(c.sourceRequirementIds), componentIds: strings(c.componentIds),
    priority: c.priority === 'must' || c.priority === 'should' || c.priority === 'could' ? c.priority : null,
    architectural: c.architectural === true,
  }));
}
