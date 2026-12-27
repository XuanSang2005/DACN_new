import { join } from 'node:path';
import type { AnsweredClarification } from '../../contracts/clarification.js';
import type { Finding } from '../../contracts/finding.js';
import type { SystemInput } from '../../contracts/input.js';
import type { DataRecord, OperationRecord, RuleRecord, SourceRef, WorkflowAnalysis, WorkflowRecord } from '../../contracts/workflows.js';
import { writeArtefact } from '../../core/artefacts.js';
import type { ReasoningEffort } from '../../llm/config.js';
import { callStructured, type StructuredCall, type StructuredResult, type Usage } from '../../llm/structured.js';
import { buildDataPolicySchema, buildOperationsSchema, buildSourceTable, buildWorkflowsSchema, functionalKeys, type KeptOperation, type LlmDataPolicy, type LlmWorkflow, type SourceTable } from './contract.js';
import { fold, normalizeDataPolicies, normalizeOperations, normalizeWorkflows } from './normalize.js';
import { type Answers, buildDataPolicyMessages, buildOperationsMessages, buildWorkflowsMessages, type Described, type OperationsScope } from './prompt.js';
import { checkDataPolicies, checkOperations, checkWorkflows, emptyResult, notAList, orphanOperation, policiesNotAList, policyMissing, type StepFinding, uncoveredRequirement } from './rules.js';

const STEP = '2-workflows';
const DEFAULT_BATCH_SIZE = 20;

export interface WorkflowsOptions {
  /** Questions the Solution Architect has answered, in the Solution Architect's own words. */
  answered?: readonly AnsweredClarification[];
  /** Answers the pipeline assumed (the recommended option) for questions the Solution Architect has not answered yet. */
  assumed?: readonly AnsweredClarification[];
  /** Where this step's artefacts go; every call gets its own sub-directory. */
  artefactDir: string;
  /** Distinguishes repeated runs of the same prompt in the cache. */
  sample?: number;
  reasoningEffort?: ReasoningEffort;
  /** Passed to the wrapper; false forces new calls (measurements). */
  useCache?: boolean;
  /** Functional requirements per operations call. Default 20. Non-functional requirements and constraints always go in one call. */
  batchSize?: number;
}

/** Test seam only. */
export interface WorkflowsDeps {
  callStructured: typeof callStructured;
}

export interface WorkflowsResult {
  /** False when some finding is blocking. */
  ok: boolean;
  output: WorkflowAnalysis;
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

const unique = <T>(items: T[]): T[] => [...new Set(items)];

interface KeptWorkflow {
  id: string;
  record: LlmWorkflow;
}

/** Data names and rule texts of the kept operations, each once (first spelling wins), for the next call. */
function describedSoFar(operations: readonly KeptOperation[]): Described {
  const once = (texts: string[]) => {
    const seen = new Map<string, string>();
    for (const text of texts) if (!seen.has(fold(text))) seen.set(fold(text), text);
    return [...seen.values()];
  };
  return { operations, dataNames: once(operations.flatMap((op) => [...op.reads, ...op.writes])), ruleTexts: once(operations.flatMap((op) => op.rules)) };
}

/** One operations call: which requirements it describes and which source keys it may cite. */
interface OperationsCall {
  name: string;
  scope: OperationsScope;
  batch: string[];
  keys: string[];
}

/** Functional requirements in batches, then one call for all non-functional requirements and constraints. */
function planOperationsCalls(input: SystemInput, table: SourceTable, batchSize: number): OperationsCall[] {
  const plan: OperationsCall[] = [];
  const functional = input.functional_requirements.map((r) => r.id);
  const keys = functionalKeys(input, table);
  for (let start = 0, n = 1; start < functional.length; start += batchSize, n++) {
    plan.push({ name: `operations-${n}`, scope: 'functional', batch: functional.slice(start, start + batchSize), keys });
  }
  const other = [...input.non_functional_requirements, ...input.constraints].map((r) => r.id);
  if (other.length > 0) plan.push({ name: 'operations-nfr', scope: 'non-functional', batch: other, keys: table.keys });
  return plan;
}

/** Catalogs and reverse relations from the kept records; pure. */
function derive(operations: readonly KeptOperation[], workflows: readonly KeptWorkflow[], table: SourceTable): WorkflowAnalysis {
  const data: DataRecord[] = [];
  const rules: RuleRecord[] = [];
  const dataByName = new Map<string, DataRecord>();
  const ruleByText = new Map<string, RuleRecord>();
  const lookup = <T extends { id: string }>(items: T[], by: Map<string, T>, text: string, make: (id: string) => T): T => {
    const key = fold(text);
    let item = by.get(key);
    if (!item) {
      item = make(String(items.length + 1));
      items.push(item);
      by.set(key, item);
    }
    return item;
  };
  const ref = (key: string): SourceRef => table.refs.get(key)!;

  const outOperations: OperationRecord[] = operations.map((op) => {
    const dataId = (name: string) => lookup(data, dataByName, name, (n): DataRecord => ({ id: `D${n}`, name, readBy: [], writtenBy: [], policy: 'unknown', policyReason: null })).id;
    const reads = op.reads.map(dataId);
    const writes = op.writes.map(dataId);
    const ruleIds = op.rules.map((text) => lookup(rules, ruleByText, text, (n) => ({ id: `BR${n}`, text, operationIds: [] })).id);
    for (const id of unique(reads)) data.find((d) => d.id === id)!.readBy.push(op.id);
    for (const id of unique(writes)) data.find((d) => d.id === id)!.writtenBy.push(op.id);
    for (const id of unique(ruleIds)) rules.find((r) => r.id === id)!.operationIds.push(op.id);
    return {
      id: op.id,
      name: op.name,
      actors: op.actors,
      sources: op.sources.map(ref),
      reads: unique(reads),
      writes: unique(writes),
      ruleIds: unique(ruleIds),
      workflowIds: workflows.filter((w) => w.record.operationIds.includes(op.id)).map((w) => w.id),
      basis: op.basis,
    };
  });
  const outWorkflows: WorkflowRecord[] = workflows.map(({ id, record }) => ({ ...record, id, sources: record.sources.map(ref) }));
  return { operations: outOperations, data, rules, workflows: outWorkflows };
}

/**
 * The judged policies onto the data items; a data item without a usable policy stays 'unknown' and gets a finding.
 * An 'unknown' the LLM chose keeps its reason: the assumed answer that would call for one version. Pure.
 */
function applyPolicies(data: readonly DataRecord[], judged: ReadonlyMap<string, LlmDataPolicy>): { data: DataRecord[]; findings: StepFinding[] } {
  const findings: StepFinding[] = [];
  const out = data.map((d) => {
    const policy = judged.get(d.id);
    if (!policy) {
      findings.push(policyMissing(d.id, d.name));
      return d;
    }
    return { ...d, policy: policy.policy, policyReason: policy.reason === '' ? null : policy.reason };
  });
  return { data: out, findings };
}

/**
 * Step 2 (report 4.3.2): operations for the functional requirements in batches,
 * one operations call for the non-functional requirements and constraints, then
 * one call for light workflows, from the validated input plus the answers, and
 * last one call that judges the store policy of every data item (an extension of
 * Table 4.3 for the style stage). Code assigns every id and derives every reverse
 * relation. Does not mutate its arguments.
 */
export async function analyseWorkflows(input: SystemInput, options: WorkflowsOptions, deps: Partial<WorkflowsDeps> = {}): Promise<WorkflowsResult> {
  const { artefactDir } = options;
  const answers: Answers = { answered: options.answered ?? [], assumed: options.assumed ?? [] };
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new Error(`batchSize must be a positive integer, got ${batchSize}`);

  const table = buildSourceTable(input);
  const sourceKeys = new Set(table.keys);
  writeArtefact(artefactDir, 'input.json', { input, answered: answers.answered, assumed: answers.assumed });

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

  const normalizedOperations: unknown[] = [];
  let normalizedWorkflows: unknown[] = [];
  const keptOperations: KeptOperation[] = [];
  const keptIndexes: number[] = [];
  const keptNames = new Set<string>();
  let keptWorkflows: KeptWorkflow[] = [];
  let aborted = false;

  for (const plan of planOperationsCalls(input, table, batchSize)) {
    const messages = buildOperationsMessages(input, answers, plan.batch, describedSoFar(keptOperations), plan.scope);
    const response = await ask(plan.name, buildOperationsSchema(input.actors, plan.keys), messages);
    findings.push(...response.findings);
    if (!response.ok) {
      aborted = true;
      break;
    }
    const normalized = normalizeOperations(response.data, input.actors);
    if (normalized === null) {
      attach([notAList('operations')]);
      aborted = true;
      break;
    }
    const checked = checkOperations(normalized, { offset: normalizedOperations.length, actors: input.actors, sourceKeys: new Set(plan.keys), keptNames });
    normalizedOperations.push(...normalized);
    for (const { index, record } of checked.kept) {
      const id = `OP${keptOperations.length + 1}`;
      keptOperations.push({ ...record, id });
      keptIndexes.push(index);
      idByRecord.set(`/operations/${index}`, id);
    }
    attach(checked.findings);
  }

  const coverage = () => {
    const cited = new Set(keptOperations.flatMap((op) => op.sources.map((key) => table.refs.get(key)!.requirementId)));
    return input.functional_requirements.filter((r) => !cited.has(r.id)).map((r) => uncoveredRequirement(r.id));
  };

  if (!aborted) {
    if (keptOperations.length === 0) {
      attach([...coverage(), emptyResult()]);
    } else {
      const ids = keptOperations.map((op) => op.id);
      const response = await ask('workflows', buildWorkflowsSchema(ids, table.keys), buildWorkflowsMessages(input, answers, keptOperations));
      findings.push(...response.findings);
      let listed = false;
      if (response.ok) {
        const normalized = normalizeWorkflows(response.data);
        if (normalized === null) {
          attach([notAList('workflows')]);
        } else {
          listed = true;
          normalizedWorkflows = normalized;
          const checked = checkWorkflows(normalized, { operationIds: new Set(ids), sourceKeys });
          keptWorkflows = checked.kept.map(({ index, record }, position) => {
            const id = `W${position + 1}`;
            idByRecord.set(`/workflows/${index}`, id);
            return { id, record };
          });
          attach(checked.findings);
        }
      }
      const listedBy = new Set(keptWorkflows.flatMap((w) => w.record.operationIds));
      const orphans = listed ? keptOperations.flatMap((op, position) => (listedBy.has(op.id) ? [] : [orphanOperation(keptIndexes[position]!)])) : [];
      attach([...orphans, ...coverage()]);
    }
  }

  let output = derive(keptOperations, keptWorkflows, table);
  let normalizedPolicies: unknown[] = [];
  // Data ids exist only now. Skipped when there is no data or the run is already stopped by a blocking finding.
  if (!aborted && output.data.length > 0 && !findings.some((f) => f.severity === 'blocking')) {
    const dataIds = output.data.map((d) => d.id);
    const response = await ask('data-policy', buildDataPolicySchema(dataIds), buildDataPolicyMessages(input, answers, output));
    // Without policies the run can go on (every data item is 'unknown'), so a failed call does not block.
    findings.push(...response.findings.map((f): Finding => (f.severity === 'blocking' ? { ...f, severity: 'warning' } : f)));
    const own: StepFinding[] = [];
    const judged = new Map<string, LlmDataPolicy>();
    if (response.ok) {
      const normalized = normalizeDataPolicies(response.data, dataIds);
      if (normalized === null) {
        own.push(policiesNotAList());
      } else {
        normalizedPolicies = normalized;
        const checked = checkDataPolicies(normalized, new Set(dataIds));
        own.push(...checked.findings);
        for (const { record } of checked.kept) judged.set(record.id, record);
      }
    }
    const applied = applyPolicies(output.data, judged);
    output = { ...output, data: applied.data };
    // The record of a data-policy finding is the data id itself.
    for (const { record, ...rest } of [...own, ...applied.findings]) findings.push(record === null ? rest : { ...rest, recordId: record });
  }
  writeArtefact(artefactDir, 'normalized.json', { operations: normalizedOperations, workflows: normalizedWorkflows, data: normalizedPolicies });
  writeArtefact(artefactDir, 'output.json', { ...output, calls });
  writeArtefact(artefactDir, 'findings.json', findings);
  return { ok: !findings.some((f) => f.severity === 'blocking'), output, findings, usage, latencyMs, calls };
}
