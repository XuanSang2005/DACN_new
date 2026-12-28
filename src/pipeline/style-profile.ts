import type { RunHandle } from '../store/run-store.js';
import { type ConfirmedQuantum, confirmedQuantum, QuantumRefused } from './quantum-run.js';
import { list, object, operationHolders, revisionCharacteristics, revisionComponents, strings } from './revision-artefacts.js';

// Stage 4.5 → 4.6: the quantum profile the style stage reads (steps/12-style/contract.ts StyleInput), built from
// a run and its quantum groups (ADR 0005, ADR 0006). Code only, no LLM:
// - quanta: the selection the reviewer confirmed in stage 4.5 (11-quantum/rev-<n>/selection.json), only while its
//   recheck is CURRENT; or groups given by hand. An external system is in no quantum either way;
// - characteristics: with a 4.5 selection, the qualities of the labels the selection's round applies, on the components
//   the reviewer left them on (ADR 0009); by hand, where no label was reviewed, the qualities of step 6's architectural
//   needs on the model's revision, one on the whole system (no component) for every quantum. Weights w_q,c: report 4.5
//   step 7 (reviewed weights) is not implemented in stage 4.5 yet, so every quantum gets equal weights 1/|S_q| until it
//   is; a note says so (decision of 2026-12-06);
// - edges: with a 4.5 selection, the edges of the selection round's reviewed problem with the reviewed mode; by
//   hand, every relationship of the model with its mode; each between the quanta of its two ends;
// - stores: with a 4.5 selection, the reviewed stores (KEEP_SHARED when the reviewer confirmed it, else SPLITTABLE
//   for `splittable` data and UNKNOWN otherwise); by hand, every step 2 data item with its policy; each on the
//   quanta whose components read or write it.
// What cannot be placed is left out and named in `notes`, as is the equal-weight placeholder; nothing else is assumed.

export class StyleProfileRefused extends Error {}

export interface StyleProfile {
  /** Raw StyleInput; recommendStyles validates it. */
  input: Record<string, unknown>;
  /** Where the quanta came from: the confirmed stage 4.5 selection, or groups given by hand. */
  groupsFrom: 'stage_4_5' | 'given';
  /** The component ids of Q1..Qk as used, after what was left out. */
  groups: string[][];
  /** The digest of the reviewed 4.5 problem the profile was built from; absent for groups given by hand. */
  inputDigest?: string;
  /** Everything left out or assumed, one sentence each. */
  notes: string[];
}

const MODE: Record<string, string> = { sync: 'SYNC', async: 'ASYNC' };
const POLICY: Record<string, string> = { keep_shared: 'KEEP_SHARED', splittable: 'SPLITTABLE' };

/** The confirmed stage 4.5 selection of the revision, or a refusal that says why there is none. */
async function confirmed(run: RunHandle, revision: number): Promise<ConfirmedQuantum> {
  try {
    return await confirmedQuantum(run, revision);
  } catch (error) {
    if (error instanceof QuantumRefused) throw new StyleProfileRefused(error.message);
    throw error;
  }
}

/** A quality need that may count for a quantum: a label of the reviewed round, or an architectural need of step 6. */
interface Need { id: string; name: string; quality: string; componentIds: string[] }
const told = (n: Need): string => `${n.id} ${n.name} (${n.quality})`;
/** Step 6 could not name the quality, so there is nothing a source could rate. */
const UNNAMED: ReadonlySet<string> = new Set(['other', 'unknown']);

/** What the reviewed round applies, on the components the reviewer left it on; a deferred label is named and left out. */
function appliedLabels(reviewed: ConfirmedQuantum, notes: string[]): Need[] {
  return reviewed.state.labels.flatMap((l) => {
    const need: Need = { id: l.characteristicId, name: l.name, quality: l.quality, componentIds: l.componentIds };
    if (l.apply) return [need];
    notes.push(`${told(need)} is deferred in stage 4.5; left out.`);
    return [];
  });
}

/** Step 6's architectural needs, for groups given by hand. */
const architecturalNeeds = (characteristics: Record<string, any>): Need[] =>
  list(characteristics.characteristics).filter((c) => c.architectural === true).map((c) => ({
    id: String(c.id), name: String(c.name ?? c.id), quality: typeof c.quality === 'string' ? c.quality : 'unknown', componentIds: strings(c.componentIds),
  }));

type Edge = { from: string; to: string; mode: string };
type Store = { id: string; policy: string; quanta: string[] };

/** Edges and stores of the selection round's reviewed problem. */
function fromStage45(reviewed: ConfirmedQuantum, quantumOf: Map<string, string>, notes: string[]): { edges: Edge[]; stores: Store[] } {
  const edges = reviewed.problem.edges.flatMap((e) => {
    const from = quantumOf.get(e.source);
    const to = quantumOf.get(e.target);
    return from && to ? [{ from, to, mode: e.mode }] : [];
  });
  const dataPolicy = new Map(reviewed.state.stores.map((s) => [s.id, s.dacnPolicy]));
  const stores = reviewed.problem.stores.flatMap((s) => {
    const on = [...new Set(s.members.map((c) => quantumOf.get(c)).filter((q): q is string => q !== undefined))].sort();
    if (!on.length) {
      notes.push(`Store ${s.id} ${s.name} is on no quantum; left out.`);
      return [];
    }
    const policy = s.policy === 'KEEP_SHARED' ? 'KEEP_SHARED' : dataPolicy.get(s.id) === 'splittable' ? 'SPLITTABLE' : 'UNKNOWN';
    return [{ id: s.id, policy, quanta: on }];
  });
  return { edges, stores };
}

/** Edges and stores of the model and step 2, for groups given by hand. */
async function fromModel(run: RunHandle, revision: number, model: Record<string, any>, quantumOf: Map<string, string>, notes: string[]) {
  const edges = list(model.relationships).flatMap((r) => {
    const from = quantumOf.get(r.from);
    const to = quantumOf.get(r.to);
    return from && to ? [{ from, to, mode: MODE[r.mode] ?? 'UNKNOWN' }] : [];
  });
  const [workflows, components] = await Promise.all([run.json('2-workflows/output.json'), revisionComponents(run, revision)]);
  const holder = operationHolders(components);
  const stores = list(object(workflows).data).flatMap((d) => {
    const ops = [...strings(d.readBy), ...strings(d.writtenBy)];
    const on = [...new Set(ops.map((op) => quantumOf.get(holder.get(op) ?? '')).filter((q): q is string => q !== undefined))].sort();
    if (on.length === 0) {
      notes.push(`Data ${d.id} ${d.name ?? ''} is used by no operation of a quantum; left out.`.replace('  ', ' '));
      return [];
    }
    return [{ id: String(d.id), policy: POLICY[d.policy] ?? 'UNKNOWN', quanta: on }];
  });
  return { edges, stores };
}

export async function styleProfile(run: RunHandle, given?: string[][]): Promise<StyleProfile> {
  const model = object(await run.json('model.json'));
  if (typeof model.revision !== 'number') throw new StyleProfileRefused('The run has no component model; finish the pipeline first.');
  const revision = model.revision;
  const reviewed = given ? null : await confirmed(run, revision);
  const groups = given ?? reviewed!.selection.groups;
  const input = await run.json('0-input/output.json');
  const notes: string[] = [];
  const names = new Map(list(model.components).map((c) => [String(c.id), String(c.name ?? c.id)]));
  const external = list(model.components).filter((c) => c.kind === 'external_system').map((c) => String(c.id));

  // Quanta: Q1..Qk in the order of the groups; a component belongs to the first group that names it. Stage 4.5 groups
  // only the system's own components, and so do groups given by hand: a group left without one is no quantum.
  if (given && external.length > 0) {
    const [are, their] = external.length === 1 ? ['is an external system', 'its'] : ['are external systems', 'their'];
    notes.push(`${external.map((id) => `${id} ${names.get(id)}`).join(', ')} ${are}, never part of a quantum; left out with ${their} relationships.`);
  }
  const quantumOf = new Map<string, string>();
  const members: string[][] = [];
  for (const group of groups) {
    const id = `Q${members.length + 1}`;
    const kept: string[] = [];
    for (const c of group) {
      if (external.includes(c)) continue;
      if (!names.has(c)) notes.push(`${id}: ${c} is not a component of revision ${revision}; left out.`);
      else if (quantumOf.has(c)) notes.push(`${id}: ${c} is already in ${quantumOf.get(c)}; left out here.`);
      else { quantumOf.set(c, id); kept.push(c); }
    }
    if (kept.length > 0) members.push(kept);
  }
  if (members.length === 0) throw new StyleProfileRefused('The groups hold no component of the system, so there is no quantum to find a style for.');
  for (const id of names.keys()) {
    if (!quantumOf.has(id) && !external.includes(id)) notes.push(`${id} ${names.get(id)} is in no quantum; its relationships and data are left out.`);
  }

  // Characteristics: the qualities on each quantum, with equal weights (placeholder for the reviewed weights of
  // report 4.5 step 7).
  const all = reviewed ? appliedLabels(reviewed, notes) : architecturalNeeds(await revisionCharacteristics(run, revision));
  if (all.length === 0 && !reviewed?.state.labels.length) notes.push(`Step 6 has no architectural need on revision ${revision}, so no quantum has a characteristic.`);
  // A label is where the reviewer put it. Nobody placed step 6's needs: one without a component is on the whole system.
  const everywhere = (n: Need) => given !== undefined && n.componentIds.length === 0;
  const needs = all.filter((n) => {
    const placed = everywhere(n) || n.componentIds.some((c) => quantumOf.has(c));
    if (UNNAMED.has(n.quality)) notes.push(`${told(n)} has no quality a source could rate; left out.`);
    else if (!placed) notes.push(`${told(n)} is on no component of a quantum; left out.`);
    else if (everywhere(n)) notes.push(`${told(n)} concerns the whole system, so it counts for every quantum.`);
    return placed && !UNNAMED.has(n.quality);
  });
  const quanta = members.map((m, i) => {
    const qualities = [...new Set(needs.filter((n) => everywhere(n) || n.componentIds.some((c) => m.includes(c))).map((n) => n.quality))];
    return { id: `Q${i + 1}`, label: m.map((c) => names.get(c)).join(' + '), characteristics: qualities.map((name) => ({ name, weight: 1 / qualities.length })) };
  });
  if (needs.length > 0) {
    notes.push('Stage 4.5 has no reviewed weights w_q,c yet (report 4.5 step 7), so each quantum\'s characteristics get equal weights.');
  }

  const { edges, stores } = reviewed ? fromStage45(reviewed, quantumOf, notes) : await fromModel(run, revision, model, quantumOf, notes);

  const title = object(input).title;
  return {
    input: {
      system: { id: `${run.caseName}-${run.runId}`.replace(/[^\w.-]/g, '-'), name: typeof title === 'string' ? title : run.caseName },
      quanta, edges, stores, mustLinks: [], gaps: [],
    },
    groupsFrom: given ? 'given' : 'stage_4_5',
    groups: members,
    inputDigest: reviewed?.selection.inputDigest,
    notes,
  };
}
