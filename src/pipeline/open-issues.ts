import type { RunHandle } from '../store/run-store.js';
import { list, object, revisionCharacteristics, revisionMapping, strings } from './revision-artefacts.js';

// What the restructure loop left open on the current revision, in words: model.json keeps the ids only, and the
// reviewer decides on them (step 9, stage 4.4). The records are those step 7 collects its issues from
// (steps/7-restructure/step.ts `collectIssues`): concerns, scenarios, split proposals and mappings.

export interface OpenIssue {
  id: string;
  /** What sort of problem it is, in words; '' when the record is gone. */
  kind: string;
  text: string;
  /** The components it is about. */
  componentIds: string[];
}

const words = (value: unknown) => String(value ?? 'unknown').replace(/_/g, ' ');
const joined = (separator: string, ...parts: unknown[]) => parts.filter((p) => typeof p === 'string' && p !== '').join(separator);

export async function openIssues(run: RunHandle): Promise<OpenIssue[]> {
  const model = object(await run.json('model.json'));
  const ids = strings(model.openIssueIds);
  if (ids.length === 0 || typeof model.revision !== 'number') return [];
  const [interactions, characteristics, mapping] = await Promise.all([
    run.json(`5-interactions/rev-${model.revision}/output.json`).then(object), revisionCharacteristics(run, model.revision), revisionMapping(run, model.revision),
  ]);
  const found = new Map<string, OpenIssue>();
  const add = (r: Record<string, any>, kind: string, text: string, componentIds: string[]) => found.set(String(r.id), { id: String(r.id), kind, text, componentIds });
  for (const c of list(interactions.concerns)) add(c, words(c.kind), joined(' ', c.description), strings(c.componentIds));
  for (const s of list(interactions.scenarios)) add(s, `scenario ${words(s.status)}`, joined(': ', s.name, s.uncovered), strings(s.componentIds));
  for (const p of list(characteristics.proposals)) add(p, 'split proposed', joined(' ', p.reason, p.benefit), strings([p.componentId, p.targetComponentId]));
  for (const m of list(mapping.mappings)) {
    const target = object(m.target);
    const name = `${target.requirementId}${typeof target.criterionIndex === 'number' ? ` AC${target.criterionIndex + 1}` : ''}`;
    add(m, `requirement ${words(m.status)}`, joined(': ', name, m.uncovered), strings(m.componentIds));
  }
  return ids.map((id) => found.get(id) ?? { id, kind: '', text: '', componentIds: [] });
}
