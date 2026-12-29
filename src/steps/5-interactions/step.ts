import { join } from 'node:path';
import type { AnsweredClarification } from '../../contracts/clarification.js';
import type { ComponentCandidate, ComponentsOutput } from '../../contracts/components.js';
import type { Finding } from '../../contracts/finding.js';
import type { SystemInput } from '../../contracts/input.js';
import { BEFORE_EDIT, type ConcernRecord, type InteractionRecord, type InteractionsOutput, type ScenarioRecord } from '../../contracts/interactions.js';
import type { MappingOutput } from '../../contracts/mapping.js';
import type { ChangeRecord, SettledIssue } from '../../contracts/restructure.js';
import type { WorkflowAnalysis } from '../../contracts/workflows.js';
import { writeArtefact } from '../../core/artefacts.js';
import { mergedInto } from '../../core/patch.js';
import type { ReasoningEffort } from '../../llm/config.js';
import { callStructured, type StructuredCall, type StructuredResult, type Usage } from '../../llm/structured.js';
import { buildConcernsSchema, buildModesSchema, buildRecheckedConcernsSchema, buildRecheckedScenariosSchema, buildRelationshipsSchema, buildScenariosSchema, buildSourceTable, type LlmConcern } from './contract.js';
import { normalizeConcerns, normalizeModes, normalizeRecheckedConcerns, normalizeRecheckedScenarios, normalizeRelationships, normalizeScenarios } from './normalize.js';
import { buildConcernsMessages, buildModesMessages, buildRecheckedConcernsMessages, buildRecheckedScenariosMessages, buildRelationshipsMessages, buildScenariosMessages } from './prompt.js';
import { type Checked, checkConcerns, checkGraph, checkModes, checkRecheckedConcerns, checkRecheckedScenarios, checkRelationships, checkScenarios, checkSize, emptyInput, type ListName, notAList, type StepFinding, unusedRelationship, workflowNotWalked } from './rules.js';

const STEP = '5-interactions';

/**
 * The step 5 run on the previous revision and the pass of step 7 after it, given on a recheck. Only what the pass
 * touched is judged again; every other scenario and concern is carried over, and all keep their ids (ADR 0018).
 */
export interface PreviousInteractions {
  output: InteractionsOutput;
  /** The `concernCount` of that run. */
  concernCount: number;
  /** The change log of the pass, with its declined and asked issues. */
  changes: readonly ChangeRecord[];
  /** What the pass changed, a line per change in plain words, for the prompts. */
  applied: readonly string[];
  /**
   * Given when there was no pass: the reviewer changed the model by hand (ADR 0023). `components`: those of the previous
   * revision. Nobody is asked then; every record is carried over, and those the edits touched say so (`judgedBeforeEdit`).
   */
  byHand?: { components: readonly ComponentCandidate[] };
}

export interface InteractionsOptions {
  /** Questions the Solution Architect has already answered. */
  answered?: readonly AnsweredClarification[];
  /** Answers the pipeline assumed for questions the Solution Architect has not answered (pipeline/answers.ts); never the Solution Architect's. */
  assumed?: readonly AnsweredClarification[];
  /**
   * The relationships of the current model, for a recheck after step 7: the
   * relationships call is skipped and the scenario and concern calls walk
   * through these, keeping their ids. Absent on the first pass.
   */
  relationships?: readonly InteractionRecord[];
  /**
   * The ids of `relationships` that the last pass of step 7 added. Its answer has no room for a mode (ADR 0005), so
   * one more call judges the mode of those that are 'unknown'. Absent or empty: no such call.
   */
  addedRelationshipIds?: readonly string[];
  /** The run on the previous revision. Given next to `relationships`, only what the last pass touched is judged again (see PreviousInteractions). */
  previous?: PreviousInteractions;
  /** Issues earlier passes declined or asked the Solution Architect about; the scenario and concern calls do not raise them again. */
  settled?: readonly SettledIssue[];
  /** Where this step's artefacts go; every call gets its own sub-directory. */
  artefactDir: string;
  /** Distinguishes repeated runs of the same prompt in the cache. */
  sample?: number;
  reasoningEffort?: ReasoningEffort;
  /** Passed to the wrapper; false forces new calls (measurements). */
  useCache?: boolean;
}

/** Test seam only. */
export interface InteractionsDeps {
  callStructured: typeof callStructured;
}

export interface InteractionsResult {
  /** False when some finding is blocking. */
  ok: boolean;
  /** On a recheck the lists are complete too: what was judged again and what was carried over. */
  output: InteractionsOutput;
  /**
   * The scenarios and concerns this run judged; a recheck carries the others over. After an edit by hand: the scenarios that
   * are not known to be covered any more. Either way a decision an earlier pass took on them no longer holds.
   */
  judgedIds: string[];
  /** Concern ids given out since the first analysis, also to concerns resolved since: no id is used twice. */
  concernCount: number;
  findings: Finding[];
  /** Summed over all calls. */
  usage: Usage;
  /** Summed over all calls. */
  latencyMs: number;
  /** Number of callStructured calls made. */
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

/** The issues the applied changes of a pass claim to answer; a declined or asked one is not among them. */
const claimedBy = (changes: readonly ChangeRecord[]) => new Set(changes.filter((c) => c.kind !== 'decline' && c.kind !== 'ask_ba').flatMap((c) => c.issueIds));

const TAKES_AWAY: readonly ChangeRecord['kind'][] = ['move_operation', 'move_responsibility', 'merge_responsibility'];

/**
 * The scenarios a pass touched: those a change claims to answer, and those a change may have broken, because a component
 * in them lost an operation or a responsibility or is gone, or a dependency in them was dropped. On a comment of the reviewer
 * also because a dependency in them, or a responsibility of such a component, is said anew. What only adds breaks none.
 * And those an edit by hand touched before the pass, which nobody has walked since.
 */
export function touchedScenarios(previous: PreviousInteractions, components: ComponentsOutput['components'], relationships: readonly InteractionRecord[]): ScenarioRecord[] {
  const claimed = claimedBy(previous.changes);
  // The third subject is the component it was taken from; of a responsibility said anew the second is its component (core/patch.ts).
  const lost = new Set(previous.changes.flatMap((c) => (TAKES_AWAY.includes(c.kind) ? [c.subjectIds[2]] : c.kind === 'edit_responsibility' ? [c.subjectIds[1]] : [])));
  const present = new Set([...components.map((c) => c.id), ...relationships.map((r) => r.id)]);
  const reworded = new Set(previous.changes.filter((c) => c.kind === 'edit_relationship').map((c) => c.subjectIds[0]));
  return previous.output.scenarios.filter((s) => claimed.has(s.id) || s.judgedBeforeEdit === true || s.componentIds.some((id) => lost.has(id)) || s.relationshipIds.some((id) => reworded.has(id)) || [...s.componentIds, ...s.relationshipIds].some((id) => !present.has(id)));
}

/** What the edits of the reviewer did to what a scenario or a concern names, for the judgement that rests on it. */
interface Edited {
  /** Something these components held is held by none of them any more, one of them is gone, or so is one of these dependencies. */
  lost(componentIds: readonly string[], relationshipIds: readonly string[]): boolean;
  /** What it says of the component, responsibility or dependency is there no longer in these words or in this place. */
  reworded(id: string): boolean;
  /** This, or something came to the component or to a dependency of it. A name, a purpose or a label counts for nothing. */
  changed(id: string): boolean;
}

/** `now`: the component one is part of after the merges. */
function editedBy(before: PreviousInteractions, was: readonly ComponentCandidate[], is: readonly ComponentCandidate[], relationships: readonly InteractionRecord[], now: (id: string) => string): Edited {
  const words = (list: readonly ComponentCandidate[]) => new Map(list.flatMap((c) => c.responsibilities.map((r) => [r.id, r.text])));
  const [said, says] = [words(was), words(is)];
  const otherWords = (id: string) => said.has(id) && says.get(id) !== said.get(id);
  const holdings = (list: readonly ComponentCandidate[]) => new Map(list.map((c) => [c.id, [...c.operationIds, ...c.responsibilities.map((r) => r.id)]]));
  const [had, has] = [holdings(was), holdings(is)];

  const links = before.output.relationships;
  const kept = new Map(relationships.map((r) => [r.id, r]));
  const dropped = new Map(links.filter((r) => !kept.has(r.id)).map((r) => [r.id, r]));
  const restated = new Set(links.filter((r) => r.capability !== kept.get(r.id)?.capability).map((r) => r.id));
  /** Its two ends are one component now, or another dependency links them. */
  const carried = ({ from, to }: InteractionRecord) => now(from) === now(to) || relationships.some((r) => r.from === now(from) && r.to === now(to));
  const same = (a: InteractionRecord, b: InteractionRecord | undefined) => a.from === b?.from && a.to === b.to && a.capability === b.capability;
  const ends = new Set([...links.filter((r) => !same(r, kept.get(r.id))), ...relationships.filter((r) => !links.some((l) => l.id === r.id))].flatMap((r) => [r.from, r.to]));

  const lost = (componentIds: readonly string[], relationshipIds: readonly string[]) => {
    const held = new Set(componentIds.flatMap((id) => has.get(now(id)) ?? []));
    return componentIds.some((id) => !has.has(now(id)) || had.get(id)?.some((x) => !held.has(x))) || relationshipIds.some((id) => dropped.has(id) && !carried(dropped.get(id)!));
  };
  const reworded = (id: string) => otherWords(id) || restated.has(id) || (had.has(id) && (now(id) !== id || had.get(id)!.some((x) => otherWords(x) || !has.get(id)?.includes(x))));
  return { lost, reworded, changed: (id) => reworded(id) || ends.has(id) || (has.get(id) ?? []).some((x) => !had.get(id)?.includes(x)) };
}

/**
 * Step 5 (report 4.3.4): three calls in a row. The first states the dependencies
 * between the step 3 components, the second walks through representative
 * scenarios against them, the third reviews responsibilities and boundaries.
 * Code assigns every id, checks every reference per record and derives the
 * workflows a dependency serves, the dependencies inside each scenario, the
 * owners of the responsibilities a concern names, the workflows no scenario
 * walks through and the dependencies no scenario uses. Given `relationships`
 * (a recheck after step 7), the first call is skipped and those dependencies
 * are walked through with their ids, after one small call has judged the mode of
 * the ones step 7 added. Given `previous` too, the second call walks again only the
 * scenarios the pass touched, if any, and the third checks only the concerns it
 * claims to answer and what its changes caused. After an edit by hand (`previous.byHand`)
 * no call is made at all. Does not mutate its arguments.
 */
export async function analyseInteractions(
  input: SystemInput,
  analysis: WorkflowAnalysis,
  components: ComponentsOutput,
  mapping: MappingOutput,
  options: InteractionsOptions,
  deps: Partial<InteractionsDeps> = {},
): Promise<InteractionsResult> {
  const { artefactDir, previous } = options;
  const answered = options.answered ?? [];
  const assumed = options.assumed ?? [];
  const answers = { answered, assumed };
  const componentIds = components.components.map((c) => c.id);
  const operationIds = analysis.operations.map((o) => o.id);
  const workflowIds = analysis.workflows.map((w) => w.id);
  const requirementIds = [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints].map((r) => r.id);
  const responsibilityIds = components.components.flatMap((c) => c.responsibilities.map((r) => r.id));
  const sources = buildSourceTable(input);
  const addedIds = options.addedRelationshipIds ?? [];
  writeArtefact(artefactDir, 'input.json', {
    input, answered, assumed, analysis, components, mapping,
    ...(options.relationships === undefined ? {} : { relationships: options.relationships }),
    ...(addedIds.length === 0 ? {} : { addedRelationshipIds: addedIds }),
    ...(previous === undefined ? {} : { previous }),
    ...(options.settled === undefined ? {} : { settled: options.settled }),
  });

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

  /** `modes` only when that call was made. */
  const normalized: Partial<Record<ListName, unknown[]>> = { relationships: [], scenarios: [], concerns: [] };
  /** One call: ask, normalize, check. Null when the step has to stop. */
  async function round<T>(
    name: ListName,
    schema: StructuredCall['schema'],
    messages: StructuredCall['messages'],
    normalize: (data: Record<string, unknown> | undefined) => unknown[] | null,
    check: (records: unknown[]) => { kept: Checked<T>[]; findings: StepFinding[] },
    idOf: (record: T, position: number) => string,
  ): Promise<{ kept: Checked<T>[]; ids: string[]; findings: StepFinding[] } | null> {
    const response = await ask(name, schema, messages);
    findings.push(...response.findings);
    if (!response.ok) return null;
    const records = normalize(response.data);
    if (records === null) {
      attach([notAList(name)]);
      return null;
    }
    normalized[name] = records;
    const checked = check(records);
    const ids = checked.kept.map(({ index, record }, position) => {
      const id = idOf(record, position);
      idByRecord.set(`/${name}/${index}`, id);
      return id;
    });
    return { ...checked, ids };
  }

  const relationships: InteractionRecord[] = [];
  let scenarios: ScenarioRecord[] = [];
  let concerns: ConcernRecord[] = [];
  const judgedIds: string[] = [];
  let concernCount = previous?.concernCount ?? 0;

  /** The modes call: sets the judged modes in `relationships`. Without them the step can go on (they stay 'unknown'), so nothing of this call blocks. */
  async function judgeModes(ids: string[]): Promise<void> {
    const response = await ask('modes', buildModesSchema(ids), buildModesMessages(input, answers, analysis, components, relationships, ids));
    findings.push(...response.findings.map((f): Finding => (f.severity === 'blocking' ? { ...f, severity: 'warning' } : f)));
    const records = response.ok ? normalizeModes(response.data, ids) : [];
    if (records === null) attach([notAList('modes')]);
    normalized.modes = records ?? [];
    const checked = checkModes(normalized.modes, ids);
    attach(checked.findings);
    const judged = new Map(checked.kept.map(({ record }) => [record.relationshipId, record.mode]));
    for (const r of relationships) r.mode = judged.get(r.id) ?? r.mode;
  }

  /** The dependencies whose two ends both take part. */
  const inside = (ids: readonly string[]) => relationships.filter((r) => ids.includes(r.from) && ids.includes(r.to)).map((r) => r.id);

  /** The scenarios call of the first analysis. False when the step has to stop. */
  async function walkScenarios(): Promise<boolean> {
    const answer = await round(
      'scenarios',
      buildScenariosSchema(workflowIds, sources.keys, componentIds),
      buildScenariosMessages(input, answers, analysis, components, relationships, options.settled ?? []),
      (data) => normalizeScenarios(data, { workflowIds, sourceKeys: sources.keys, componentIds }),
      (records) => checkScenarios(records, { workflowIds: new Set(workflowIds), sourceKeys: new Set(sources.keys), componentIds: new Set(componentIds) }),
      (_record, position) => `S${position + 1}`,
    );
    if (answer === null) return false;
    scenarios = answer.kept.map(({ record }, position) => ({
      id: answer.ids[position]!,
      name: record.name,
      workflowId: record.workflowId,
      kind: record.kind,
      sources: record.sources.map((key) => sources.refs.get(key)!),
      componentIds: record.componentIds,
      relationshipIds: inside(record.componentIds),
      walkthrough: record.walkthrough,
      status: record.status,
      uncovered: record.uncovered,
      assumptions: record.assumptions,
    }));
    judgedIds.push(...answer.ids);
    attach(answer.findings);
    return true;
  }

  const owner = new Map<string, string>();
  for (const c of components.components) for (const r of c.responsibilities) if (!owner.has(r.id)) owner.set(r.id, c.id);
  const toConcern = (id: string, record: LlmConcern): ConcernRecord => ({
    id,
    kind: record.kind,
    componentIds: [...new Set([...record.componentIds, ...record.responsibilityIds.flatMap((r) => (owner.has(r) ? [owner.get(r)!] : []))])],
    responsibilityIds: record.responsibilityIds,
    sourceRequirementIds: record.requirementIds,
    description: record.description,
  });

  /** The concerns call of the first analysis. */
  async function reviewConcerns(): Promise<void> {
    const answer = await round(
      'concerns',
      buildConcernsSchema(componentIds, responsibilityIds, requirementIds),
      buildConcernsMessages(input, answers, analysis, components, mapping, relationships, scenarios, options.settled ?? []),
      (data) => normalizeConcerns(data, { componentIds, responsibilityIds, requirementIds }),
      (records) => checkConcerns(records, { componentIds: new Set(componentIds), responsibilityIds: new Set(responsibilityIds), requirementIds: new Set(requirementIds) }),
      () => `CN${++concernCount}`,
    );
    if (answer === null) return;
    concerns = answer.kept.map(({ record }, position) => toConcern(answer.ids[position]!, record));
    judgedIds.push(...answer.ids);
    attach(answer.findings);
  }

  const now = mergedInto(previous?.changes ?? []);

  /** The records of the previous revision as they were, without the ids of what is gone. */
  function carryOver(before: PreviousInteractions): void {
    const present = (ids: readonly string[]) => [...new Set(ids.map(now))].filter((id) => componentIds.includes(id));
    scenarios = before.output.scenarios.map((s) => ({ ...s, componentIds: present(s.componentIds), relationshipIds: inside(present(s.componentIds)) }));
    concerns = before.output.concerns.map((c) => ({ ...c, componentIds: present(c.componentIds), responsibilityIds: c.responsibilityIds.filter((id) => owner.has(id)) }));
  }

  /** Marks what the edits of the reviewer touched; a covered scenario that rests on something they took away is not known to be covered any more. */
  function markEdited(before: PreviousInteractions, was: readonly ComponentCandidate[]): void {
    const { lost, reworded, changed } = editedBy(before, was, components.components, relationships, now);
    scenarios = scenarios.map((s, i) => {
      const { componentIds, relationshipIds } = before.output.scenarios[i]!;
      if (s.status === 'covered' && lost(componentIds, relationshipIds)) {
        judgedIds.push(s.id);
        return { ...s, status: 'unknown', uncovered: BEFORE_EDIT, judgedBeforeEdit: true };
      }
      // An open one may have been answered by what was added.
      return [...componentIds, ...relationshipIds].some(s.status === 'covered' ? reworded : changed) ? { ...s, judgedBeforeEdit: true } : s;
    });
    concerns = concerns.map((c, i) => {
      const { componentIds, responsibilityIds } = before.output.concerns[i]!;
      return [...componentIds, ...responsibilityIds].some(changed) ? { ...c, judgedBeforeEdit: true } : c;
    });
  }

  /** The scenarios call of a recheck, not made when the pass touched none. False when the step has to stop. */
  async function rewalkScenarios(before: PreviousInteractions): Promise<boolean> {
    const scenarioIds = touchedScenarios(before, components.components, relationships).map((s) => s.id);
    if (scenarioIds.length === 0) return true;
    const answer = await round(
      'scenarios',
      buildRecheckedScenariosSchema(scenarioIds, componentIds),
      buildRecheckedScenariosMessages(input, answers, analysis, components, relationships, scenarios.filter((s) => scenarioIds.includes(s.id)), before.applied),
      (data) => normalizeRecheckedScenarios(data, { scenarioIds, componentIds }),
      (records) => checkRecheckedScenarios(records, { scenarioIds, componentIds: new Set(componentIds) }),
      (record) => record.scenarioId,
    );
    if (answer === null) return false;
    const walks = new Map(answer.kept.map(({ record: { scenarioId, ...walk } }) => [scenarioId, walk]));
    scenarios = scenarios.map((s) => {
      const walk = walks.get(s.id);
      const { judgedBeforeEdit: _, ...situation } = s;
      return walk === undefined ? s : { ...situation, ...walk, relationshipIds: inside(walk.componentIds) };
    });
    judgedIds.push(...answer.ids);
    attach(answer.findings);
    return true;
  }

  /** The concerns call of a recheck. A concern it is asked about and does not return is resolved. */
  async function recheckConcerns(before: PreviousInteractions): Promise<void> {
    const claimed = claimedBy(before.changes);
    // Said anew on a comment of the reviewer: what a concern says of the record, or of its component, may hold no more.
    const anew = new Set(before.changes.filter((c) => c.kind === 'edit_responsibility' || c.kind === 'edit_relationship').flatMap((c) => c.subjectIds));
    const toCheck = concerns.filter((c) => claimed.has(c.id) || c.judgedBeforeEdit === true || [...c.responsibilityIds, ...c.componentIds].some((id) => anew.has(id)));
    const concernIds = toCheck.map((c) => c.id);
    const answer = await round(
      'concerns',
      buildRecheckedConcernsSchema(concernIds, componentIds, responsibilityIds, requirementIds),
      buildRecheckedConcernsMessages(input, answers, analysis, components, mapping, relationships, scenarios, toCheck, before.applied, options.settled ?? []),
      (data) => normalizeRecheckedConcerns(data, { concernIds, componentIds, responsibilityIds, requirementIds }),
      (records) => checkRecheckedConcerns(records, { concernIds, componentIds: new Set(componentIds), responsibilityIds: new Set(responsibilityIds), requirementIds: new Set(requirementIds) }),
      (record) => record.concernId ?? `CN${++concernCount}`,
    );
    if (answer === null) return;
    const judged = answer.kept.map(({ record }, position) => toConcern(answer.ids[position]!, record));
    // One that came back in a record that does not fit the contract was not judged, but not resolved either.
    const returned = new Set(normalized.concerns!.map((record) => (record as { concernId?: unknown } | null)?.concernId));
    const left = concerns.filter((c) => !concernIds.includes(c.id) || returned.has(c.id));
    concerns = [...left.map((c) => judged.find((j) => j.id === c.id) ?? c), ...judged.filter((j) => !concernIds.includes(j.id))];
    judgedIds.push(...answer.ids);
    attach(answer.findings);
  }

  if (componentIds.length === 0 || operationIds.length === 0) {
    attach([emptyInput(componentIds.length === 0 ? 'component' : 'operation')]);
  } else {
    /** Each relationship with its position in its list; null when the relationships call failed. */
    let listed: { index: number; id: string }[] | null = null;
    if (options.relationships !== undefined) {
      options.relationships.forEach((r, index) => {
        relationships.push(structuredClone(r));
        idByRecord.set(`/relationships/${index}`, r.id);
      });
      listed = options.relationships.map((r, index) => ({ index, id: r.id }));
      const toJudge = relationships.filter((r) => addedIds.includes(r.id) && r.mode === 'unknown').map((r) => r.id);
      if (toJudge.length > 0) await judgeModes(toJudge);
    } else {
      const first = await round(
        'relationships',
        buildRelationshipsSchema(componentIds, operationIds, requirementIds),
        buildRelationshipsMessages(input, answers, analysis, components),
        (data) => normalizeRelationships(data, { componentIds, operationIds, requirementIds }),
        (records) => checkRelationships(records, { componentIds: new Set(componentIds), operationIds: new Set(operationIds), requirementIds: new Set(requirementIds) }),
        (_record, position) => `REL${position + 1}`,
      );
      if (first !== null) {
        const workflowsOf = (ops: readonly string[]) => analysis.workflows.filter((w) => w.operationIds.some((id) => ops.includes(id))).map((w) => w.id);
        first.kept.forEach(({ record }, position) => {
          relationships.push({
            id: first.ids[position]!,
            from: record.from,
            to: record.to,
            capability: record.capability,
            sourceRequirementIds: record.requirementIds,
            basis: record.basis,
            mode: record.mode,
            rationale: record.rationale,
            operationIds: record.operationIds,
            workflowIds: workflowsOf(record.operationIds),
          });
        });
        attach(first.findings);
        listed = first.kept.map(({ index }, position) => ({ index, id: first.ids[position]! }));
      }
    }
    if (listed !== null) {
      // On a recheck every record is carried over first and replaced when it is judged again: a call that fails leaves the lists complete.
      if (previous !== undefined) carryOver(previous);
      if (previous?.byHand !== undefined) markEdited(previous, previous.byHand.components);
      if (previous === undefined ? await walkScenarios() : previous.byHand !== undefined || (await rewalkScenarios(previous))) {
        const walked = new Set(scenarios.map((s) => s.workflowId));
        attach(workflowIds.filter((id) => !walked.has(id)).map(workflowNotWalked));
        const used = new Set(scenarios.flatMap((s) => s.relationshipIds));
        attach(listed.flatMap(({ index, id }) => (used.has(id) ? [] : [unusedRelationship(index, id)])));
        // The concerns schema needs a non-empty responsibility list; without one the call is skipped.
        if (responsibilityIds.length > 0 && previous?.byHand === undefined) await (previous === undefined ? reviewConcerns() : recheckConcerns(previous));
      }
    }
  }

  attach(checkGraph(components.components, relationships));
  attach(checkSize(components.components));

  const output: InteractionsOutput = { relationships, scenarios, concerns };
  writeArtefact(artefactDir, 'normalized.json', normalized);
  writeArtefact(artefactDir, 'output.json', { ...output, calls });
  writeArtefact(artefactDir, 'findings.json', findings);
  return { ok: !findings.some((f) => f.severity === 'blocking'), output, judgedIds, concernCount, findings, usage, latencyMs, calls };
}
