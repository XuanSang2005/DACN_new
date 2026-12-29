import { z } from 'zod';
import type { AnsweredClarification } from '../src/contracts/clarification.js';
import { BOUNDARY_CRITERIA, definitions } from '../src/contracts/glossary.js';
import type { SystemInput } from '../src/contracts/input.js';
import { Basis, ComponentKind, RelationshipMode } from '../src/contracts/model.js';
import type { ChatMessage } from '../src/llm/structured.js';
import { buildMessages } from '../src/steps/1-clarify/prompt.js';
import { LLM_FACT_KINDS, NodeKind } from '../src/steps/14-deployment/contract.js';
import { FACT_KINDS } from './judge-rubric.js';

// The one call of the baseline (eval/baseline.ts): its schema and its messages. Text only.
//
// The baseline is the opponent the pipeline is measured against, so nothing here is worse than it has to be: the same
// input in the same words as step 1 reads it, the definitions and boundaries of contracts/glossary.ts, the fact kinds
// and the rules on facts of stage 4.8, and the rules of steps 3 and 5 on what a record says. It gets no result of the
// pipeline: no question, no assumed answer, no operation, no quantum.

export const ARTIFACT_KINDS = ['deployable_unit', 'data_store', 'client_app', 'external'] as const;

const enumOf = (values: readonly string[]) => z.enum(values as [string, ...string[]]);

/**
 * The answer: seven flat lists, whose records name each other by `name` because the ids are given by code afterwards.
 * It stays below the patch schema of step 7, the largest Claude is known to compile (see PATCH_LISTS there), so
 * - an artifact is placed by the node that lists it, and shares the node's basis and reason, as in stage 4.8,
 * - the environment is no list: code reads it from the facts, as in stage 4.8,
 * - nodes are not nested: stage 4.8 derives no nested node either.
 * No record ends on a free text: Claude can stop a list after its first item when one does (its docs, "An array stops
 * after its first item").
 */
export function buildBaselineSchema(requirementIds: readonly string[]) {
  const requirements = z.array(enumOf(requirementIds));
  const names = z.array(z.string());
  return z.strictObject({
    components: z.array(z.strictObject({ name: z.string(), purpose: z.string(), boundaryRationale: z.string(), kind: ComponentKind })),
    responsibilities: z.array(z.strictObject({ component: z.string(), text: z.string(), requirementIds: requirements, basis: Basis })),
    relationships: z.array(
      z.strictObject({ from: z.string(), to: z.string(), capability: z.string(), rationale: z.string(), mode: RelationshipMode, requirementIds: requirements, basis: Basis }),
    ),
    artifacts: z.array(z.strictObject({ name: z.string(), kind: z.enum(ARTIFACT_KINDS), components: names })),
    facts: z.array(z.strictObject({ key: z.string(), requirementId: enumOf(requirementIds), kind: enumOf(LLM_FACT_KINDS), appliesTo: z.string(), statement: z.string(), basis: Basis })),
    nodes: z.array(z.strictObject({ name: z.string(), kind: NodeKind, artifacts: names, facts: names, reason: z.string(), basis: Basis })),
    paths: z.array(z.strictObject({ from: z.string(), to: z.string(), protocol: z.string(), requirementIds: requirements })),
  });
}

const SYSTEM = `You are a software architect. From the structured requirements of a Solution Architect you design, in one answer, two views of a software system: its initial logical component model, drawn as a UML component diagram, and its deployment model, drawn as a UML deployment diagram. The Solution Architect reviews both. The user message holds the whole input: the context, the actors, the requirements with their acceptance criteria, the constraints, the operating conditions and the questions the Solution Architect has already answered.

${definitions('component', 'operation', 'responsibility', 'dependency', 'basis', 'mode', 'qualityNeed')}

${BOUNDARY_CRITERIA}

Rules for every record:
- Describe only what the input and the answers support; treat the Solution Architect's answers as part of the input. Do not invent business facts, technologies or deployment. A record you need although the input does not say whether it holds has \`basis\` \`unknown\`, so that the Solution Architect can confirm it.
- \`requirementIds\`: the requirements the record rests on, chosen from the given ids. Leave it empty only for an \`inferred\` or \`unknown\` record that no requirement supports.
- Records name each other by \`name\`, and a fact by its \`key\`. Use a name once in its list, and repeat it exactly wherever another record refers to it.
- In every other text, refer to components, artifacts, facts and requirements in plain words. Do not write their ids or keys there.
- Write every name and text in the language the requirement texts are written in. Do not translate and do not switch to another language.

The component model:
- \`components\`: the logical components, grouped by the boundaries above.
  - \`name\`: a short noun phrase.
  - \`purpose\`: one sentence saying what the component is for, in the terms the requirements use.
  - \`boundaryRationale\`: why its operations belong together and are kept apart from the other components.
  - \`kind\`: \`component\` for a part of the system being built. \`external_system\` for a party outside the system being built that, according to the input, sends data to it or receives data from it through a system of its own (files, messages, results); add one for each such party. A person who only uses the system's own screens is an actor, not an external system.
- \`responsibilities\`: what each component is responsible for, one record per obligation.
  - \`component\`: the name of the component it belongs to.
  - \`text\`: one short sentence stating one responsibility.
  - Together they carry out every functional requirement: each obligation, condition and acceptance criterion is stated by a responsibility of the component that carries it.
  - A requirement that states nothing but a quality target, or where or how the system runs, gives no responsibility. One that also names a business action, or an interface the system must offer to other systems, gives a responsibility that states it without the target.
  - For an \`external_system\`, state only what the requirements say it supplies to the system or receives from it.
- \`relationships\`: the dependencies between the components. Record one only when a responsibility of \`from\` cannot be carried out without \`to\`. An empty list is a valid answer when no component depends on another.
  - \`from\` and \`to\`: names of components. An \`external_system\` may be either end, when the input says that data is exchanged with that party.
  - At most one for each ordered pair of components: put every capability \`from\` needs from \`to\` into that one record.
  - \`capability\`: a short phrase naming what \`to\` provides to \`from\`. Describe the capability, not a protocol, an interface technology or a message format.
  - \`rationale\`: one or two sentences saying why \`from\` needs \`to\`; for an \`unknown\` one, what the input leaves open.
  - \`mode\`: as defined above. Do not choose \`sync\` or \`async\` by habit or from what such systems usually do: only from what the input shows.

The deployment model:
- \`artifacts\`: what is deployed.
  - \`kind\`: \`deployable_unit\` for components that are built and deployed together; \`data_store\` for stored business data; \`client_app\` for a client program people use, when the input names one (an external system is not a client); \`external\` for an external system of the component model.
  - \`name\`: for a data store, the business data it holds.
  - \`components\`: for a deployable unit, the names of the components it holds; for a data store, of the components that read or write its data; for an external artifact, of its external system; empty for a client program.
  - Every component is in exactly one deployable unit, every external system in one external artifact. Keep the components in one deployable unit unless the input gives a reason to deploy some of them apart.
- \`facts\`: the deployment facts the input states.
  - \`key\`: F1, F2 and so on.
  - \`requirementId\`: the requirement the fact comes from. A fact taken from an answer cites the requirement the question was about.
  - \`kind\` is one of:
${Object.entries(FACT_KINDS).map(([kind, text]) => `    - \`${kind}\`: ${text}`).join('\n')}
  - Give every non-functional requirement and constraint at least one fact; use \`none\` when it states nothing about deployment. A requirement may give several facts of different kinds.
  - Who owns data, who may see or change it, confidentiality, retention and deletion are not \`data_residency\` and not \`location\`, unless the same text also restricts where the data is stored, processed or sent.
  - A quality target that cannot be verified before the system runs is still a fact (\`load\`, \`scaling\` or \`availability\`); record it as stated. An answer that says a value is not known or not set gives no fact about that value.
  - \`appliesTo\`: \`system\`, unless the text limits the fact to one deployable unit or data store; then the name of that artifact.
  - \`statement\`: one short sentence restating the fact. Name a product, platform, cloud, operating system, protocol or version only when the requirement or an answer names it; never add one, and never turn "local" or "own machine" into a concrete technology.
- \`nodes\`: where the artifacts run.
  - \`kind\`: \`physical_host\`, \`virtual_machine\`, \`container\`, \`managed_database_service\`, \`client_device\` for what runs a client program, \`external_node\` for what runs an external system, outside the environment of the system. \`unknown\` when nothing says what kind of node it is.
  - \`artifacts\`: the names of the artifacts that run on the node. Every artifact runs on exactly one node. Give an artifact a node of its own only when the input says that it runs apart from the rest, or when it is a client program or an external system; the others share one node. Do not add replicas, load balancers or containers the input does not ask for.
  - \`facts\`: the keys of the facts that the node and what runs on it rest on.
  - \`reason\`: one sentence saying why the node exists and why these artifacts run on it.
  - \`basis\`: how the node, its kind and what runs on it are supported. A node you assume because no fact says where the artifacts run is \`unknown\`.
- \`paths\`: the communication paths, one for each two nodes whose artifacts exchange data.
  - \`from\` and \`to\`: names of nodes.
  - \`protocol\`: the protocol when the input names it, else \`unknown\`.

Before you answer, check the whole model: every obligation of a functional requirement is carried by a responsibility, no obligation is stated twice, every dependency points from the component that needs to the one that provides, every artifact runs on one node, and nothing is stated that the input does not support.

Answer with JSON only, following the given schema.`;

/** Step 1 reads the whole input and ends its message with an instruction for its own fields, which is replaced here. */
const LANGUAGE = '\n\n## Output language';

export function buildBaselineMessages(input: SystemInput, answered: readonly AnsweredClarification[]): ChatMessage[] {
  const given = buildMessages(input, answered).find((m) => m.role === 'user')!.content;
  const end = given.lastIndexOf(LANGUAGE);
  if (end === -1) throw new Error('The user message of 1-clarify no longer ends with its section on the output language.');
  const first = input.functional_requirements[0]!.text;
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: `${given.slice(0, end)}${LANGUAGE}\nWrite every name and text in the same language as the requirement texts above (the first one is "${first}"). Do not translate.` },
  ];
}
