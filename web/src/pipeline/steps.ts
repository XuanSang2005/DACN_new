// The ten released steps (report Figure 4.3; step 0 is the input check of 4.2). The numbers and
// names match src/steps/<n>-<name>/ and the screens under screens/<n>-<name>/.

export type StepKey = '0-input' | '1-clarify' | '2-workflows' | '3-components' | '4-mapping' | '5-interactions' | '6-characteristics' | '7-restructure' | '8-render' | '9-review';

export interface StepMeta {
  key: StepKey;
  n: number;
  title: string;
  short: string;
  report: string;
  llm: boolean;
  loop: boolean;
  what: string;
}

export const STEPS: StepMeta[] = [
  { key: '0-input', n: 0, title: 'Input', short: 'Input', report: '3.2', llm: false, loop: false, what: 'Checks the structured Solution Architect requirements in code: schema, duplicate IDs, metric priorities. Only this step may block the pipeline.' },
  { key: '1-clarify', n: 1, title: 'Clarify', short: 'Clarify', report: '4.2', llm: true, loop: false, what: 'The LLM finds ambiguities, conflicts and missing business facts, then asks the Solution Architect clarification questions. Design alternatives are recorded, never asked.' },
  { key: '2-workflows', n: 2, title: 'Workflows & operations', short: 'Workflows', report: '4.3.1', llm: true, loop: false, what: 'Actors, operations, data and business rules, grouped into workflows with steps, conditions and exceptions. Every record has a source requirement.' },
  { key: '3-components', n: 3, title: 'Initial components', short: 'Components', report: '4.3.2', llm: true, loop: false, what: 'Groups operations and responsibilities into candidate components, each with a boundary rationale.' },
  { key: '4-mapping', n: 4, title: 'Requirement mapping', short: 'Mapping', report: '4.3.3', llm: true, loop: false, what: 'Maps each requirement and acceptance criterion to a responsibility; code computes coverage and the unmapped list.' },
  { key: '5-interactions', n: 5, title: 'Interactions & scenarios', short: 'Interactions', report: '4.3.4', llm: true, loop: true, what: 'Dependencies between components (capability, mode, rationale, source), walkthroughs of normal and exception scenarios, and responsibility concerns.' },
  { key: '6-characteristics', n: 6, title: 'Architectural characteristics', short: 'Characteristics', report: '4.3.5', llm: true, loop: true, what: 'Quality needs at action level: which NFRs really affect component boundaries; a split is proposed only with a source.' },
  { key: '7-restructure', n: 7, title: 'Restructure', short: 'Restructure', report: '4.3.5', llm: true, loop: true, what: 'The LLM proposes patch operations per issue; code applies them, assigns IDs, writes the change log and creates a new revision. Then back to steps 5–6.' },
  { key: '8-render', n: 8, title: 'Initial component diagram', short: 'Diagram', report: '4.3.6', llm: false, loop: false, what: 'Validates the model, converts it to PlantUML and renders the SVG in fixed code, without the LLM.' },
  { key: '9-review', n: 9, title: 'Review', short: 'Review', report: '4.3.6', llm: false, loop: false, what: 'The user accepts the revision that is drawn, changes it into another one (by hand or with a comment), or rejects it. Records are only appended, never overwritten.' },
];

export const stepMeta = (key: string) => STEPS.find((s) => s.key === key);
