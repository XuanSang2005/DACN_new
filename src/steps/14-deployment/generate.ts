import type { Finding } from '../../contracts/finding.js';
import { AIR, bold, creoleWidth, muted, sprite, tint } from '../../core/creole.js';
import { escapeText, PLANTUML_SKIN } from '../../core/plantuml.js';
import { COLORS } from '../../core/plantuml-colors.js';
import { LEGEND_SIZE, legendLines, type Note, SPACER, type TextCell } from '../../core/plantuml-legend.js';
import { fillLines } from '../../core/text-width.js';
import type { Basis, CommunicationPath, DeploymentArtifact, DeploymentFact, DeploymentInput, DeploymentModel, DeploymentNode, NodeKind } from './contract.js';
import { NAMED_STORES } from './derive.js';
import { finding, RULES } from './rules.js';

// Deployment model → PlantUML. The source keeps to a subset of the Architecture KB profile ARCH_KB_PUML_PROFILE_V1_1 (§5): one
// environment frame `<<environment.*>>`, nodes `<<node.*>>`, artifacts nested in their node (UML §19.2.4 prefers nesting to
// «deploy» arrows), data stores as `database`, external nodes outside the frame, and for each path a comment with its
// statement `[P1] NETWORK(protocols=…,logical=…)`. The picture says the same in words: the stereotypes are hidden, a path has its
// number and its protocol, or `(?)` where none is stated. Aliases are the record ids, so the SVG check can find every element. A box
// says its name in bold, then in plain words what is in it, its platform and how many of it there are, then in small the facts it
// rests on, by id: the legend is where to look them up, by the box or path they are on, with what they mean and their requirement.
//
// The drawing reads from left to right: clients, the nodes, external systems. Graphviz orders the boxes of one column from the bottom
// up, as they are declared, and hidden links keep that order; core/tidy-lines.ts then draws the paths.

export interface GenerateOptions {
  title?: string;
  /** Graphviz missing: PlantUML's built-in smetana layout. */
  smetana?: boolean;
  /** The facts the model was derived from, for the legend and the statements an isolated node and a client program quote. */
  facts?: readonly DeploymentFact[];
  /** What the model was derived from: names of the data, and what the dependencies and connectors on a path are. Without it the legend has their ids only. */
  input?: Pick<DeploymentInput, 'stores' | 'relationships' | 'connectors'>;
  /** The width of the drawing, in px, which the table then has too where that is enough for its text. */
  tableWidth?: number;
}

/** After a name, as the component diagram marks an unknown basis; an explicit one needs no mark. */
const MARK: Record<Basis, string> = { explicit: '', inferred: ' (inferred)', unknown: ' (?)' };
const KIND_WORDS: Record<Exclude<NodeKind, 'unknown'>, string> = {
  physical_host: 'physical host', virtual_machine: 'virtual machine', container: 'container', client_device: 'client device', external_node: 'external system',
  managed_database_service: 'managed database',
};

/** What nothing confirms, in the colour the legend gives it. */
const OPEN = tint(COLORS.wait, '(?)');

/** Text from the input or the LLM on one line, escaped so PlantUML prints it literally (no new lines, no creole). */
const plain = (text: string) => escapeText(text.replace(/\s+/g, ' ').trim());
/** A quoted label, one entry per line; empty entries are left out. */
const label = (...lines: (string | false)[]) => `"${lines.filter(Boolean).join('\\n')}"`;
/**
 * What a line of text may take in px, by the box it is in: an artifact or a store, a node on its own, a node around other boxes. Each
 * kind has margins of its own, so with these limits, and the least widths in LAYOUT, no text makes a box wider than its neighbours.
 */
const ROOM = { artifact: 230, node: 220, around: 244 };
/** Font size of a name; the lines under it are smaller and say so themselves. */
const NAME_SIZE = 13;
/** A line in one style: PlantUML ends a style with its line. */
type Style = (line: string) => string;
const body: Style = (line) => `<size:12>${line}</size>`;
const small: Style = (creole) => `<size:11>${muted(creole)}</size>`;
/** Items on as few lines of a box as they need, broken between two of them only; every line but the last ends with `end`. */
const boxLines = (items: readonly string[], between: string, style: Style, width: number, end = '') => fillLines(items, `${end}${between}`, width, (l) => creoleWidth(style(l), NAME_SIZE))
  .map((line, i, lines) => style(i < lines.length - 1 ? `${line}${end}` : line));
const content = (text: string, width = ROOM.artifact) => boxLines(text.split(' '), ' ', body, width).join('\\n');
/** A name, and behind it whether anything confirms it. */
function heading(text: string, basis: Basis = 'explicit', width = ROOM.artifact): string {
  const lines = boxLines(text.split(' '), ' ', bold, width);
  const mark = basisMark(basis);
  return (mark ? [...lines.slice(0, -1), ...fillLines([lines.at(-1)!, small(mark)], ' ', width, (l) => creoleWidth(l, NAME_SIZE))] : lines).join('\\n');
}

/** The last lines of a box, in small: what kind of thing it is, then its marks in braces, ids to look up in the legend. */
function smallPrint(words: readonly (string | false)[], marks: readonly string[] = [], width = ROOM.artifact): string {
  const said = words.filter((w) => w !== false);
  const braced = marks.map((mark, i) => `${i === 0 ? '{' : ''}${mark}${i === marks.length - 1 ? '}' : ''}`);
  // The marks stay together: they follow the words only when all of them fit on that line.
  const marked = boxLines(braced, ' ', small, width, ',');
  return (marked.length > 1 ? [...boxLines(said, ' · ', small, width), ...marked] : boxLines([...said, ...(marks.length ? [braced.join(', ')] : [])], ' · ', small, width)).join('\\n');
}
const basisMark = (basis: Basis) => basis !== 'explicit' && (basis === 'unknown' ? OPEN : MARK[basis].trim());
/** `kind`, `kind and platform`, `number, kind and platform`. */
const listed = (words: readonly string[]) => [words.slice(0, -1).join(', '), words.at(-1)].filter(Boolean).join(' and ');
/** Between the name of a box and what is in it. */
const GAP = '<$gap>';
/** As wide as the boxes in a node: under its title, it makes the title start where their text does. */
const WIDE = '<$wide>';

/** Products and platforms as texts name them, with a version that follows the name. */
const PLATFORM = new RegExp(`(?<![\\w.])(?:${[
  'Oracle(?: Database)?', 'PostgreSQL', 'MySQL', 'MariaDB', '(?:Microsoft )?SQL Server', 'MongoDB', 'SQLite', 'Redis', 'Cassandra', 'DynamoDB',
  'Java', 'Node\\.js', 'Python', '\\.NET', 'PHP', 'Ruby', 'Linux', 'Windows(?: Server)?', 'macOS', 'Android', 'iOS', 'Kubernetes', 'Docker',
].join('|')})(?!\\w)(?: \\d+(?:\\.\\d+)*)?`);
/** The platforms the facts of these kinds name, each by the first name in its statement: what comes after it is a preference or a detail. */
const platformsIn = (facts: readonly DeploymentFact[], ids: readonly string[], kinds: readonly DeploymentFact['kind'][]) =>
  [...new Set(facts.filter((f) => ids.includes(f.id) && kinds.includes(f.kind) && f.basis !== 'unknown').flatMap((f) => PLATFORM.exec(f.statement)?.[0] ?? []))];

/** The data items of a store are in its box when they fit on this many lines; a longer list is in the legend. */
const LINES_OF_ITEMS = 2;
const itemLines = (items: readonly string[]) => boxLines(items.map(plain), ' ', body, ROOM.artifact, ',');

/**
 * An external system is one box, and so is a client with nothing else on it: the artifact on its own node would only repeat the
 * name of the node, or say that a client runs a client program.
 */
const standsForItsNode = (model: DeploymentModel, a: DeploymentArtifact, n: DeploymentNode | undefined) => (a.kind === 'external' && n?.kind === 'external_node')
  || (a.kind === 'client_app' && n?.kind === 'client_device' && model.deployments.filter((d) => d.nodeId === n.id).length === 1);

// ------------------------------------------------------------------ what the picture shows of each record

/** Shared by the picture and the legend that explains it. */
function pictureOf(model: DeploymentModel, { facts = [], input }: GenerateOptions) {
  const artifacts = new Map(model.artifacts.map((a) => [a.id, a]));
  const deployedOn = (n: DeploymentNode) => model.deployments.filter((d) => d.nodeId === n.id).map((d) => artifacts.get(d.artifactId)).filter((a): a is DeploymentArtifact => a !== undefined);
  const onNode = (n: DeploymentNode) => deployedOn(n).filter((a) => !standsForItsNode(model, a, n));
  const factsOf = (ids: readonly string[], kind: DeploymentFact['kind']) => facts.filter((f) => f.kind === kind && ids.includes(f.id));
  /** Statements a box holds in full: what sets a node apart, unless it says so in words, and what a client is. */
  const quotedOnArtifact = (a: DeploymentArtifact) => (a.kind === 'client_app' ? factsOf(a.factIds, 'client') : []);
  const quotedOnNode = (n: DeploymentNode) => [
    ...(n.origin === 'isolation' && !n.repeatedFor ? factsOf(n.factIds, 'isolation') : []),
    ...deployedOn(n).filter((a) => standsForItsNode(model, a, n)).flatMap(quotedOnArtifact),
  ];
  /** A fact as a mark, with `(?)` when nothing confirms it. */
  const markOf = (id: string) => (facts.some((f) => f.id === id && f.basis === 'unknown') ? `${id} ${OPEN}` : id);
  /** The facts a box names by id: not those it quotes, nor, on a node, those an artifact on it names. */
  const namedOnArtifact = (a: DeploymentArtifact) => a.factIds.filter((id) => !quotedOnArtifact(a).some((f) => f.id === id));
  const namedOnNode = (n: DeploymentNode) => {
    const elsewhere = new Set([...onNode(n).flatMap((a) => a.factIds), ...quotedOnNode(n).map((f) => f.id)]);
    return n.factIds.filter((id) => !elsewhere.has(id));
  };

  /** Without the requirement a node comes from: a requirement is no name, and the legend gives it as the source. */
  const shortName = (n: DeploymentNode) => {
    const [kind, ...rest] = n.name.split(' · ');
    const from = rest.join(' · ');
    if (n.origin === 'style') return `Nodes of ${from}`;
    const sources = facts.filter((f) => n.factIds.includes(f.id)).flatMap((f) => [f.requirementId, f.id]);
    return (n.origin === 'isolation' || n.origin === 'client') && from && from.split(', ').every((id) => sources.includes(id)) ? kind! : n.name;
  };
  /** How a node is called in the picture and in the legend. Clients may share a name: each quotes what sets it apart. */
  const nodeTitle = (n: DeploymentNode) => {
    const name = shortName(n);
    return n.origin !== 'client' && model.nodes.some((m) => m !== n && shortName(m) === name) ? n.name : name;
  };

  const storesOf = (a: DeploymentArtifact) => input?.stores.filter((s) => a.dataIds.includes(s.id)) ?? [];
  const itemsOf = (a: DeploymentArtifact) => a.dataIds.map((id) => storesOf(a).find((s) => s.id === id)?.name ?? id);
  /** The quanta whose components use a store. Without the input only the one it belongs to alone is known. */
  const usersOf = (a: DeploymentArtifact) => {
    const components = new Set(storesOf(a).flatMap((s) => s.componentIds));
    const users = model.artifacts.flatMap((u) => (u.quantumId && u.kind === 'deployable_unit' && u.manifests.some((c) => components.has(c)) ? [u.quantumId] : []));
    return users.length > 0 ? users : a.quantumId ? [a.quantumId] : [];
  };
  /** A store whose items are listed in the legend, under its own id. */
  const isListed = (a: DeploymentArtifact) => a.kind === 'data_store' && a.dataIds.length > NAMED_STORES && itemLines(itemsOf(a)).length > LINES_OF_ITEMS;
  const artifactTitle = (a: DeploymentArtifact) => {
    if (a.kind === 'deployable_unit') return `Quantum ${a.quantumId}`;
    if (a.kind === 'client_app') return 'Client program';
    if (a.kind !== 'data_store') return a.name;
    // The model names a store by its items or their number; both stand in the box, under whose data it is.
    const users = usersOf(a);
    return users.length === 0 ? 'Data' : `Data of ${listed(users)}`;
  };
  return { facts, markOf, onNode, quotedOnNode, quotedOnArtifact, namedOnNode, namedOnArtifact, nodeTitle, artifactTitle, itemsOf, isListed };
}
type Picture = ReturnType<typeof pictureOf>;

/** Statements in quotation marks; the requirements they come from stand in small under them. */
const quote = ({ statement }: DeploymentFact) => `<U+201C>${plain(statement)}<U+201D>`;
const sourcesOf = (quoted: readonly DeploymentFact[]) => [...new Set(quoted.flatMap((f) => (f.requirementId ? [plain(f.requirementId)] : [])))];

function artifactLine(a: DeploymentArtifact, picture: Picture, indent: string): string {
  const quoted = picture.quotedOnArtifact(a);
  // The data of a large store is a mark like a fact: the legend lists it.
  const last = smallPrint(sourcesOf(quoted), [...(picture.isListed(a) ? [a.id] : []), ...picture.namedOnArtifact(a).map(picture.markOf)]);
  const name = heading(plain(picture.artifactTitle(a)));
  if (a.kind === 'data_store') {
    const product = platformsIn(picture.facts, a.factIds, ['database_product']).map(plain).join(', ');
    const items = picture.isListed(a) ? content([product, `${a.dataIds.length} items`].filter(Boolean).join(' · ')) : [product && content(product), ...itemLines(picture.itemsOf(a))].filter(Boolean).join('\\n');
    // The curve at the bottom of a store runs through its last line without some air under it.
    return `${indent}database ${label(name, GAP, items, last, SPACER)} as ${a.id} <<data_store>>`;
  }
  if (a.kind === 'client_app') return `${indent}artifact ${label(name, GAP, ...quoted.map((f) => content(quote(f))), last)} as ${a.id} <<client_app>>`;
  if (a.kind === 'external') return `${indent}artifact ${label(name, last)} as ${a.id} <<external>>`;
  // The name of a quantum joins those of its components (13-integration/connectors.ts): one per line here.
  const components = a.name.split(' + ').map((part) => content(plain(part)));
  return `${indent}artifact ${label(name, GAP, ...components, last && GAP, last)} as ${a.id} <<instance-of:${a.quantumId}>>`;
}

// ------------------------------------------------------------------ the legend

/** In px, for a line of each column; the meaning gets more under a wide drawing. */
const WIDTH = { where: 205, meaning: 580, source: 125 };

/** One mark of the picture: a fact, a dependency, a connector, the data of a store or, without a mark of its own, `(?)`. */
interface Entry { mark: string; basis: Basis; meaning: TextCell; source: readonly string[] }

/** Items of a list as the lines of a cell. */
const listLines = (items: readonly string[], separator: string, width: number) =>
  fillLines(items.map(plain), `${separator} `, width, (l) => creoleWidth(l, LEGEND_SIZE)).map((line, i, lines) => (i < lines.length - 1 ? `${line}${separator}` : line));
const wrapped = (text: string, width: number, style: Style = (l) => l) => fillLines(plain(text).split(' '), ' ', width, (l) => creoleWidth(style(l), LEGEND_SIZE)).map(style);

/**
 * What each mark means, under the box or path it is on: the environment, the nodes, the artifacts, then the paths. A fact that
 * several boxes name is explained once, under all of them, and so are the paths of the clients: they carry no dependency of the model.
 */
function entriesByPlace(model: DeploymentModel, picture: Picture, { facts = [], input }: GenerateOptions): Map<string, Entry[]> {
  const { environment, nodes, artifacts, paths } = model;
  const places = new Map<string, Entry[]>();
  const add = (place: string, ...entries: Entry[]) => { if (entries.length) places.set(place, [...(places.get(place) ?? []), ...entries]); };

  const placesOf = new Map<string, Set<string>>();
  const boxes: [string, readonly string[]][] = [
    [environment.name, environment.factIds], ...nodes.map((n): [string, string[]] => [picture.nodeTitle(n), picture.namedOnNode(n)]),
    ...nodes.flatMap((n) => picture.onNode(n)).map((a): [string, string[]] => [picture.artifactTitle(a), picture.namedOnArtifact(a)]),
  ];
  for (const [place, ids] of boxes) for (const id of ids) placesOf.set(id, (placesOf.get(id) ?? new Set()).add(place));
  for (const [id, on] of placesOf) {
    const f = facts.find((x) => x.id === id);
    if (f) add([...on].join(', '), { mark: f.id, basis: f.basis, meaning: (width) => wrapped(f.statement, width), source: [f.requirementId ?? 'none'] });
  }
  for (const a of artifacts.filter(picture.isListed)) {
    add(picture.artifactTitle(a), { mark: a.id, basis: 'explicit', meaning: (width) => listLines(picture.itemsOf(a), ';', width), source: [] });
  }

  const entry = (mark: string, meaning: string | undefined, source: readonly string[] = [], basis: Basis = 'explicit'): Entry => ({ mark, basis, meaning: (width) => wrapped(meaning ?? '', width), source });
  for (const p of paths) {
    const outside = nodes.find((n) => n.kind === 'external_node' && [p.fromNodeId, p.toNodeId].includes(n.id));
    add(outside ? `${p.id} · ${outside.name}` : p.id,
      ...p.connectorIds.map((id) => {
        const c = input?.connectors.find((x) => x.id === id);
        const how = c?.kind === 'shared_data' ? 'shared data' : c?.communication === 'unknown' ? 'mode unknown' : `${c?.communication} ${c?.kind}`;
        return entry(id, c && `${c.fromQuantum} → ${c.toQuantum}, ${how}`, c?.sourceRequirementIds);
      }),
      ...artifacts.filter((a) => a.dataIds.some((id) => p.storeIds.includes(id))).map((a) => entry(a.id, a.name)),
      ...p.relationshipIds.map((id) => {
        const r = input?.relationships.find((x) => x.id === id);
        return entry(id, r?.capability, r?.requirementIds, r?.basis);
      }));
  }
  const ofClients = paths.filter((p) => p.protocol === 'unknown' && p.connectorIds.length + p.storeIds.length + p.relationshipIds.length === 0);
  if (ofClients.length > 0) add(ofClients.map((p) => p.id).join(', '), entry('', 'How the clients reach the system: no requirement states a protocol.', [], 'unknown'));
  return places;
}

const entryMark = ({ mark, basis }: Entry) => [mark && bold(mark), basis === 'unknown' ? OPEN : basis === 'inferred' && muted(MARK[basis].trim())].filter(Boolean).join(' ');

function legend(model: DeploymentModel, picture: Picture, options: GenerateOptions): string[] {
  const places = entriesByPlace(model, picture, options);
  const entries = [...places.values()].flat();
  const bases = new Set([model.environment.basis, ...model.nodes.map((n) => n.basis), ...entries.map((e) => e.basis)]);
  const has = (mark: RegExp) => entries.some((e) => mark.test(e.mark));
  const when = (shown: boolean, ...notes: string[]) => (shown ? notes : []);
  // Only the signs that are in the picture.
  const above: Note[] = [
    { name: 'Boxes', notes: ['cube: node', ...when(model.nodes.some((n) => picture.onNode(n).some((a) => a.kind !== 'data_store')), 'page: artifact'),
      ...when(model.artifacts.some((a) => a.kind === 'data_store'), 'cylinder: stored data')] },
    { name: 'Quantum', notes: when(model.artifacts.some((a) => a.kind === 'deployable_unit'), 'components that are built and deployed together') },
    { name: 'Marks', notes: [...when(has(/^F\d/), 'F: fact from a requirement'), ...when(has(/^A\d/), 'A: items of a store'), ...when(model.paths.length > 0, 'P: communication path'),
      ...when(has(/^REL\d/), 'REL: dependency with that number in the component diagram'), ...when(has(/^X\d/), 'X: connector of the system diagram')] },
    { name: 'Basis', notes: [
      ...when(bases.has('unknown'), '(?): unknown, needs Solution Architect confirmation'), ...when(model.paths.some((p) => p.protocol === 'unknown'), '(?) on a path: its protocol is not stated'),
      ...when(bases.has('inferred'), '(inferred): derived, not stated')] },
  ];
  const groups = [...places].map(([place, entries]) => entries.map((e, i) => [
    i === 0 ? wrapped(place, WIDTH.where, bold) : [], [entryMark(e)], e.meaning, listLines(e.source, ',', WIDTH.source).map(muted),
  ]));
  return legendLines({ above, table: { head: ['Where', 'Mark', 'Meaning', 'Source'], groups, text: WIDTH.meaning, width: options.tableWidth } });
}

// ------------------------------------------------------------------ the picture

/** Boxes of one width, so that a column has straight sides (each kind of box adds its own margins), and titles that start at the left. */
const LAYOUT: readonly string[] = [
  '<style>', 'artifact { MinimumWidth 230 }', 'database { MinimumWidth 240 }', 'node { MinimumWidth 220 }',
  'composite { title {', '  FontStyle plain', '  HorizontalAlignment left', '} }', '</style>',
  ...sprite('wide', 1, ROOM.artifact),
  'skinparam nodesep 22', 'skinparam ranksep 50',
  'hide stereotype',
  'left to right direction',
];

/** One column from top to bottom, for Graphviz: declared from the bottom up, each box linked to the next. */
const stack = (ids: readonly string[], indent = '') => ids.slice(1).map((id, i) => `${indent}${id} -[hidden]> ${ids[i]}`).reverse();

function pathLabel(p: CommunicationPath): string {
  if (p.protocol === 'unknown') return small(`${p.id} ${OPEN}`);
  return `${small(`${p.id} ·`)} <size:12>${p.protocol.split('|').join(', ')}</size> ${small(`(${plain(p.protocolSources.join(', '))})`)}`;
}

/** PlantUML of one deployment model. */
export function generateDeployment(model: DeploymentModel, options: GenerateOptions = {}): string {
  const picture = pictureOf(model, options);
  const children = (id: string | null) => model.nodes.filter((n) => n.parentId === id);
  const nodeIds = new Set(model.nodes.map((n) => n.id));
  const roots = model.nodes.filter((n) => n.parentId === null || !nodeIds.has(n.parentId));

  const nodeBlock = (n: DeploymentNode, indent: string, seen: Set<string>): string[] => {
    if (seen.has(n.id)) return [];
    seen.add(n.id);
    const inside = picture.onNode(n);
    const holds = inside.length > 0 || children(n.id).length > 0;
    const room = holds ? ROOM.around : ROOM.node;
    const quoted = picture.quotedOnNode(n);
    const platforms = platformsIn(picture.facts, n.factIds, ['runtime', 'operating_system']);
    const inWords = [...quoted.map(quote), ...(n.repeatedFor ? [plain(`one for each ${n.repeatedFor}`)] : []), platforms.map(plain).join(', ')].filter(Boolean);
    // The kind, where the name does not tell it, and what no fact says; a style that spreads a quantum over nodes does not say over how many.
    const kind = n.kind !== 'unknown' && !n.name.toLowerCase().includes(KIND_WORDS[n.kind]) && KIND_WORDS[n.kind];
    const unstated = [
      ...(n.kind === 'unknown' ? [...(n.origin === 'style' ? ['number'] : []), 'kind'] : []),
      ...(platforms.length === 0 && inside.some((a) => a.kind === 'deployable_unit') ? ['platform'] : []),
    ];
    const head = `${indent}node ${label(
      holds && SPACER,
      heading(plain(picture.nodeTitle(n)), n.basis, room),
      inWords.length > 0 && GAP,
      ...inWords.map((text) => content(text, room)),
      smallPrint([kind, unstated.length > 0 && `${listed(unstated)} not stated`, ...sourcesOf(quoted)], picture.namedOnNode(n).map(picture.markOf), room),
      holds && WIDE,
    )} as ${n.id} <<node.${n.kind}>>`;
    // Graphviz lays out nested elements best when the nested nodes come first, then the simple elements.
    const inner = [
      ...children(n.id).flatMap((c) => nodeBlock(c, `${indent}  `, seen)),
      ...inside.map((a) => artifactLine(a, picture, `${indent}  `)).reverse(),
      ...stack(inside.map((a) => a.id), `${indent}  `),
    ];
    return inner.length ? [`${head} {`, ...inner, `${indent}}`] : [head];
  };

  /** Clients on the left, external systems on the right: a path has no direction, so its ends can be named in this order. */
  const ends = (p: CommunicationPath): [string, string] => {
    const kind = (id: string) => model.nodes.find((n) => n.id === id)?.kind;
    return kind(p.fromNodeId) === 'external_node' || kind(p.toNodeId) === 'client_device' ? [p.toNodeId, p.fromNodeId] : [p.fromNodeId, p.toNodeId];
  };
  const boxesOf = (id: string) => model.nodes.filter((n) => n.id === id).flatMap(picture.onNode);
  /**
   * PlantUML ties a path to a point under the title of a node. A hidden link to the box in the middle of the node puts the client or the
   * external system beside that box instead, so that the path can be level.
   */
  const beside = (p: CommunicationPath): string[] => {
    const [left, right] = ends(p);
    const [l, r] = [boxesOf(left), boxesOf(right)];
    const middle = (boxes: readonly DeploymentArtifact[]) => boxes[Math.floor((boxes.length - 1) / 2)]!.id;
    return l.length === 0 && r.length > 0 ? [`${left} -[hidden]- ${middle(r)}`] : l.length > 0 && r.length === 0 ? [`${middle(l)} -[hidden]- ${right}`] : [];
  };

  const seen = new Set<string>();
  const env = model.environment;
  const lines = [
    '@startuml deployment',
    ...(options.smetana ? ['!pragma layout smetana'] : []),
    ...(options.title ? [`title ${plain(options.title)}`] : []),
    'skinparam shadowing false',
    ...PLANTUML_SKIN,
    ...LAYOUT,
    '',
    `frame "${AIR}${[bold(plain(env.name)), smallPrint([basisMark(env.basis)], env.factIds.map(picture.markOf))].filter(Boolean).join('  ')}${AIR.repeat(3)}" as ${env.id} <<environment.${env.kind}>> {`,
    ...roots.filter((n) => n.kind !== 'external_node').flatMap((n) => nodeBlock(n, '  ', seen)),
    '}',
    ...roots.filter((n) => n.kind === 'external_node').flatMap((n) => nodeBlock(n, '', seen)),
    '',
    ...model.paths.flatMap((p) => {
      const logical = [...p.connectorIds, ...p.storeIds, ...p.relationshipIds, ...p.factIds].join('|') || 'unknown';
      return [`' [${p.id}] NETWORK(protocols=${p.protocol},logical=${logical})`, `${ends(p).join(' -- ')} : ${pathLabel(p)}`, ...beside(p)];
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
 * path as `<g class="link">`. The frame, each node and every artifact that is drawn must appear; links must match the paths.
 */
export function checkRendered(svg: string, model: DeploymentModel): Finding[] {
  const drawn = new Set<string>();
  for (const tag of svg.match(/<g\b[^>]*\bclass="(?:cluster|entity)"[^>]*>/g) ?? []) {
    const name = /data-qualified-name="([^"]*)"/.exec(tag)?.[1];
    if (name) drawn.add(name.split('.').at(-1)!);
  }
  const nodeOf = (a: DeploymentArtifact) => model.nodes.find((n) => n.id === model.deployments.find((d) => d.artifactId === a.id)?.nodeId);
  const expected = [
    model.environment.id, ...model.nodes.map((n) => n.id),
    ...model.artifacts.filter((a) => nodeOf(a) && !standsForItsNode(model, a, nodeOf(a))).map((a) => a.id),
  ];
  const missing = expected.filter((id) => !drawn.has(id));
  const links = (svg.match(/<g\b[^>]*\bclass="link"[^>]*>/g) ?? []).length;
  const out: Finding[] = [];
  if (missing.length) out.push(finding(RULES.RENDER_MISMATCH, 'warning', '/svg', `The SVG does not show ${missing.join(', ')}.`));
  if (links !== model.paths.length) out.push(finding(RULES.RENDER_MISMATCH, 'warning', '/svg', `The SVG shows ${links} links for ${model.paths.length} communication paths.`));
  return out;
}
