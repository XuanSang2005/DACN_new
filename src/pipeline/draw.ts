import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CharacteristicRecord } from '../contracts/characteristics.js';
import type { AnsweredClarification, ClarificationRecord, OpenQuestion } from '../contracts/clarification.js';
import type { SystemInput } from '../contracts/input.js';
import type { BaQuestion, RestructuredModel } from '../contracts/restructure.js';
import { writeArtefact } from '../core/artefacts.js';
import type { Displayed } from '../steps/8-render/rules.js';
import { renderModel, type RenderModelResult } from '../steps/8-render/step.js';
import type { Scratch } from '../store/scratch.js';
import { openQuestions } from './open-questions.js';
import type { StepOutcome } from './progress.js';
import type { StopReason } from './refine.js';
import { toComponentModel } from './to-model.js';

// The last step of a build and of a revision of the reviewer (ADR 0023): the model with what is still open on it goes to
// model.json at the top of the run, and step 8 draws it (no LLM): its input and findings under 8-render/, diagram.puml and
// diagram.svg at the top.

export interface ToDraw {
  input: SystemInput;
  /** Step 1's issues, what the Solution Architect answered, and what was assumed instead (answers.ts). */
  issues: readonly ClarificationRecord[];
  fromBa: readonly AnsweredClarification[];
  assumed: ReadonlyMap<string, string>;
  model: RestructuredModel;
  /** Why the loop stopped; `reviewer`: the reviewer made this revision. */
  stopped: StopReason | 'reviewer';
  openIssueIds: readonly string[];
  /** Questions the passes of step 7 raised. */
  questions: readonly BaQuestion[];
  characteristics: readonly CharacteristicRecord[];
}

export interface Drawn {
  open: OpenQuestion[];
  rendered: RenderModelResult;
  outcome: StepOutcome;
}

/** Writes the model and its drawing into the scratch directory. `render`: test seam only. */
export async function drawRevision({ input, issues, fromBa, assumed, model, stopped, openIssueIds, questions, characteristics }: ToDraw, scratch: Scratch, render: typeof renderModel = renderModel): Promise<Drawn> {
  const drawn = toComponentModel(model);
  const open = openQuestions(issues, fromBa, drawn, questions, assumed, characteristics);
  writeArtefact(scratch.root, 'model.json', { revision: model.revision, stopped, openIssueIds, questions, openQuestions: open, ...drawn });
  writeArtefact(scratch.dir('8-render'), 'input.json', drawn);
  const rendered = await render(drawn, { title: input.title, revision: model.revision, openQuestions: open.length });
  writeArtefact(scratch.dir('8-render'), 'findings.json', rendered.findings);
  if (rendered.puml !== undefined) writeFileSync(join(scratch.root, 'diagram.puml'), rendered.puml);
  if (rendered.svg !== undefined) writeFileSync(join(scratch.root, 'diagram.svg'), rendered.svg);
  return { open, rendered, outcome: { step: '8-render', ok: rendered.ok, summary: drawnSummary(rendered.displayed, drawn.relationships.length), findings: rendered.findings } };
}

/**
 * What step 8 drew, for its row in the progress table. A dependency on a component most others need is folded: it is in the
 * model and in the diagram's table, without a line of its own.
 */
export function drawnSummary({ componentIds, relationshipIds, foldedRelationshipIds }: Displayed, relationships: number): string {
  const lines = relationshipIds.length === relationships ? `${relationships} rel drawn` : `${relationshipIds.length} of ${relationships} rel drawn`;
  return `${componentIds.length} comps, ${lines}${foldedRelationshipIds.length === 0 ? '' : `, ${foldedRelationshipIds.length} folded`}`;
}
