import type { Finding } from '../../contracts/finding.js';
import type { InteractionRecord } from '../../contracts/interactions.js';
import type { MappingRecord } from '../../contracts/mapping.js';
import type { Basis, Responsibility } from '../../contracts/model.js';
import type { PatchOp } from '../../contracts/patch.js';
import type { ChangeKind, ChangeRecord, RestructuredModel } from '../../contracts/restructure.js';
import { applyPatch, type PatchModel } from '../../core/patch.js';
import { type ReviewedPackage, type ReviewerEdit, type ReviewRecord, ReviewRequest } from './contract.js';
import { acrossTheBorder, checkDecision, checkEdited, checkList, checkRendered, duplicateKey, editRefused, lostCarrier, lostCriterion, type Named, noSource, noSourceToCite, RULES, unknownId } from './rules.js';

export interface ReviewResult {
  /** False when nothing was recorded (blocking finding). */
  ok: boolean;
  /** The new record, or null when nothing was recorded. */
  record: ReviewRecord | null;
  /** The whole log after this decision: the earlier records unchanged, plus `record`. */
  reviews: ReviewRecord[];
  findings: Finding[];
}

/**
 * Records one user decision on the drawn revision (report 4.3.6, step 9).
 * Pure: the caller reads and writes `9-review/reviews.json`. Earlier records are never changed.
 */
export function review(earlier: readonly ReviewRecord[], rawRequest: unknown, pkg: ReviewedPackage, now: Date): ReviewResult {
  const unchanged = (findings: Finding[]): ReviewResult => ({ ok: false, record: null, reviews: [...earlier], findings });

  const parsed = ReviewRequest.safeParse(rawRequest);
  if (!parsed.success) {
    return unchanged(parsed.error.issues.map((issue) => ({
      ruleId: RULES.SCHEMA,
      severity: 'blocking' as const,
      path: '/' + issue.path.map(String).join('/'),
      message: `${issue.path.map(String).join('.') || 'request'}: ${issue.message}.`,
    })));
  }
  const request = parsed.data;
  const blocking = checkRendered(request, pkg);
  if (blocking.length > 0) return unchanged(blocking);

  const comment = request.comment.trim();
  const record: ReviewRecord = {
    id: `V${earlier.length + 1}`,
    revision: request.revision,
    decision: request.decision,
    comment: comment === '' ? null : comment,
    reviewedAt: now.toISOString(),
    stopped: pkg.stopped,
    openIssueIds: [...pkg.openIssueIds],
  };
  return { ok: true, record, reviews: [...earlier, record], findings: checkDecision(record, earlier) };
}

/** The decision that currently holds for `revision`: the latest record, or null. */
export function currentDecision(reviews: readonly ReviewRecord[], revision: number): ReviewRecord | null {
  return reviews.filter((r) => r.revision === revision).at(-1) ?? null;
}

// ------------------------------------------------------------------ the reviewer changes the model by hand (ADR 0023)

export interface EditContext {
  /** Step 2 operation id → its name. */
  operations: ReadonlyMap<string, string>;
  requirementIds: ReadonlySet<string>;
  /** The ids earlier revisions took out of the model: no new record gets one. */
  retired: readonly string[];
}

export interface EditsResult {
  /** False when an edit does not fit: then nothing is changed and the findings say which and why. */
  ok: boolean;
  model: RestructuredModel;
  /** The mapping records as they stand after the edits; their componentIds are still to be derived. */
  mappings: MappingRecord[];
  /** One per edit, in order, each followed by what it took along; `reason` says in plain words what changed. */
  changes: ChangeRecord[];
  findings: Finding[];
  /** The mappings that lost what carried them: a decision of an earlier pass on them no longer holds. */
  reopened: string[];
}

const unique = (ids: readonly string[]) => [...new Set(ids)];
const on = (ids: readonly string[]) => ids.join(', ') || 'no requirement';
const allResponsibilities = (model: PatchModel) => model.components.flatMap((c) => c.responsibilities);
const dependency = (r: InteractionRecord, nameOf: (id: string) => string) => `the dependency of "${nameOf(r.from)}" on "${nameOf(r.to)}" for "${r.capability}"`;
const capital = (sentence: string) => sentence[0]!.toUpperCase() + sentence.slice(1);

/** The label the reviewer asked for, as far as the sources allow it: `explicit` needs a requirement that states the record. */
function labelled(edit: { basis: Basis | null; sourceRequirementIds: string[] | null }, record?: { basis: Basis; sourceRequirementIds: string[] }) {
  const sourceRequirementIds = edit.sourceRequirementIds === null ? record!.sourceRequirementIds : unique(edit.sourceRequirementIds);
  const asked = edit.basis ?? record!.basis;
  const lacks = asked === 'explicit' && sourceRequirementIds.length === 0;
  return { sourceRequirementIds, basis: lacks ? 'inferred' as const : asked, lacks };
}

/** An edit whose ids are all there, as patch operations. `lacks`: it asked for `explicit` without a requirement. */
function toOps(edit: ReviewerEdit, model: PatchModel, component: (idOrKey: string) => string, newId: string): { ops: PatchOp[]; lacks: boolean } {
  const plain = (...ops: PatchOp[]) => ({ ops, lacks: false });
  switch (edit.op) {
    case 'add_component': return plain({ op: 'add_component', id: newId, name: edit.name, kind: edit.kind, purpose: edit.purpose, boundaryRationale: null });
    case 'edit_component': return plain({ ...edit, componentId: component(edit.componentId) });
    case 'merge_component': return plain({ ...edit, componentId: component(edit.componentId), into: component(edit.into) });
    case 'remove_component': {
      const componentId = component(edit.componentId);
      const { responsibilities } = model.components.find((c) => c.id === componentId)!;
      return plain(...responsibilities.map((r): PatchOp => ({ op: 'remove_responsibility', responsibilityId: r.id })), { op: 'remove_component', componentId });
    }
    case 'move_operation': {
      const to = component(edit.to);
      // Step 3 may give an operation to several components; the reviewer says which one holds it.
      const others = model.components.filter((c) => c.id !== to && c.operationIds.includes(edit.operationId));
      return plain(...(others.length === 0 ? [{ ...edit, to }] : others.map((c) => ({ ...edit, to, from: c.id }))));
    }
    case 'move_responsibility': return plain({ ...edit, to: component(edit.to) });
    case 'add_responsibility': {
      const { lacks, ...label } = labelled(edit);
      return { ops: [{ ...edit, componentId: component(edit.componentId), ...label }], lacks };
    }
    case 'edit_responsibility': {
      const { lacks, ...label } = labelled(edit, allResponsibilities(model).find((r) => r.id === edit.responsibilityId));
      return { ops: [{ ...edit, ...label }], lacks };
    }
    case 'add_relationship': {
      const { lacks, ...label } = labelled(edit);
      return { ops: [{ ...edit, from: component(edit.from), to: component(edit.to), ...label, rationale: null }], lacks };
    }
    case 'edit_relationship': {
      const { lacks, ...label } = labelled(edit, model.relationships.find((r) => r.id === edit.relationshipId));
      return { ops: [{ ...edit, ...label }], lacks };
    }
    default: return plain(edit);
  }
}

type Said = Omit<ChangeRecord, 'id' | 'issueIds'>;

/** What an applied edit did, in plain words with what was there before, then what went along with it. */
function describe(edit: ReviewerEdit, [subject, ...rest]: string[], dropped: readonly string[], before: PatchModel, after: PatchModel, operations: EditContext['operations']): Said[] {
  const nameOf = (id: string) => [...before.components, ...after.components].find((c) => c.id === id)?.name ?? id;
  const quoted = (id: string) => `"${nameOf(id)}"`;
  const responsibility = (model: PatchModel) => allResponsibilities(model).find((r) => r.id === subject)!;
  const relationship = (model: PatchModel, id = subject) => model.relationships.find((r) => r.id === id)!;
  const change = (reason: string, kind: ChangeKind = edit.op, subjectIds = [subject!, ...rest]): Said => ({ kind, subjectIds, reason });
  const label = (was: Pick<Responsibility, 'basis' | 'sourceRequirementIds'>, is: typeof was) => [
    ...(was.basis === is.basis ? [] : [`basis ${was.basis} to ${is.basis}`]),
    ...(on(was.sourceRequirementIds) === on(is.sourceRequirementIds) ? [] : [`rests on ${on(is.sourceRequirementIds)} instead of ${on(was.sourceRequirementIds)}`]),
  ];
  const listed = (parts: string[]) => (parts.length === 0 ? '' : `: ${parts.join('; ')}.`);
  switch (edit.op) {
    case 'add_component': return [change(`Added the ${edit.kind === 'component' ? 'component' : 'external system'} "${edit.name}": ${edit.purpose}`)];
    case 'edit_component': {
      const component = (model: PatchModel) => model.components.find((c) => c.id === subject)!;
      const [was, is] = [component(before), component(after)];
      const renamed = was.name !== is.name;
      return [change([
        ...(renamed ? [`Renamed the component "${was.name}" to "${is.name}".`] : []),
        ...(was.purpose === is.purpose ? [] : [`Gave ${renamed ? 'it' : `the component "${was.name}"`} another purpose: "${is.purpose}"`]),
      ].join(' '))];
    }
    case 'merge_component': return [
      change(`Merged the component ${quoted(subject!)} into ${quoted(rest[0]!)}, with its operations, responsibilities and dependencies.`),
      ...dropped.map((id) => {
        const r = relationship(before, id);
        const [from, to] = [r.from, r.to].map((end) => (end === subject ? rest[0]! : end)) as [string, string];
        const why = from === to ? `${capital(dependency(r, nameOf))} is now inside one component, so it was dropped.` : `${quoted(from)} already depends on ${quoted(to)}, so ${dependency(r, nameOf)} was dropped.`;
        return change(why, 'drop_relationship', [id, subject!]);
      }),
    ];
    case 'remove_component': return [
      change(`Removed the component ${quoted(subject!)}.`),
      ...before.components.find((c) => c.id === subject)!.responsibilities.map((r) => change(`"${r.text}" went with the component ${quoted(subject!)}.`, 'remove_responsibility', [r.id, subject!])),
      ...dropped.map((id) => change(`${capital(dependency(relationship(before, id), nameOf))} went with it.`, 'drop_relationship', [id, subject!])),
    ];
    case 'move_operation': {
      const from = before.components.filter((c) => c.id !== rest[0] && c.operationIds.includes(subject!)).map((c) => c.id);
      const left = from.length === 0 ? '' : ` from ${from.map(quoted).join(' and ')}`;
      return [change(`Moved the operation "${operations.get(subject!) ?? subject}"${left} to ${quoted(rest[0]!)}.`, edit.op, [subject!, rest[0]!, ...from])];
    }
    case 'move_responsibility': return [change(`Moved "${responsibility(before).text}" from ${quoted(rest[1]!)} to ${quoted(rest[0]!)}.`)];
    case 'add_responsibility': {
      const r = responsibility(after);
      return [change(`Added to ${quoted(rest[0]!)}: "${r.text}" (${r.basis}, on ${on(r.sourceRequirementIds)}).`)];
    }
    case 'edit_responsibility': {
      const [was, is] = [responsibility(before), responsibility(after)];
      return [change(`Changed "${was.text}" of ${quoted(rest[0]!)}${was.text === is.text ? '' : ` to "${is.text}"`}${listed(label(was, is))}`)];
    }
    case 'remove_responsibility': return [change(`Removed from ${quoted(rest[0]!)}: "${responsibility(before).text}"`)];
    case 'add_relationship': {
      const r = relationship(after);
      return [change(`Added a dependency of ${quoted(r.from)} on ${quoted(r.to)} for "${r.capability}" (${r.mode}; ${r.basis}, on ${on(r.sourceRequirementIds)}).`)];
    }
    case 'edit_relationship': {
      const [was, is] = [relationship(before), relationship(after)];
      const parts = [...(was.capability === is.capability ? [] : [`capability "${is.capability}"`]), ...(was.mode === is.mode ? [] : [`mode ${was.mode} to ${is.mode}`]), ...label(was, is)];
      return [change(`Changed ${dependency(was, nameOf)}${listed(parts)}`)];
    }
    case 'drop_relationship': return [change(`Dropped ${dependency(relationship(before), nameOf)}.`)];
  }
}

const NOT_COVERED: ReadonlySet<MappingRecord['status']> = new Set(['partial', 'not_covered', 'unknown']);
const withStop = (sentence: string) => (/[.!?…"]$/.test(sentence) ? sentence : `${sentence}.`);

/**
 * The mapping after the edits. Moved and merged responsibilities keep their ids, so their mappings hold. Code judges nothing:
 * where a primary carrier is gone it takes `covered` back, whatever is left, and what was judged on other words, on more
 * carriers or on a carrier with other sources says so (`judgedBeforeEdit`).
 */
function followEdits(mappings: readonly MappingRecord[], before: PatchModel, after: PatchModel): Pick<EditsResult, 'mappings' | 'findings' | 'reopened'> {
  const was = new Map(allResponsibilities(before).map((r) => [r.id, r]));
  const is = new Map(allResponsibilities(after).map((r) => [r.id, r]));
  const reworded = (id: string) => was.has(id) && was.get(id)!.text !== is.get(id)?.text;
  const cites = (r: Responsibility | undefined, requirementId: string) => r?.sourceRequirementIds.includes(requirementId) === true;
  /** What the responsibilities the reviewer added, reworded or gave other sources are about. */
  const about = new Set([...is.values()].filter((r) => !was.has(r.id) || reworded(r.id) || on(was.get(r.id)!.sourceRequirementIds) !== on(r.sourceRequirementIds)).flatMap((r) => r.sourceRequirementIds));
  const findings: Finding[] = [];
  const reopened: string[] = [];
  const at = (i: number) => `/mapping/mappings/${i}`;
  const followed = mappings.map((m, i): MappingRecord => {
    const { requirementId, criterionIndex } = m.target;
    const carriers = [...m.primaryResponsibilityIds, ...m.supportingResponsibilityIds];
    const lost = carriers.filter((id) => !is.has(id));
    if (lost.length === 0) {
      const altered = carriers.some((id) => reworded(id) || (cites(was.get(id), requirementId) && !cites(is.get(id), requirementId)));
      return altered || (NOT_COVERED.has(m.status) && about.has(requirementId)) ? { ...m, judgedBeforeEdit: true } : m;
    }
    const primary = m.primaryResponsibilityIds.filter((id) => is.has(id));
    const supporting = m.supportingResponsibilityIds.filter((id) => is.has(id));
    const left = { ...m, primaryResponsibilityIds: primary, supportingResponsibilityIds: supporting };
    if (m.status === 'system_wide') return left;
    const none = primary.length + supporting.length === 0;
    const open = none || primary.length < m.primaryResponsibilityIds.length;
    findings.push(lostCarrier(at(i), m.id, criterionIndex === null ? requirementId : `${requirementId} AC${criterionIndex + 1}`, lost, { primary, supporting }, open));
    if (!open) return { ...left, judgedBeforeEdit: true };
    reopened.push(m.id);
    const removed = `The reviewer removed ${primary.length === 0 ? '' : 'part of '}what stated it: ${lost.map((id) => `"${was.get(id)!.text}"`).join(', ')}`;
    const uncovered = m.uncovered === null ? removed : `${withStop(m.uncovered)} ${removed}`;
    if (none || m.status === 'not_covered') return { ...left, status: 'not_covered', uncovered };
    return { ...left, status: m.status === 'partial' && primary.length > 0 ? 'partial' : 'unknown', uncovered, judgedBeforeEdit: true };
  });
  // A requirement is not covered while one of its criteria is no longer known to be.
  const takenBack = followed.filter((m, i) => m.target.criterionIndex !== null && m.status !== 'covered' && mappings[i]!.status === 'covered');
  return {
    findings, reopened,
    mappings: followed.map((m, i): MappingRecord => {
      const { requirementId, criterionIndex } = m.target;
      const criteria = takenBack.filter((c) => c.target.requirementId === requirementId).map((c) => `AC${c.target.criterionIndex! + 1}`);
      if (criterionIndex !== null || m.status !== 'covered' || criteria.length === 0) return m;
      findings.push(lostCriterion(at(i), m.id, requirementId, criteria));
      reopened.push(m.id);
      return { ...m, status: 'unknown', uncovered: `${criteria.join(', ')} ${criteria.length === 1 ? 'is' : 'are'} no longer known to be covered.`, judgedBeforeEdit: true };
    }),
  };
}

/**
 * Applies a list of edits to a model, whole or not at all, without a model call. Each edit sees the model as those before it
 * left it; one that does not fit gives one finding and is passed over, so the reviewer hears of every one at once. Pure.
 */
export function applyEdits(edits: readonly ReviewerEdit[], model: RestructuredModel, mappings: readonly MappingRecord[], context: EditContext): EditsResult {
  const start: PatchModel = { components: model.components, relationships: model.relationships };
  let current = start;
  const keys = new Map<string, string>();
  const component = (idOrKey: string) => keys.get(idOrKey) ?? idOrKey;
  const seen = new Set<string>();
  const see = (m: PatchModel) => [...m.components.map((c) => c.id), ...allResponsibilities(m).map((r) => r.id), ...m.relationships.map((r) => r.id)].forEach((id) => seen.add(id));
  see(start);
  const named: Named = {
    component: (id) => current.components.find((c) => c.id === component(id))?.name,
    operation: (id) => context.operations.get(id),
    responsibility: (id) => allResponsibilities(current).find((r) => r.id === id)?.text,
    relationship: (id) => current.relationships.find((r) => r.id === id)?.capability,
    isExternal: (id) => current.components.some((c) => c.id === component(id) && c.kind === 'external_system'),
    wasThere: (id) => seen.has(component(id)),
    requirementIds: context.requirementIds,
  };
  const changes: ChangeRecord[] = [];
  const findings: Finding[] = [];
  const misfits: Finding[] = [];

  edits.forEach((edit, index) => {
    const at = `/edits/${index}`;
    const misfit = unknownId(edit, at, named) ?? (edit.op === 'add_component' && keys.has(edit.key) ? duplicateKey(edit.key, at) : acrossTheBorder(edit, at, named));
    if (misfit) return misfits.push(misfit);
    const gone = [...context.retired, ...seen];
    // A responsibility keeps the number of the component it was made for: C4.R1 says that there was a C4.
    const newId = `C${Math.max(0, ...gone.map((id) => Number(/^C(\d+)(?:\.|$)/.exec(id)?.[1] ?? 0))) + 1}`;
    const { ops, lacks } = toOps(edit, current, component, newId);
    const applied = applyPatch(current, ops, gone);
    const rejection = applied.outcomes.find((o) => o.status === 'rejected');
    if (rejection) {
      const holds = 'componentId' in edit ? current.components.find((c) => c.id === component(edit.componentId))!.operationIds.map((id) => context.operations.get(id) ?? id) : [];
      const nothing = lacks && rejection.reason === 'no_change' && 'basis' in edit && edit.basis === 'explicit';
      return misfits.push(nothing ? noSourceToCite('responsibilityId' in edit ? edit.responsibilityId : 'relationshipId' in edit ? edit.relationshipId : '', at) : editRefused(edit, at, rejection.reason, named, holds));
    }
    // The last operation is the edit itself: one that removes a component takes its responsibilities out first.
    const outcome = applied.outcomes.at(-1) as Extract<(typeof applied.outcomes)[number], { status: 'applied' }>;
    for (const said of describe(edit, outcome.subjectIds, outcome.droppedRelationshipIds, current, applied.model, context.operations)) changes.push({ id: `CHG${changes.length + 1}`, ...said, issueIds: [] });
    if (lacks && 'sourceRequirementIds' in edit) findings.push(noSource(outcome.subjectIds[0]!, `${at}/${edit.sourceRequirementIds === null ? 'basis' : 'sourceRequirementIds'}`));
    if (edit.op === 'add_component') keys.set(edit.key, newId);
    current = applied.model;
    see(current);
  });

  const whole = misfits.length > 0 ? null : checkList(start, current);
  if (whole) misfits.push(whole);
  if (misfits.length > 0) return { ok: false, model, mappings: [...mappings], changes: [], findings: misfits, reopened: [] };
  const mapping = followEdits(mappings, start, current);
  return {
    ok: true, model: { revision: model.revision + 1, ...current }, mappings: mapping.mappings, changes,
    findings: [...findings, ...checkEdited(start.components, current.components), ...mapping.findings], reopened: mapping.reopened,
  };
}
