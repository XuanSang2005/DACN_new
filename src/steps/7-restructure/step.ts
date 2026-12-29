import { join } from 'node:path';
import type { CharacteristicsOutput } from '../../contracts/characteristics.js';
import type { AnsweredClarification } from '../../contracts/clarification.js';
import type { Finding } from '../../contracts/finding.js';
import type { SystemInput } from '../../contracts/input.js';
import type { InteractionsOutput } from '../../contracts/interactions.js';
import type { CoverageSummary, MappingOutput, MappingRecord } from '../../contracts/mapping.js';
import type { ComponentModel } from '../../contracts/model.js';
import type { BaQuestion, ChangeRecord, IssueRecord, RestructuredModel, RestructureOutput, SettledIssue } from '../../contracts/restructure.js';
import type { WorkflowAnalysis } from '../../contracts/workflows.js';
import { writeArtefact } from '../../core/artefacts.js';
import { cycles } from '../../core/graph.js';
import { applyPatch } from '../../core/patch.js';
import type { ReasoningEffort } from '../../llm/config.js';
import { callStructured, type StructuredCall, type StructuredResult, type Usage } from '../../llm/structured.js';
import { buildPatchSchema, buildRemapSchema, buildTargetTable, NEW_KEYS, PATCH_LISTS, type PatchList, type TargetTable, targetKey } from './contract.js';
import { normalizeMappings, normalizePatch } from './normalize.js';
import { buildPatchMessages, buildRemapMessages, changeLines } from './prompt.js';
import { checkPatch, checkRemap, emptyComponent, emptyInput, notAList, notRemapped, openIssue, rejected, type StepFinding } from './rules.js';

const STEP = '7-restructure';

export interface RestructureOptions {
  /** Questions the Solution Architect has already answered. */
  answered?: readonly AnsweredClarification[];
  /** Answers the pipeline assumed for questions the Solution Architect has not answered (pipeline/answers.ts); never the Solution Architect's. */
  assumed?: readonly AnsweredClarification[];
  /** Issues earlier passes declined or turned into Solution Architect questions; an issue that restates one gets the same decision. */
  settled?: readonly SettledIssue[];
  /** What earlier passes changed (`applied` of their results): this pass must not undo it. */
  earlier?: readonly string[];
  /** The ids of the components, responsibilities and dependencies earlier passes took out of the model: no new record gets one. */
  retired?: readonly string[];
  /** The issues of this pass; without them, what steps 4-6 left open and the cycles of the model. A comment of the reviewer is given here (ADR 0023). */
  issues?: readonly IssueRecord[];
  /** Mappings to judge again although they are covered: those the comment names. */
  named?: readonly string[];
  /** Where this step's artefacts go; every call gets its own sub-directory. */
  artefactDir: string;
  /** Distinguishes repeated runs of the same prompt in the cache. */
  sample?: number;
  reasoningEffort?: ReasoningEffort;
  /** Passed to the wrapper; false forces new calls (measurements). */
  useCache?: boolean;
}

/** Test seam only. */
export interface RestructureDeps {
  callStructured: typeof callStructured;
}

export interface RestructureResult {
  /** False when some finding is blocking. */
  ok: boolean;
  /** True when some change was applied, so the revision went up and steps 5-6 should look again. */
  changed: boolean;
  /** What this pass changed, a line per change in plain words, for the pass after it. */
  applied: string[];
  output: RestructureOutput;
  findings: Finding[];
  usage: Usage;
  latencyMs: number;
  calls: number;
}

const addNullable = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

function addUsage(a: Usage, b: Usage): Usage {
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    reasoningTokens: addNullable(a.reasoningTokens, b.reasoningTokens),
    cachedTokens: addNullable(a.cachedTokens, b.cachedTokens),
  };
}

const OPEN = new Set(['partial', 'not_covered', 'unknown']);
const NOBODY = 'no responsibility is named for it, so it is not known whether the model states it';

/** A dependency cycle as an issue. `opening` is how its text starts, the same as long as its members (`componentIds`) are. */
export interface CycleIssue {
  issue: IssueRecord;
  opening: string;
  componentIds: string[];
  /** The dependencies between them. */
  relationshipIds: string[];
}

/**
 * The dependency cycles between the internal components of a model, each as one issue: its members by name, then every
 * dependency between them. The review shows the ids only (pipeline/open-issues.ts).
 */
export function cycleIssues(model: ComponentModel): CycleIssue[] {
  const names = new Map(model.components.map((c) => [c.id, c.name]));
  const internal = model.components.filter((c) => c.kind !== 'external_system').map((c) => c.id);
  return cycles(internal, model.relationships).map((componentIds, i) => {
    const members = componentIds.map((id) => names.get(id)!);
    const opening = `${members.slice(0, -1).join(', ')} and ${members.at(-1)} depend on each other in a cycle:`;
    const between = model.relationships.filter((r) => componentIds.includes(r.from) && componentIds.includes(r.to));
    const dependencies = between.map((r) => `${r.id} ${names.get(r.from)} → ${names.get(r.to)} (${r.capability})`);
    return { issue: { id: `CY${i + 1}`, source: 'cycle', text: `${opening} ${dependencies.join('; ')}.` }, opening, componentIds, relationshipIds: between.map((r) => r.id) };
  });
}

/**
 * What earlier steps left open, with the ids of the records it comes from, and
 * the dependency cycles of the model. An issue an earlier pass settled is left
 * out while it is the same one: a concern or a scenario with the same id that
 * step 5 has not judged again since (ADR 0018), a mapping with the same id,
 * target and status, a cycle with the same members. The ids of proposals are not
 * stable, but step 6 keeps no settled one (ADR 0012). A proposal says what it
 * costs, for the pass to weigh, and names the operations that would move by id,
 * for the pass to move them.
 */
export function collectIssues(analysis: WorkflowAnalysis, model: RestructuredModel, mapping: MappingOutput, interactions: InteractionsOutput, characteristics: CharacteristicsOutput, settled: readonly SettledIssue[] = []): IssueRecord[] {
  const name = (id: string) => model.components.find((c) => c.id === id)?.name ?? id;
  const operationNames = new Map(analysis.operations.map((o) => [o.id, o.name]));
  const operation = (id: string) => (operationNames.has(id) ? `${id} ${operationNames.get(id)}` : id);
  // The remap judges every open mapping again and rewrites its uncovered sentence, so a mapping issue is the same one while its target and status are ("FR-018 is partial").
  const head = (text: string) => text.split(':')[0]!.trim();
  const holds = (s: SettledIssue, i: IssueRecord) =>
    i.source === 'mapping' ? head(s.issueText) === head(i.text) : (i.source === 'concern' || i.source === 'scenario') && s.judgedAgain !== true;
  const isSettled = (i: IssueRecord) => settled.some((s) => s.source === i.source && s.issueId === i.id && holds(s, i));
  const all: IssueRecord[] = [
    ...interactions.concerns.map((c): IssueRecord => ({ id: c.id, source: 'concern', text: `${c.kind}: ${c.description}` })),
    ...interactions.scenarios.filter((s) => OPEN.has(s.status)).map((s): IssueRecord => ({ id: s.id, source: 'scenario', text: `${s.name} (${s.status}): ${s.uncovered ?? '(no text)'}` })),
    ...characteristics.proposals.map((p): IssueRecord => {
      const costs = p.tradeoffs.length === 0 ? '' : ` Trade-offs: ${p.tradeoffs.join(' ')}`;
      return { id: p.id, source: 'proposal', text: `Move ${p.operationIds.map(operation).join('; ')} out of ${name(p.componentId)} to ${p.targetComponentId === null ? 'a new component' : name(p.targetComponentId)}: ${p.reason} Benefit: ${p.benefit}${costs}` };
    }),
    ...mapping.mappings
      .filter((m) => OPEN.has(m.status))
      .map((m): IssueRecord => ({ id: m.id, source: 'mapping', text: `${targetKey(m.target.requirementId, m.target.criterionIndex)} is ${m.status}: ${m.uncovered ?? (m.primaryResponsibilityIds.length === 0 ? NOBODY : '(no text)')}` })),
  ];
  const openCycles = cycleIssues(model).filter(({ opening }) => !settled.some((s) => s.source === 'cycle' && s.issueText.startsWith(opening)));
  return [...all.filter((i) => !isSettled(i)), ...openCycles.map((c) => c.issue)];
}

/** What an issue is about, read from its record. A proposal and a cycle cite no requirement; a comment of the reviewer has no record at all. */
function aboutIssue(issue: IssueRecord, model: RestructuredModel, mapping: MappingOutput, interactions: InteractionsOutput, characteristics: CharacteristicsOutput): { componentIds: string[]; requirementIds: string[] } {
  const recordIn = <T extends { id: string }>(records: readonly T[]): T => records.find((r) => r.id === issue.id)!;
  switch (issue.source) {
    case 'concern': {
      const { componentIds, sourceRequirementIds } = recordIn(interactions.concerns);
      return { componentIds, requirementIds: sourceRequirementIds };
    }
    case 'scenario': {
      const { componentIds, sources } = recordIn(interactions.scenarios);
      return { componentIds, requirementIds: [...new Set(sources.map((s) => s.requirementId))] };
    }
    case 'proposal': {
      const { componentId, targetComponentId } = recordIn(characteristics.proposals);
      return { componentIds: targetComponentId === null ? [componentId] : [componentId, targetComponentId], requirementIds: [] };
    }
    case 'mapping': {
      const { componentIds, target } = recordIn(mapping.mappings);
      return { componentIds, requirementIds: [target.requirementId] };
    }
    case 'cycle':
      return { componentIds: cycleIssues(model).find((c) => c.issue.id === issue.id)!.componentIds, requirementIds: [] };
    case 'reviewer':
      return { componentIds: [], requirementIds: [] };
  }
}

/**
 * Mappings that cited a merged responsibility cite the one it was merged into
 * (following chains), each id once and never in both roles.
 */
function followMerges(mappings: readonly MappingRecord[], changes: readonly ChangeRecord[]): MappingRecord[] {
  const into = new Map<string, string>();
  for (const c of changes) if (c.kind === 'merge_responsibility') into.set(c.subjectIds[0]!, c.subjectIds[1]!);
  if (into.size === 0) return [...mappings];
  const resolve = (id: string) => {
    const seen = new Set<string>();
    while (into.has(id) && !seen.has(id)) {
      seen.add(id);
      id = into.get(id)!;
    }
    return id;
  };
  return mappings.map((m) => {
    const primary = [...new Set(m.primaryResponsibilityIds.map(resolve))];
    const supporting = [...new Set(m.supportingResponsibilityIds.map(resolve))].filter((id) => !primary.includes(id));
    return { ...m, primaryResponsibilityIds: primary, supportingResponsibilityIds: supporting };
  });
}

/** componentIds, unmapped and coverage of the mapping, derived again for the revised model. Also for a model the reviewer changed by hand. */
export function rederive(mappings: readonly MappingRecord[], table: TargetTable, model: RestructuredModel): MappingOutput {
  const owner = new Map<string, string>();
  for (const c of model.components) for (const r of c.responsibilities) if (!owner.has(r.id)) owner.set(r.id, c.id);
  const out = mappings.map((m) => ({
    ...m,
    componentIds: [...new Set([...m.primaryResponsibilityIds, ...m.supportingResponsibilityIds].flatMap((id) => (owner.has(id) ? [owner.get(id)!] : [])))],
  }));
  const mapped = new Set(out.map((m) => targetKey(m.target.requirementId, m.target.criterionIndex)));
  const count = (status: MappingRecord['status']) => out.filter((m) => m.status === status).length;
  const coverage: CoverageSummary = {
    targets: table.keys.length,
    mapped: out.length,
    unmapped: table.keys.length - out.length,
    covered: count('covered'),
    partial: count('partial'),
    notCovered: count('not_covered'),
    systemWide: count('system_wide'),
    unknown: count('unknown'),
    criterionTargets: table.keys.filter((k) => table.refs.get(k)!.criterionIndex !== null).length,
    criterionCovered: out.filter((m) => m.target.criterionIndex !== null && m.status === 'covered').length,
  };
  return { mappings: out, unmapped: table.keys.filter((k) => !mapped.has(k)).map((k) => table.refs.get(k)!), coverage };
}

/**
 * Step 7 (report 4.3.5): one restructure pass. Collects the issues earlier
 * steps left open, unless it is given its issues; one call proposes changes for them, code checks and applies
 * them (core/patch.ts), records each with its reason and issues, and raises the
 * revision; when something changed, a second call maps again the targets that
 * were open or that a new responsibility rests on. Running steps 5-6 again and
 * limiting the passes belong to the pipeline. Does not mutate its arguments.
 */
export async function restructure(
  input: SystemInput,
  analysis: WorkflowAnalysis,
  model: RestructuredModel,
  mapping: MappingOutput,
  interactions: InteractionsOutput,
  characteristics: CharacteristicsOutput,
  options: RestructureOptions,
  deps: Partial<RestructureDeps> = {},
): Promise<RestructureResult> {
  const { artefactDir } = options;
  const answered = options.answered ?? [];
  const assumed = options.assumed ?? [];
  const answers = { answered, assumed };
  const requirementIds = [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints].map((r) => r.id);
  const table = buildTargetTable(input);
  const issues = options.issues === undefined ? collectIssues(analysis, model, mapping, interactions, characteristics, options.settled ?? []) : [...options.issues];
  const settled = options.settled ?? [];
  const earlier = options.earlier ?? [];
  const retired = options.retired ?? [];
  writeArtefact(artefactDir, 'input.json', { input, answered, assumed, settled, earlier, retired, ...(options.issues === undefined ? {} : { issues }), analysis, model, mapping, interactions, characteristics });

  const call = deps.callStructured ?? callStructured;
  let usage: Usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, reasoningTokens: null, cachedTokens: null };
  let latencyMs = 0;
  let calls = 0;
  async function ask(name: string, schema: StructuredCall['schema'], messages: StructuredCall['messages']): Promise<StructuredResult> {
    const response = await call({
      step: STEP,
      name,
      schema,
      messages,
      artefactDir: join(artefactDir, name),
      ...(options.sample === undefined ? {} : { sample: options.sample }),
      ...(options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort }),
      ...(options.useCache === undefined ? {} : { useCache: options.useCache }),
    });
    calls++;
    usage = addUsage(usage, response.usage);
    latencyMs += response.latencyMs;
    return response;
  }

  const findings: Finding[] = [];
  const idByRecord = new Map<string, string>();
  const attach = (list: StepFinding[]) => {
    for (const { record, ...rest } of list) {
      const recordId = record === null ? undefined : idByRecord.get(record);
      findings.push(recordId === undefined ? rest : { ...rest, recordId });
    }
  };

  const normalized: { patch: Partial<Record<PatchList, unknown[] | null>>; mappings: unknown[] } = { patch: {}, mappings: [] };
  let revised: RestructuredModel = model;
  let mappings: MappingRecord[] = mapping.mappings;
  const changes: ChangeRecord[] = [];
  const questions: BaQuestion[] = [];
  let changed = false;

  if (model.components.length === 0) {
    attach([emptyInput()]);
  } else if (issues.length > 0) {
    const ids = {
      componentIds: model.components.map((c) => c.id),
      operationIds: analysis.operations.map((o) => o.id),
      responsibilityIds: model.components.flatMap((c) => c.responsibilities.map((r) => r.id)),
      relationshipIds: model.relationships.map((r) => r.id),
      requirementIds,
      issueIds: issues.map((i) => i.id),
    };
    const first = await ask('patch', buildPatchSchema(ids, issues.some((i) => i.source === 'reviewer')), buildPatchMessages(input, answers, analysis, model, issues, settled, earlier));
    findings.push(...first.findings);
    if (first.ok) {
      const lists = normalizePatch(first.data, { ...ids, componentIds: [...ids.componentIds, ...NEW_KEYS] });
      normalized.patch = lists;
      const missing = PATCH_LISTS.filter((list) => lists[list] === null);
      // A missing list is read as empty unless every list is missing: then the answer is not a patch.
      if (missing.length === PATCH_LISTS.length) {
        attach([notAList('newComponents')]);
      } else {
        const filled = Object.fromEntries(PATCH_LISTS.map((list) => [list, lists[list] ?? []])) as Record<PatchList, unknown[]>;
        const numbers = [...ids.componentIds, ...retired].map((id) => Number(/^C(\d+)$/.exec(id)?.[1] ?? 0));
        const checked = checkPatch(filled, {
          componentIds: new Set(ids.componentIds),
          operationIds: new Set(ids.operationIds),
          responsibilities: new Map(model.components.flatMap((c) => c.responsibilities.map((r) => [r.id, r]))),
          requirementIds: new Set(requirementIds),
          relationships: model.relationships,
          issueIds: new Set(ids.issueIds),
          cycleIds: new Set(issues.filter((i) => i.source === 'cycle').map((i) => i.id)),
          reviewerIds: new Set(issues.filter((i) => i.source === 'reviewer').map((i) => i.id)),
          nextComponent: Math.max(0, ...numbers) + 1,
        });
        const ops = checked.planned.filter((p) => p.op !== null);
        const applied = applyPatch(revised, ops.map((p) => p.op!), retired);
        const late: StepFinding[] = [];
        let opIndex = 0;
        for (const plan of checked.planned) {
          if (plan.op === null) {
            const id = `CHG${changes.length + 1}`;
            idByRecord.set(plan.at, id);
            changes.push({ id, kind: plan.question === null ? 'decline' : 'ask_ba', subjectIds: [plan.declined!], reason: plan.reason, issueIds: plan.issueIds });
            if (plan.question !== null) {
              const issue = issues.find((i) => i.id === plan.declined)!;
              questions.push({ issueId: issue.id, issueText: issue.text, question: plan.question, ...aboutIssue(issue, model, mapping, interactions, characteristics) });
            }
            continue;
          }
          const outcome = applied.outcomes[opIndex++]!;
          if (outcome.status === 'rejected') {
            late.push({ ...rejected(plan.at, outcome.reason), record: null });
            continue;
          }
          const id = `CHG${changes.length + 1}`;
          idByRecord.set(plan.at, id);
          changes.push({ id, kind: plan.op.op, subjectIds: outcome.subjectIds, reason: plan.reason, issueIds: plan.issueIds });
          for (const dropped of outcome.droppedRelationshipIds) {
            changes.push({ id: `CHG${changes.length + 1}`, kind: 'drop_relationship', subjectIds: [dropped, outcome.subjectIds[0]!], reason: `Its component ${outcome.subjectIds[0]} was removed.`, issueIds: plan.issueIds });
          }
        }
        // A component of the model that this pass emptied is removed by code (the LLM has no list for it, see PATCH_LISTS).
        const before = new Map(model.components.map((c) => [c.id, c]));
        const emptied = applied.model.components.filter((c) => {
          const old = before.get(c.id);
          return old !== undefined && c.operationIds.length === 0 && c.responsibilities.length === 0 && (old.operationIds.length > 0 || old.responsibilities.length > 0);
        });
        const removal = applyPatch(applied.model, emptied.map((c) => ({ op: 'remove_component' as const, componentId: c.id })));
        emptied.forEach((c, i) => {
          const outcome = removal.outcomes[i]!;
          if (outcome.status !== 'applied') return;
          const issueIds = [...new Set(changes.filter((ch) => ch.subjectIds.includes(c.id)).flatMap((ch) => ch.issueIds))];
          changes.push({ id: `CHG${changes.length + 1}`, kind: 'remove_component', subjectIds: [c.id], reason: `This pass moved or merged every operation and responsibility of ${c.name} elsewhere, so the component was removed.`, issueIds });
          for (const dropped of outcome.droppedRelationshipIds) {
            changes.push({ id: `CHG${changes.length + 1}`, kind: 'drop_relationship', subjectIds: [dropped, c.id], reason: `Its component ${c.id} was removed.`, issueIds });
          }
        });
        // Findings of a change that was not applied lose their record id.
        attach(checked.findings.map((f) => (f.record !== null && !idByRecord.has(f.record) ? { ...f, record: null } : f)));
        attach(late);
        changed = changes.some((c) => c.kind !== 'decline' && c.kind !== 'ask_ba');
        revised = { revision: model.revision + (changed ? 1 : 0), ...removal.model };
        mappings = followMerges(mappings, changes);
        for (const plan of checked.planned) {
          if (plan.op?.op !== 'add_component' || !idByRecord.has(plan.at)) continue;
          const added = revised.components.find((c) => c.id === (plan.op as { id: string }).id);
          if (added && added.kind === 'component' && added.operationIds.length === 0 && added.responsibilities.length === 0) attach([emptyComponent(plan.at, added.id)]);
        }
      }
    }

    if (changed) {
      const said = (kinds: ChangeRecord['kind'][]) => new Set(changes.filter((c) => kinds.includes(c.kind)).map((c) => c.subjectIds[0]!));
      const [stated, reworded] = [said(['add_responsibility', 'edit_responsibility']), said(['edit_responsibility'])];
      const cited = new Set(revised.components.flatMap((c) => c.responsibilities.filter((r) => stated.has(r.id)).flatMap((r) => r.sourceRequirementIds)));
      const mappedKeys = new Set(mappings.map((m) => targetKey(m.target.requirementId, m.target.criterionIndex)));
      // Nobody has judged a mapping since the reviewer changed by hand what it rests on (ADR 0023), also one that is covered.
      // What rests on a responsibility that is said anew is judged again too.
      const rests = (m: MappingRecord) => [...m.primaryResponsibilityIds, ...m.supportingResponsibilityIds].some((id) => reworded.has(id));
      const openKeys = new Set(mappings.filter((m) => OPEN.has(m.status) || m.judgedBeforeEdit === true || options.named?.includes(m.id) || rests(m)).map((m) => targetKey(m.target.requirementId, m.target.criterionIndex)));
      const targets = table.keys.filter((key) => openKeys.has(key) || !mappedKeys.has(key) || cited.has(table.refs.get(key)!.requirementId));
      const responsibilityIds = revised.components.flatMap((c) => c.responsibilities.map((r) => r.id));
      if (targets.length > 0 && responsibilityIds.length > 0) {
        const second = await ask('remap', buildRemapSchema(targets, responsibilityIds), buildRemapMessages(input, answers, analysis, revised, targets));
        findings.push(...second.findings);
        if (second.ok) {
          const records = normalizeMappings(second.data, { targetKeys: targets, responsibilityIds });
          if (records === null) {
            attach([notAList('mappings')]);
          } else {
            normalized.mappings = records;
            const checkedRemap = checkRemap(records, { targetKeys: new Set(targets), responsibilityIds: new Set(responsibilityIds) });
            let nextId = Math.max(0, ...mappings.map((m) => Number(/^M(\d+)$/.exec(m.id)?.[1] ?? 0))) + 1;
            const replaced = new Map<string, MappingRecord>();
            for (const { index, record } of checkedRemap.kept) {
              const earlier = mappings.find((m) => targetKey(m.target.requirementId, m.target.criterionIndex) === record.target);
              const id = earlier?.id ?? `M${nextId++}`;
              idByRecord.set(`/mappings/${index}`, id);
              replaced.set(record.target, {
                id,
                target: table.refs.get(record.target)!,
                status: record.status,
                primaryResponsibilityIds: record.primaryResponsibilityIds,
                supportingResponsibilityIds: record.supportingResponsibilityIds,
                componentIds: [],
                uncovered: record.uncovered,
              });
            }
            attach(checkedRemap.findings);
            attach(targets.filter((key) => !replaced.has(key)).map(notRemapped));
            const byKey = new Map(mappings.map((m) => [targetKey(m.target.requirementId, m.target.criterionIndex), m]));
            for (const [key, record] of replaced) byKey.set(key, record);
            mappings = table.keys.flatMap((key) => (byKey.has(key) ? [byKey.get(key)!] : []));
          }
        }
      }
    }

    const answeredIssues = new Set(changes.flatMap((c) => c.issueIds));
    attach(issues.filter((i) => !answeredIssues.has(i.id)).map((i) => openIssue(i.id)));
  }

  const answeredIssues = new Set(changes.flatMap((c) => c.issueIds));
  const output: RestructureOutput = {
    model: revised,
    mapping: rederive(mappings, table, revised),
    issues,
    changes,
    openIssueIds: model.components.length === 0 ? [] : issues.filter((i) => !answeredIssues.has(i.id)).map((i) => i.id),
    questions,
  };
  writeArtefact(artefactDir, 'normalized.json', normalized);
  writeArtefact(artefactDir, 'output.json', { ...output, calls });
  writeArtefact(artefactDir, 'findings.json', findings);
  return { ok: !findings.some((f) => f.severity === 'blocking'), changed, applied: changeLines(changes, model, revised, analysis), output, findings, usage, latencyMs, calls };
}
