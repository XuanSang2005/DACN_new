import type { ScenarioRecord } from '../../contracts/interactions.js';
import type { Finding, Severity } from '../../contracts/finding.js';
import type { RejectReason } from '../../contracts/patch.js';
import type { ReviewedPackage, ReviewerEdit, ReviewRecord, ReviewRequest } from './contract.js';

export const RULES = {
  /** The request is not { revision, decision: accept|reject, comment }. Blocking: nothing is recorded. */
  SCHEMA: 'STEP9-SCHEMA',
  /** The revision is not the one step 8 drew, or nothing was drawn. Blocking: a decision applies only to a reviewed package. */
  NOT_RENDERED: 'STEP9-NOT-RENDERED',
  /** Reject without a comment: recorded, but nobody can tell what to change. */
  REJECT_NO_COMMENT: 'STEP9-REJECT-NO-COMMENT',
  /** Accept while issues are open, or after a loop that was cut off by a blocking finding: recorded; the issues stay open. */
  ACCEPT_WITH_OPEN_ISSUES: 'STEP9-ACCEPT-WITH-OPEN-ISSUES',
  /** The revision already had a decision; the new record supersedes it and the old one is kept. */
  SUPERSEDES: 'STEP9-SUPERSEDES',
  // The reviewer's edits (ADR 0023). A blocking one refuses the whole list: nothing is changed.
  /** An edit names a component, operation, responsibility, dependency or requirement that is not there. Blocking. */
  UNKNOWN_ID: 'STEP9-UNKNOWN-ID',
  /** An added component has a key that an earlier one of the list has. Blocking. */
  DUPLICATE_KEY: 'STEP9-DUPLICATE-KEY',
  /** An edit the model cannot take as the edits before it left it, or that changes nothing. Blocking. */
  EDIT_REFUSED: 'STEP9-EDIT-REFUSED',
  /** A record called explicit cites no requirement: it becomes inferred. */
  NO_SOURCE: 'STEP9-NO-SOURCE',
  /** An internal component the edits added or emptied holds nothing. It stays. */
  EMPTY_COMPONENT: 'STEP9-EMPTY-COMPONENT',
  /** The edits left two components with one name. */
  SAME_NAME: 'STEP9-SAME-NAME',
  /** The edits removed a responsibility that carried a requirement or a criterion. When it was a primary one, that is an open issue. */
  LOST_CARRIER: 'STEP9-LOST-CARRIER',
  /**
   * A scenario rests on something the edits changed, and nobody walked through it again. One that was covered by something the
   * edits took away is not known to be covered any more, which makes it an open issue; any other keeps the status it was given.
   */
  NOT_WALKED: 'STEP9-NOT-WALKED',
} as const;

/** How the 5-7 loop stops when it leaves no issue open (pipeline/refine.ts StopReason); a revision of the reviewer is cut off by nothing. */
const CLOSED = new Set(['no_issues', 'settled', 'reviewer']);

export function checkRendered(request: ReviewRequest, pkg: ReviewedPackage): Finding[] {
  if (!pkg.rendered) {
    return [{ ruleId: RULES.NOT_RENDERED, severity: 'blocking', path: '/revision', message: 'revision has no rendered diagram, so there is no package to review.' }];
  }
  if (request.revision !== pkg.revision) {
    return [{ ruleId: RULES.NOT_RENDERED, severity: 'blocking', path: '/revision', message: `revision ${request.revision} is not the drawn revision ${pkg.revision}.` }];
  }
  return [];
}

export function checkDecision(record: ReviewRecord, earlier: readonly ReviewRecord[]): Finding[] {
  const findings: Finding[] = [];
  if (record.decision === 'reject' && record.comment === null) {
    findings.push({ ruleId: RULES.REJECT_NO_COMMENT, severity: 'warning', path: '/comment', message: 'comment is empty, so the reject does not say what to change.', recordId: record.id });
  }
  if (record.decision === 'accept' && (record.openIssueIds.length > 0 || !CLOSED.has(record.stopped))) {
    const left = record.stopped === 'reviewer' ? 'the reviewer changed, with' : `the loop left as ${record.stopped} with`;
    findings.push({
      ruleId: RULES.ACCEPT_WITH_OPEN_ISSUES,
      severity: 'warning',
      path: '/decision',
      message: `decision accepts a revision ${left} ${record.openIssueIds.length} open issue(s); they stay open.`,
      recordId: record.id,
    });
  }
  const previous = earlier.filter((r) => r.revision === record.revision).at(-1);
  if (previous) {
    findings.push({ ruleId: RULES.SUPERSEDES, severity: 'info', path: '/revision', message: `revision ${record.revision} already had ${previous.id} (${previous.decision}); ${record.id} supersedes it and ${previous.id} is kept.`, recordId: record.id });
  }
  return findings;
}

// ------------------------------------------------------------------ the reviewer's edits (ADR 0023)

const finding = (ruleId: string, severity: Severity, path: string, message: string, recordId?: string): Finding => ({ ruleId, severity, path, message, ...(recordId === undefined ? {} : { recordId }) });

/** What an edit is checked against: the model as the edits before it left it. */
export interface Named {
  /** Name of a component, sentence of a responsibility, words of a dependency or an operation; undefined when it is not there. */
  component(idOrKey: string): string | undefined;
  operation(id: string): string | undefined;
  responsibility(id: string): string | undefined;
  relationship(id: string): string | undefined;
  isExternal(idOrKey: string): boolean;
  /** The id was in the model until an edit of this list took it out. */
  wasThere(idOrKey: string): boolean;
  requirementIds: ReadonlySet<string>;
}

type Reference = 'component' | 'operation' | 'responsibility' | 'relationship';
const REFERENCES: Record<string, Reference> = { componentId: 'component', into: 'component', to: 'component', from: 'component', operationId: 'operation', responsibilityId: 'responsibility', relationshipId: 'relationship' };
const MISSING: Record<Reference, string> = {
  component: 'is neither a component of the model nor the key of one added earlier in the list',
  operation: 'is not an operation of the model',
  responsibility: 'is not a responsibility of the model',
  relationship: 'is not a dependency of the model',
};

/** The first thing the edit names that is not there; null when all of it is. */
export function unknownId(edit: ReviewerEdit, at: string, named: Named): Finding | null {
  for (const [field, value] of Object.entries(edit)) {
    const reference = REFERENCES[field];
    if (reference !== undefined && named[reference](String(value)) === undefined) {
      const why = named.wasThere(String(value)) ? 'is no longer in the model: an earlier edit of the list took it out' : MISSING[reference];
      return finding(RULES.UNKNOWN_ID, 'blocking', `${at}/${field}`, `Field '${field}' holds ${value}, which ${why}.`);
    }
    if (field === 'sourceRequirementIds' && Array.isArray(value)) {
      const unknown = value.filter((id) => !named.requirementIds.has(id));
      if (unknown.length > 0) return finding(RULES.UNKNOWN_ID, 'blocking', `${at}/${field}`, `Field '${field}' holds ${unknown.join(', ')}, which ${unknown.length === 1 ? 'is not a requirement' : 'are not requirements'} of the input.`);
    }
  }
  return null;
}

export const duplicateKey = (key: string, at: string): Finding => finding(RULES.DUPLICATE_KEY, 'blocking', `${at}/key`, `Field 'key' holds ${key}, which an earlier edit of the list has given to another component.`);

/** An external system is not part of the system: it takes none of its operations, and is merged only with another one. Null when the edit asks for neither. */
export function acrossTheBorder(edit: ReviewerEdit, at: string, named: Named): Finding | null {
  const refuse = (field: string, message: string) => finding(RULES.EDIT_REFUSED, 'blocking', `${at}/${field}`, message);
  if (edit.op === 'move_operation' && named.isExternal(edit.to)) return refuse('to', `"${named.component(edit.to)}" is an external system, and an operation is something this system does.`);
  if (edit.op === 'merge_component' && named.isExternal(edit.componentId) !== named.isExternal(edit.into)) return refuse('into', 'A component of the system and an external system cannot be merged.');
  return null;
}

/** Why the model could not take an edit whose ids are all there. `holds`: the operations of the component it would remove, in words. */
export function editRefused(edit: ReviewerEdit, at: string, reason: RejectReason, named: Named, holds: readonly string[]): Finding {
  const refuse = (field: string, message: string) => finding(RULES.EDIT_REFUSED, 'blocking', field === '' ? at : `${at}/${field}`, message);
  const quoted = (field: 'componentId' | 'to' | 'from' | 'into') => `"${named.component(String((edit as Record<string, unknown>)[field]))}"`;
  switch (reason) {
    case 'already_there': return refuse('to', `${quoted('to')} already holds it, so nothing would move.`);
    case 'same_component': return refuse('into', 'A component cannot be merged into itself.');
    case 'not_empty': return refuse('componentId', `${quoted('componentId')} still holds ${holds.length} operation${holds.length === 1 ? '' : 's'} (${holds.map((o) => `"${o}"`).join(', ')}): move ${holds.length === 1 ? 'it' : 'them'} to another component first.`);
    case 'self_dependency': return refuse('to', `${quoted('to')} cannot depend on itself.`);
    case 'duplicate_pair': return refuse('to', `${quoted('from')} already depends on ${quoted('to')}: change that dependency instead of adding another.`);
    default: return refuse('', 'The edit changes nothing.');
  }
}

/** What only the whole list shows: it changes nothing, or no component of the system is left. */
export function checkList(before: { components: readonly { kind: string }[] }, after: typeof before): Finding | null {
  const refuse = (message: string) => finding(RULES.EDIT_REFUSED, 'blocking', '/edits', message);
  if (JSON.stringify(before) === JSON.stringify(after)) return refuse('Together the edits leave the model as it was.');
  return after.components.some((c) => c.kind === 'component') ? null : refuse('Together the edits leave no component of the system.');
}

/** `explicit` asked for a record that is `inferred` already and cites no requirement. */
export const noSourceToCite = (id: string, at: string): Finding =>
  finding(RULES.EDIT_REFUSED, 'blocking', `${at}/basis`, `${id} cites no requirement, so it stays inferred and the edit changes nothing: name the requirement that states it.`);

/** `field`: the one of the edit that left the record explicit without a requirement. */
export const noSource = (id: string, path: string): Finding =>
  finding(RULES.NO_SOURCE, 'warning', path, `${id} was called explicit but cites no requirement, so it is inferred.`, id);

type Checked = { id: string; name: string; kind: string; operationIds: readonly string[]; responsibilities: readonly unknown[] };
const fold = (name: string) => name.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');

/** What the reviewer may not have meant to leave: a component that holds nothing any more, and two with one name. */
export function checkEdited(before: readonly Checked[], after: readonly Checked[]): Finding[] {
  const isEmpty = (c: Checked | undefined) => c !== undefined && c.operationIds.length === 0 && c.responsibilities.length === 0;
  const old = new Map(before.map((c) => [c.id, c]));
  const names = new Map<string, string>();
  const findings: Finding[] = [];
  after.forEach((c, i) => {
    if (c.kind === 'component' && isEmpty(c) && !isEmpty(old.get(c.id))) findings.push(finding(RULES.EMPTY_COMPONENT, 'warning', `/model/components/${i}`, `"${c.name}" holds no operation and no responsibility.`, c.id));
    const twin = names.get(fold(c.name));
    const isNew = fold(old.get(c.id)?.name ?? '') !== fold(c.name) || (twin !== undefined && fold(old.get(twin)?.name ?? '') !== fold(c.name));
    if (twin !== undefined && isNew) findings.push(finding(RULES.SAME_NAME, 'warning', `/model/components/${i}/name`, `${twin} and ${c.id} are both called "${c.name}".`, c.id));
    names.set(fold(c.name), twin ?? c.id);
  });
  return findings;
}

/** `left`: what still carries the target. `open`: a primary one is gone, or nothing is left, so it is an open issue now. */
export function lostCarrier(at: string, id: string, target: string, lost: readonly string[], { primary, supporting }: { primary: readonly string[]; supporting: readonly string[] }, open: boolean): Finding {
  const left = primary.length > 0 ? primary : supporting;
  const carry = `${left.join(', ')} still carr${left.length === 1 ? 'ies' : 'y'} it, and nobody ${open ? 'knows' : 'judged again'} whether that is all of it`;
  const now = left.length === 0 ? 'nothing states it any more' : open && primary.length === 0 ? `only ${left.join(', ')} is left, which it needs besides, so nobody knows whether it is covered` : carry;
  return finding(RULES.LOST_CARRIER, open ? 'warning' : 'info', at, `${target} was carried by ${lost.join(', ')}, which the edits removed: ${now}.`, id);
}

/** `criteria`: those of the requirement that the edits took back, as AC1, AC2, ... */
export const lostCriterion = (at: string, id: string, requirementId: string, criteria: readonly string[]): Finding =>
  finding(RULES.LOST_CARRIER, 'warning', at, `${requirementId} was covered, but its ${criteria.join(', ')} ${criteria.length === 1 ? 'is' : 'are'} no longer known to be, so neither is ${requirementId}.`, id);

/** `index`: its place in the scenarios of the new revision (5-interactions/rev-<n>/output.json). `open`: it was covered, and what covered it is gone. */
export function notWalked({ id, name, status }: Pick<ScenarioRecord, 'id' | 'name' | 'status'>, index: number, open: boolean): Finding {
  const message = open
    ? `"${name}" was covered and rests on something the edits took away. Nobody walked through it again, so its status is unknown.`
    : `"${name}" rests on something the edits changed. Nobody walked through it again: that it is ${status.replace('_', ' ')} was judged before.`;
  return finding(RULES.NOT_WALKED, open ? 'warning' : 'info', `/scenarios/${index}/status`, message, id);
}
