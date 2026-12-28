import type { Basis } from '../../contracts/model.js';
import { AIR, muted } from '../../core/creole.js';
import { escapeText, PLANTUML_SKIN } from '../../core/plantuml.js';
import { componentBoxes } from '../../core/plantuml-box.js';
import { COLORS } from '../../core/plantuml-colors.js';
import { legendLines } from '../../core/plantuml-legend.js';
import type { Communication, Connector, ExternalLink, IntegrationOutput } from './contract.js';

// The system architecture drawing of stage 4.7 (PlantUML, pure): one package per quantum with «style» or
// «style unknown», its components inside, external systems outside, one arrow per connector labelled with
// its id, kind and the three dimensions, and one per quantum, direction and mode for the dependencies on an external
// system. Dependencies inside a quantum are left out; the legend says how many. The pipeline renders it with core/plantuml.ts.

/**
 * A line by its kind, one row longer than PlantUML's shortest, so that a label fits between two quanta. The stereotype `<<use>>` gives
 * it the fine dashes of the skin.
 */
const line = (kind: Connector['kind'], from: string, to: string): string => ({
  call: `${from} ---> ${to}`,
  message: `${from} ---> ${to} <<use>>`,
  shared_data: `${from} --- ${to}`,
  unknown: `${from} -[${COLORS.wait}]--> ${to} <<use>>`,
})[kind];
/** A dependency on an external system is no connector, but it is drawn by its mode in the same way. */
const DRAWN_AS: Record<Communication, Connector['kind']> = { sync: 'call', async: 'message', unknown: 'unknown' };
/** As the component diagram marks a dependency nothing confirms. */
const mark = (basis: Basis) => (basis === 'unknown' ? ' (?)' : '');

/** The dependencies between the quanta and one external system: `Q1 ---> C9 : REL2, REL5 (?)`. */
function externalLines(e: ExternalLink): string[] {
  const arrows = new Map<string, string[]>();
  for (const d of e.dependencies) {
    const [from, to] = d.from === 'quantum' ? [d.quantumId, e.componentId] : [e.componentId, d.quantumId];
    const arrow = line(DRAWN_AS[d.mode], from, to);
    arrows.set(arrow, [...(arrows.get(arrow) ?? []), `${d.id}${mark(d.basis)}`]);
  }
  return [...arrows].map(([arrow, ids]) => `${arrow} : ${ids.join(', ')}`);
}

function legend(output: IntegrationOutput): string[] {
  const inside = output.quanta.flatMap((q) => q.relationshipIds).length;
  const unconfirmed = [...output.connectors.map((c) => c.evidence), ...output.externalSystems.flatMap((e) => e.dependencies.map((d) => d.basis))].includes('unknown');
  // Only the signs that are in the picture.
  const when = (shown: boolean, ...notes: string[]) => (shown ? notes : []);
  const external = output.externalSystems.flatMap((e) => e.dependencies);
  const kinds = new Set([...output.connectors.map((c) => c.kind), ...external.map((d) => DRAWN_AS[d.mode])]);
  return legendLines({ above: [
    { name: 'Package', notes: ['a quantum: components that are built and deployed together', 'in «»: its architecture style'] },
    { name: 'Lines', notes: [...when(kinds.has('call'), 'solid arrow: call that waits for the answer'), ...when(kinds.has('message'), 'dashed arrow: message, nobody waits for an answer'),
      ...when(kinds.has('unknown'), 'orange arrow: not known whether it waits'), ...when(kinds.has('shared_data'), 'plain line: data that two quanta share')] },
    { name: 'Marks', notes: [...when(external.length > 0, 'REL: dependency with that number in the component diagram'),
      ...when(output.connectors.length > 0, 'X: connector between two quanta, with its communication / consistency / coordination'), ...when(unconfirmed, '(?): unknown, needs Solution Architect confirmation')] },
    ...(inside === 0 ? [] : [{ name: 'Not drawn', notes: [inside === 1 ? '1 dependency inside a quantum, the component diagram shows it' : `${inside} dependencies inside quanta, the component diagram shows them`] }]),
  ] });
}

/** `event_driven` → event-driven, as the web writes it. */
const styleWords = (style: string) => (style === 'unknown' ? 'style unknown' : style.replace(/_(based|driven)\b/g, '-$1').replaceAll('_', ' '));

/** Text from the input or the LLM on one line, escaped so PlantUML prints it literally (no new lines, no creole). */
const plain = (text: string) => escapeText(text.replace(/\s+/g, ' ').trim());

export function systemPuml(output: IntegrationOutput, names: ReadonlyMap<string, string>, title: string, layout: 'smetana' | 'dot' = 'smetana'): string {
  const lines = ['@startuml'];
  if (layout === 'smetana') lines.push('!pragma layout smetana');
  const shown = [...output.quanta.flatMap((q) => q.componentIds.map((id) => ({ id, name: names.get(id) ?? id, above: undefined }))), ...output.externalSystems.map((e) => ({ id: e.componentId, name: e.name, above: '«external»' }))];
  const boxes = componentBoxes(shown);
  const box = (id: string) => `component "${boxes.labels[shown.findIndex((c) => c.id === id)]}"`;
  lines.push('skinparam componentStyle uml2', 'skinparam shadowing false', ...PLANTUML_SKIN, ...boxes.skin, 'hide stereotype', 'skinparam nodesep 50', 'skinparam ranksep 40', `title ${plain(title)} — system architecture (rev ${output.revision}, stage 4.7${output.provisional ? ', provisional' : ''})`);
  for (const q of output.quanta) {
    // Its id only: the name of a quantum joins those of its components, and they are the boxes in it.
    lines.push(`package "${AIR}Quantum ${q.id} <size:11>${muted(`«${styleWords(q.style)}»`)}</size>${AIR}" as ${q.id} {`);
    for (const c of q.componentIds) lines.push(`  ${box(c)} as ${c}`);
    lines.push('}');
  }
  for (const e of output.externalSystems) lines.push(`${box(e.componentId)} as ${e.componentId} <<external>>`, ...externalLines(e));
  for (const c of output.connectors) {
    // The three dimensions on a line of their own: in one line a label is wider than the room between two quanta.
    const what = c.kind === 'shared_data' ? `shared data ${c.storeIds.join(', ')}` : `${c.kind}\\n${c.communication}/${c.consistency}/${c.coordination}`;
    lines.push(`${line(c.kind, c.fromQuantum, c.toQuantum)} : ${c.id}${mark(c.evidence)} ${what}${c.saga ? `\\n${plain(c.saga)}` : ''}`);
  }
  lines.push(...legend(output), '@enduml');
  return `${lines.join('\n')}\n`;
}
