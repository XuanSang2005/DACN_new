import type { StepKey } from './steps';

// The seven stages of the whole journey, from an input to the deployment diagram (report Figure
// 4.1, Table 4.1). A stage with `steps` spreads into them on the track; an `integrated` stage has screens of its
// own and one folded station built from its own status (pipeline/track-later.ts).

export interface StageMeta {
  sec: string;
  name: string;
  short: string;
  released: boolean;
  /** Has screens of its own (no `steps`): its station is built from its own status, not from summary rows. */
  integrated?: boolean;
  steps: StepKey[];
  /** The diagram the stage hands over, when it draws one. */
  diagram: string | null;
  input: string;
  output: string;
}

/** Stage 4.4 in two steps, shown one at a time: the advisory model check, then the human decision. */
export const REFINEMENT_SUBSTEPS = [
  { key: 'llm', view: 'stage-4.4-llm', mark: '1', name: 'LLM review', title: 'Check the model with the LLM' },
  { key: 'decision', view: 'stage-4.4-decision', mark: '2', name: 'Human review', title: 'Accept this revision, or change it' },
] as const;
export type RefinementSubstepKey = (typeof REFINEMENT_SUBSTEPS)[number]['key'];

/**
 * Stage 4.5, one screen per step, like the steps of 4.2 and 4.3. A round is first reviewed (phase `review`: the ranked
 * characteristics, the interaction modes, the ISO 25010 labels, the data rules, then recording the round, which computes the
 * candidates), then decided (phase `candidates`: the candidate partitions, the quantum count, the user interfaces and stores,
 * then the guarded selection, or feedback that opens the next round).
 */
export const QUANTUM_SUBSTEPS = [
  { key: 'ranking', phase: 'review', view: 'stage-4.5-ranking', mark: '1', name: 'Characteristics', title: 'Which characteristics drive this system',
    lead: 'The step 6 characteristics ranked from the requirements, with the evidence for each rank, and the requirements the round rests on.' },
  { key: 'modes', phase: 'review', view: 'stage-4.5-modes', mark: '2', name: 'Modes', title: 'Confirm the interaction modes',
    lead: 'SYNC keeps both ends in one quantum, ASYNC allows a boundary; an UNKNOWN mode is no basis for a split.' },
  { key: 'labels', phase: 'review', view: 'stage-4.5-labels', mark: '3', name: 'ISO labels', title: 'Label components with ISO 25010 characteristics',
    lead: 'Each architectural characteristic becomes a label on the components it applies to; differing labels favour separate quanta.' },
  { key: 'data', phase: 'review', view: 'stage-4.5-data', mark: '4', name: 'Data rules', title: 'Shared data and keep-apart pairs',
    lead: 'A store kept shared forces its components together; a keep-apart pair forces two components apart.' },
  { key: 'review', phase: 'review', view: 'stage-4.5-review', mark: '5', name: 'Record', title: 'Record the round',
    lead: 'Who records the round and why. Recording computes the candidate partitions at once; a recorded round is never changed.' },
  { key: 'candidates', phase: 'candidates', view: 'stage-4.5-candidates', mark: '6', name: 'Candidates', title: 'Compare the candidates',
    lead: 'The best partitions the search found, optionally with partitions the LLM proposes.' },
  { key: 'count', phase: 'candidates', view: 'stage-4.5-count', mark: '7', name: 'Count', title: 'How many quanta',
    lead: 'Characteristics first, then SYNC: the LLM proposes counts, a check caps them by the hard rules and code builds options A/B/C.' },
  { key: 'surfaces', phase: 'candidates', view: 'stage-4.5-surfaces', mark: '8', name: 'UIs & DBs', title: 'User interfaces and data stores',
    lead: 'Web, mobile, admin and API interfaces with what each manages, and what each store holds and who owns it.' },
  { key: 'select', phase: 'candidates', view: 'stage-4.5-select', mark: '9', name: 'Select', title: 'Confirm the quanta',
    lead: 'Check a partition against the hard rules and confirm it, or give feedback that opens the next round.' },
] as const;
export type QuantumSubstep = (typeof QUANTUM_SUBSTEPS)[number];
export type QuantumSubstepKey = QuantumSubstep['key'];

export const STAGES: StageMeta[] = [
  { sec: '4.2', name: 'Requirement analysis & clarification', short: 'Analysis', released: true, steps: ['0-input', '1-clarify'], diagram: null,
    input: 'Structured requirements and stakeholder answers', output: 'Analysed requirements, clarification records, open issues' },
  { sec: '4.3', name: 'Initial component model', short: 'Component model', released: true, steps: ['2-workflows', '3-components', '4-mapping', '5-interactions', '6-characteristics', '7-restructure', '8-render', '9-review'], diagram: 'Initial component',
    input: 'Analysed requirements, workflows, business rules', output: 'Initial component model and diagram, linked to requirements' },
  { sec: '4.4', name: 'Component refinement & human review', short: 'Refinement', released: true, integrated: true, steps: [], diagram: 'Refined component',
    input: 'The component model, requirement mappings and the recorded revision loop', output: 'Reviewed component model, revision history and explicit human decision' },
  { sec: '4.5', name: 'Quantum identification & profiling', short: 'Quantum', released: true, integrated: true, steps: [], diagram: null,
    input: 'The accepted revision: components, dependencies with their modes, data policies and characteristics', output: 'Reviewed rounds, quantum candidates with trade-offs, and the confirmed quantum selection' },
  { sec: '4.6', name: 'Architectural style recommendation', short: 'Style', released: true, integrated: true, steps: [], diagram: null,
    input: 'Quantum profiles and relevant architectural knowledge', output: 'Proposed style per quantum, with rationale and trade-offs' },
  { sec: '4.7', name: 'System-wide architecture integration', short: 'Integration', released: true, integrated: true, steps: [], diagram: 'System architecture',
    input: 'Relations between quanta, proposed styles, system-wide requirements', output: 'Architectural proposal, verification results, unresolved issues' },
  { sec: '4.8', name: 'Deployment model & diagram', short: 'Deployment', released: true, integrated: true, steps: [], diagram: 'Deployment diagram',
    input: 'Stage 4.7 quanta and connectors, the accepted model, deployment constraints and parked questions', output: 'Sourced deployment facts, deployment model and diagram, checks and the human decision' },
];

export const stageOf = (sec: string) => STAGES.find((s) => s.sec === sec);
