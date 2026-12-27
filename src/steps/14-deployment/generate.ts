import type { Finding } from '../../contracts/finding.js';
import { escapeText, PLANTUML_SKIN, wrapLabel } from '../../core/plantuml.js';
import { bold, legendLines, muted, SPACER, tint, WAIT } from '../../core/plantuml-legend.js';
import type { Basis, DeploymentArtifact, DeploymentFact, DeploymentInput, DeploymentModel, DeploymentNode, NodeKind } from './contract.js';
import { NAMED_STORES } from './derive.js';
import { finding, RULES } from './rules.js';

// Deployment model → PlantUML. The source keeps to a subset of the Architecture KB profile ARCH_KB_PUML_PROFILE_V1_1 (§5): one
// environment frame `<<environment.*>>`, nodes `<<node.*>>`, artifacts nested in their node (UML §19.2.4 prefers nesting to
// «deploy» arrows), data stores as `database`, external nodes outside the frame, and for each path a comment with its
// statement `[P1] NETWORK(protocols=…,logical=…)`. The picture says the same in words: the stereotypes are hidden, a path is
// labelled with its protocol and what names it, and a node every instance has of its own sits in a dashed frame that says so.
// Aliases are the record ids, so the SVG check can find every element. A box names the facts it rests on by id, and the legend
// is where to look them up: by the box or path they are on, with what they mean and the requirement that states them.

export interface GenerateOptions {
  title?: string;
  /** Graphviz missing: PlantUML's built-in smetana layout. */
  smetana?: boolean;
  /** The facts the model was derived from, for the legend and the statements an isolated node and a client program quote. */
  facts?: readonly DeploymentFact[];
  /** What the model was derived from: names of the data, and what the dependencies and connectors on a path are. Without it the legend has their ids only. */
  input?: Pick<DeploymentInput, 'stores' | 'relationships' | 'connectors'>;
}

/** After a name, as the component diagram marks an unknown basis; an explicit one needs no mark. */
const MARK: Record<Basis, string> = { explicit: '', inferred: ' (inferred)', unknown: ' (?)' };
const KIND_WORDS: Record<NodeKind, string> = {
  physical_host: 'physical host', virtual_machine: 'virtual machine', container: 'container', client_device: 'client device', external_node: 'external system',
  managed_database_service: 'managed database', unknown: 'kind not stated',
};

/** Text from the input or the LLM on one line, escaped so PlantUML prints it literally (no new lines, no creole). */
const plain = (text: string) => escapeText(text.replace(/\s+/g, ' ').trim());
/** A quoted label, one entry per line; empty entries are left out. */
const label = (...lines: (string | false)[]) => `"${lines.filter(Boolean).join('\\n')}"`;
const factLine = (ids: readonly string[]) => ids.length > 0 && `{${ids.join(', ')}}`;

/** An external system is one box: the artifact on its own node would only repeat its name. */
const standsForItsNode = (a: DeploymentArtifact, n: DeploymentNode | undefined) => a.kind === 'external' && n?.kind === 'external_node';
const frameOf = (n: DeploymentNode) => `${n.id}each`;

// ------------------------------------------------------------------ what the picture shows of each record

/** Shared by the picture and the legend that explains it. */
function pictureOf(model: DeploymentModel, facts: readonly DeploymentFact[]) {
  const artifacts = new Map(model.artifacts.map((a) => [a.id, a]));
  const onNode = (n: DeploymentNode) => model.deployments.filter((d) => d.nodeId === n.id).map((d) => artifacts.get(d.artifactId))
    .filter((a): a is DeploymentArtifact => a !== undefined && !standsForItsNode(a, n));
  const factsOf = (ids: readonly string[], kind: DeploymentFact['kind']) => facts.filter((f) => f.kind === kind && ids.includes(f.id));
  /** Statements a box holds in full: what sets a node apart, unless its frame says it, and what a client program is. */
  const quotedOnNode = (n: DeploymentNode) => (n.origin === 'isolation' && !n.repeatedFor ? factsOf(n.factIds, 'isolation') : []);
  const quotedOnArtifact = (a: DeploymentArtifact) => (a.kind === 'client_app' ? factsOf(a.factIds, 'client') : []);
  /** The facts a box names by id: not those it quotes, nor, on a node, those an artifact on it names. */
  const namedOnArtifact = (a: DeploymentArtifact) => a.factIds.filter((id) => !quotedOnArtifact(a).some((f) => f.id === id));
  const namedOnNode = (n: DeploymentNode) => {
    const elsewhere = new Set([...onNode(n).flatMap((a) => a.factIds), ...quotedOnNode(n).map((f) => f.id)]);
    return n.factIds.filter((id) => !elsewhere.has(id));
  };
  return { onNode, quotedOnNode, quotedOnArtifact, namedOnNode, namedOnArtifact };
}
type Picture = ReturnType<typeof pictureOf>;

/** A statement in quotation marks, with its requirement unless the name of the node says it already. */
function quote({ statement, requirementId }: DeploymentFact, nodeName: string): string {
  const source = requirementId && !nodeName.includes(requirementId) ? ` (${plain(requirementId)})` : '';
  return `<U+201C>${wrapLabel(plain(statement))}<U+201D>${source}`;
}

/** How a box is called in the legend: the first line of its label. */
const artifactTitle = (a: DeploymentArtifact) => (a.kind === 'deployable_unit' ? `Quantum ${a.quantumId}` : a.kind === 'client_app' ? 'Client program' : a.name);

function artifactLine(a: DeploymentArtifact, n: DeploymentNode, picture: Picture, indent: string): string {
  const named = factLine(picture.namedOnArtifact(a));
  const name = wrapLabel(plain(artifactTitle(a)));
  // The curve at the bottom of a store runs through its last line without some air under it.
  if (a.kind === 'data_store') return `${indent}database ${label(name, a.dataIds.length > NAMED_STORES && `listed below as ${a.id}`, named, SPACER)} as ${a.id} <<data_store>>`;
  if (a.kind === 'client_app') return `${indent}artifact ${label(name, ...picture.quotedOnArtifact(a).map((f) => quote(f, n.name)), named)} as ${a.id} <<client_app>>`;
  if (a.kind === 'external') return `${indent}artifact ${label(name, named)} as ${a.id} <<external>>`;
  // The name of a quantum joins those of its components (13-integration/connectors.ts): one per line here.
  const components = a.name.split(' + ').map((part) => wrapLabel(plain(part)));
  return `${indent}artifact ${label(`<b>${name}</b>`, ...components, named)} as ${a.id} <<instance-of:${a.quantumId}>>`;
}

// ------------------------------------------------------------------ the legend

/** Characters per line of each column. */
const WIDTH = { where: 26, meaning: 104, source: 16 };

/** One mark of the picture: a fact, a dependency, a connector or the data of a store. */
interface Entry { mark: string; basis: Basis; meaning: string[]; source: readonly string[] }

/** Items one after the other, broken between two of them only. */
function listLines(items: readonly string[], separator: string, width: number): string[] {
  const lines: string[] = [];
  for (const item of items) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + separator.length + 1 + item.length <= width) lines[lines.length - 1] = `${last}${separator} ${item}`;
    else lines.push(item);
  }
  return lines.map((line, i) => plain(i < lines.length - 1 ? `${line}${separator}` : line));
}
const wrapped = (text: string, width: number) => wrapLabel(plain(text), width).split('\\n');

/**
 * What each mark means, under the box or path it is on: the environment, the nodes, the artifacts, then the paths. A fact that
 * several boxes name is explained once, under all of them. A client's path has nothing to look up: it leads to its program.
 */
function entriesByPlace(model: DeploymentModel, picture: Picture, { facts = [], input }: GenerateOptions): Map<string, Entry[]> {
  const { environment, nodes, artifacts, paths } = model;
  const places = new Map<string, Entry[]>();
  const add = (place: string, ...entries: Entry[]) => { if (entries.length) places.set(place, [...(places.get(place) ?? []), ...entries]); };

  const placesOf = new Map<string, Set<string>>();
  const boxes: [string, readonly string[]][] = [
    [environment.name, environment.factIds], ...nodes.map((n): [string, string[]] => [n.name, picture.namedOnNode(n)]),
    ...nodes.flatMap((n) => picture.onNode(n)).map((a): [string, string[]] => [artifactTitle(a), picture.namedOnArtifact(a)]),
  ];
  for (const [place, ids] of boxes) for (const id of ids) placesOf.set(id, (placesOf.get(id) ?? new Set()).add(place));
  for (const [id, on] of placesOf) {
    const f = facts.find((x) => x.id === id);
    if (f) add([...on].join(', '), { mark: f.id, basis: f.basis, meaning: wrapped(f.statement, WIDTH.meaning), source: [f.requirementId ?? 'none'] });
  }
  for (const a of artifacts.filter((x) => x.kind === 'data_store' && x.dataIds.length > NAMED_STORES)) {
    const names = a.dataIds.map((id) => input?.stores.find((s) => s.id === id)?.name ?? id);
    add(artifactTitle(a), { mark: a.id, basis: 'explicit', meaning: listLines(names, ';', WIDTH.meaning), source: [] });
  }

  const entry = (mark: string, meaning: string | undefined, source: readonly string[] = []): Entry => ({ mark, basis: 'explicit', meaning: wrapped(meaning ?? '', WIDTH.meaning), source });
  for (const p of paths) {
    const outside = nodes.find((n) => n.kind === 'external_node' && [p.fromNodeId, p.toNodeId].includes(n.id));
    add(outside ? `${p.id} to ${outside.name}` : p.id,
      ...p.connectorIds.map((id) => {
        const c = input?.connectors.find((x) => x.id === id);
        const how = c?.kind === 'shared_data' ? 'shared data' : c?.communication === 'unknown' ? 'mode unknown' : `${c?.communication} ${c?.kind}`;
        return entry(id, c && `${c.fromQuantum} → ${c.toQuantum}, ${how}`, c?.sourceRequirementIds);
      }),
      ...artifacts.filter((a) => a.dataIds.some((id) => p.storeIds.includes(id))).map((a) => entry(a.id, a.name)),
      ...p.relationshipIds.map((id) => {
        const r = input?.relationships.find((x) => x.id === id);
        return entry(id, r?.capability, r?.requirementIds);
      }));
  }
  return places;
}

const markOf = ({ mark, basis }: Entry) => (basis === 'explicit' ? bold(mark) : `${bold(mark)}${basis === 'unknown' ? tint(WAIT, MARK[basis]) : muted(MARK[basis])}`);

function legend(model: DeploymentModel, picture: Picture, options: GenerateOptions): string[] {
  const places = entriesByPlace(model, picture, options);
  const bases = new Set([model.environment.basis, ...model.nodes.map((n) => n.basis), ...[...places.values()].flat().map((e) => e.basis)]);
  const notes = [
    ...(bases.has('unknown') ? ['(?) unknown, needs Solution Architect confirmation'] : []),
    ...(bases.has('inferred') ? ['(inferred) derived, not stated'] : []),
    ...(model.nodes.some((n) => n.repeatedFor) ? ['[1..*] one or more: what a dashed frame holds exists once for each'] : []),
  ];
  const groups = [...places].map(([place, entries]) => entries.map((e, i) => [
    i === 0 ? wrapped(place, WIDTH.where).map(bold) : [], [markOf(e)], e.meaning, listLines(e.source, ',', WIDTH.source).map(muted),
  ]));
  return legendLines({ table: { head: ['Where', 'Mark', 'Meaning', 'Source'], groups }, below: [{ notes }] });
}

// ------------------------------------------------------------------ the picture

/** PlantUML of one deployment model. */
export function generateDeployment(model: DeploymentModel, options: GenerateOptions = {}): string {
  const picture = pictureOf(model, options.facts ?? []);
  const children = (id: string | null) => model.nodes.filter((n) => n.parentId === id);
  const nodeIds = new Set(model.nodes.map((n) => n.id));
  const roots = model.nodes.filter((n) => n.parentId === null || !nodeIds.has(n.parentId));

  const nodeBlock = (n: DeploymentNode, outer: string, seen: Set<string>): string[] => {
    if (seen.has(n.id)) return [];
    seen.add(n.id);
    const indent = n.repeatedFor ? `${outer}  ` : outer;
    const head = `${indent}node ${label(
      wrapLabel(plain(`${n.name}${MARK[n.basis]}`)),
      // The kind, where the name does not tell it.
      !n.name.toLowerCase().includes(KIND_WORDS[n.kind]) && `(${KIND_WORDS[n.kind]})`,
      ...picture.quotedOnNode(n).map((f) => quote(f, n.name)),
      factLine(picture.namedOnNode(n)),
    )} as ${n.id} <<node.${n.kind}>>`;
    // Graphviz lays out nested elements best when the nested nodes come first, then the simple elements.
    const inner = [...children(n.id).flatMap((c) => nodeBlock(c, `${indent}  `, seen)), ...picture.onNode(n).map((a) => artifactLine(a, n, picture, `${indent}  `))];
    const block = inner.length ? [`${head} {`, ...inner, `${indent}}`] : [head];
    if (!n.repeatedFor) return block;
    return [`${outer}rectangle ${label(wrapLabel(`${plain(`For each ${n.repeatedFor}`)} [1..*]`, 45))} as ${frameOf(n)} #line:5B6877;line.dashed {`, ...block, `${outer}}`];
  };

  const seen = new Set<string>();
  const env = model.environment;
  const lines = [
    '@startuml deployment',
    ...(options.smetana ? ['!pragma layout smetana'] : []),
    ...(options.title ? [`title ${plain(options.title)}`] : []),
    'skinparam shadowing false',
    ...PLANTUML_SKIN,
    'hide stereotype',
    'left to right direction',
    '',
    `frame "${[plain(`${env.name}${MARK[env.basis]}`), factLine(env.factIds)].filter(Boolean).join(' ')}" as ${env.id} <<environment.${env.kind}>> {`,
    ...roots.filter((n) => n.kind !== 'external_node').flatMap((n) => nodeBlock(n, '  ', seen)),
    '}',
    ...roots.filter((n) => n.kind === 'external_node').flatMap((n) => nodeBlock(n, '', seen)),
    '',
    ...model.paths.flatMap((p) => {
      const logical = [...p.connectorIds, ...p.storeIds, ...p.relationshipIds, ...p.factIds].join('|') || 'unknown';
      return [
        `' [${p.id}] NETWORK(protocols=${p.protocol},logical=${logical})`,
        `${p.fromNodeId} -- ${p.toNodeId} : ${p.id} · ${p.protocol === 'unknown' ? 'protocol not stated' : `${p.protocol.split('|').join(', ')} (${plain(p.protocolSources.join(', '))})`}`,
      ];
    }),
    ...legend(model, picture, options),
    '@enduml',
    '',
  ];
  return lines.join('\n');
}

/**
 * The SVG of PlantUML 1.2026 draws a node that contains something as `<g class="cluster">` and a leaf as
 * `<g class="entity">`, both with `data-qualified-name` = the dotted path of aliases (spiked 2026-12-05), and every
 * path as `<g class="link">`. Each node, every artifact that is drawn and the frames must appear; links must match the paths.
 */
export function checkRendered(svg: string, model: DeploymentModel): Finding[] {
  const drawn = new Set<string>();
  for (const tag of svg.match(/<g\b[^>]*\bclass="(?:cluster|entity)"[^>]*>/g) ?? []) {
    const name = /data-qualified-name="([^"]*)"/.exec(tag)?.[1];
    if (name) drawn.add(name.split('.').at(-1)!);
  }
  const nodeOf = (a: DeploymentArtifact) => model.nodes.find((n) => n.id === model.deployments.find((d) => d.artifactId === a.id)?.nodeId);
  const expected = [
    model.environment.id, ...model.nodes.filter((n) => n.repeatedFor).map(frameOf), ...model.nodes.map((n) => n.id),
    ...model.artifacts.filter((a) => nodeOf(a) && !standsForItsNode(a, nodeOf(a))).map((a) => a.id),
  ];
  const missing = expected.filter((id) => !drawn.has(id));
  const links = (svg.match(/<g\b[^>]*\bclass="link"[^>]*>/g) ?? []).length;
  const out: Finding[] = [];
  if (missing.length) out.push(finding(RULES.RENDER_MISMATCH, 'warning', '/svg', `The SVG does not show ${missing.join(', ')}.`));
  if (links !== model.paths.length) out.push(finding(RULES.RENDER_MISMATCH, 'warning', '/svg', `The SVG shows ${links} links for ${model.paths.length} communication paths.`));
  return out;
}
