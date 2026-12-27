import type { Basis } from '../../contracts/model.js';
import { escapeText, PLANTUML_SKIN } from '../../core/plantuml.js';
import { legendLines } from '../../core/plantuml-legend.js';
import type { Communication, Connector, ExternalLink, IntegrationOutput } from './contract.js';

// The system architecture drawing of stage 4.7 (PlantUML, pure): one package per quantum with «style» or
// «style unknown», its components inside, external systems outside, one arrow per connector labelled with
// its id, kind and the three dimensions, and one per quantum, direction and mode for the dependencies on an external
// system. Dependencies inside a quantum are left out; the legend says how many. The pipeline renders it with core/plantuml.ts.

const ARROW: Record<Connector['kind'], string> = {
  call: '-->',
  message: '..>',
  shared_data: '--',
  unknown: '.[#D9480F].>',
};
/** A dependency on an external system is no connector, but it is drawn by its mode in the same way. */
const EXTERNAL_ARROW: Record<Communication, string> = { sync: ARROW.call, async: ARROW.message, unknown: ARROW.unknown };
/** As the component diagram marks a dependency nothing confirms. */
const mark = (basis: Basis) => (basis === 'unknown' ? ' (?)' : '');

/** The dependencies between the quanta and one external system: `Q1 --> C9 : REL2, REL5 (?)`. */
function externalLines(e: ExternalLink): string[] {
  const arrows = new Map<string, string[]>();
  for (const d of e.dependencies) {
    const [from, to] = d.from === 'quantum' ? [d.quantumId, e.componentId] : [e.componentId, d.quantumId];
    const arrow = `${from} ${EXTERNAL_ARROW[d.mode]} ${to}`;
    arrows.set(arrow, [...(arrows.get(arrow) ?? []), `${d.id}${mark(d.basis)}`]);
  }
  return [...arrows].map(([arrow, ids]) => `${arrow} : ${ids.join(', ')}`);
}

function legend(output: IntegrationOutput): string[] {
  const inside = output.quanta.flatMap((q) => q.relationshipIds).length;
  const unconfirmed = [...output.connectors.map((c) => c.evidence), ...output.externalSystems.flatMap((e) => e.dependencies.map((d) => d.basis))].includes('unknown');
  return legendLines({ above: [
    { name: 'Package', notes: ['a quantum, with the style of the approved 4.6 bundle or «style unknown»'] },
    { name: 'Lines', notes: ['solid arrow: sync call', 'dashed arrow: async message', 'orange dashed arrow: mode not known', 'plain line: a data store two quanta share'] },
    { name: 'Labels', notes: ['between quanta: connector id, kind, communication/consistency/coordination', 'to or from an «external» system: its dependencies'] },
    ...(unconfirmed ? [{ name: 'Marks', notes: ['(?): unknown, needs Solution Architect confirmation'] }] : []),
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
  lines.push('skinparam componentStyle uml2', 'skinparam shadowing false', ...PLANTUML_SKIN, 'skinparam packageStyle rectangle', 'skinparam ranksep 25', `title ${plain(title)} — system architecture (rev ${output.revision}, stage 4.7${output.provisional ? ', provisional' : ''})`);
  for (const q of output.quanta) {
    // Its id only: the name of a quantum joins those of its components, and they are the boxes in it.
    lines.push(`package "Quantum ${q.id}" <<${styleWords(q.style)}>> as ${q.id} {`);
    for (const c of q.componentIds) lines.push(`  component "${plain(names.get(c) ?? c)}" as ${c}`);
    lines.push('}');
  }
  for (const e of output.externalSystems) lines.push(`component "${plain(e.name)}" <<external>> as ${e.componentId}`, ...externalLines(e));
  for (const c of output.connectors) {
    const what = c.kind === 'shared_data' ? `shared data ${c.storeIds.join(', ')}` : `${c.kind} · ${c.communication}/${c.consistency}/${c.coordination}`;
    lines.push(`${c.fromQuantum} ${ARROW[c.kind]} ${c.toQuantum} : ${c.id}${mark(c.evidence)} ${what}${c.saga ? `\\n${plain(c.saga)}` : ''}`);
  }
  lines.push(...legend(output), '@enduml');
  return `${lines.join('\n')}\n`;
}
