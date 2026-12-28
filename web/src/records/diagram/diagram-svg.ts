import type { Component, Relationship } from '../../api/types';
import { svgElement } from '../../ui';
import { drawnAs, foldedInto, hasModeLetters, matchLinks, type Folded } from './edges';

// The run's diagram.svg, put into the page as real SVG so the components in it can be measured.
// The SVG comes from PlantUML through our own renderer, but it is still cleaned before it is
// mounted (ui/svg.ts).

/** Where a component of the model is drawn, in percent of the drawing. */
export interface Box { id: string; name: string; x: number; y: number; w: number; h: number }

/** A drawn dependency. */
export interface Edge {
  id: string;
  /** Where its label is, in percent of the drawing; null when it has none. */
  label: Omit<Box, 'id' | 'name'> | null;
  /** The number on its line when that is not the one of its id. */
  drawnAs: string | null;
}

export interface MountedDiagram {
  /** Size of the drawing in SVG units (CSS pixels at scale 1). */
  size: { w: number; h: number };
  boxes: Box[];
  edges: Edge[];
  /** The dependencies without a line, by the component they lead to. */
  folded: Folded[];
  /** The lines carry s and a for their mode. */
  letters: boolean;
  /** Which signs are on the lines: a ball in a socket between two components, an arrow to or from an external system. */
  signs: { ball: boolean; arrow: boolean };
}

/** The selected link in the accent; a wide transparent copy of each line makes it easy to hit. */
const LINK_CSS = [
  'g.link[data-rel] { cursor: pointer; }',
  'g.link[data-rel]:hover path:not([data-hit]) { stroke-width: 2 !important; }',
  'g.link[data-selected] path:not([data-hit]), g.link[data-selected] ellipse { stroke: #1f4fe0 !important; stroke-width: 2.5 !important; }',
  'g.link[data-selected] text { fill: #1f4fe0; font-weight: 600; }',
].join('\n');

/** Space left around the drawing once its title and legend are gone, in SVG units. */
const MARGIN = 6;

/**
 * Parses `text`, mounts it in `host` and measures it. The SVG's own title (its revision) and legend
 * are removed: the page names the revision, and the canvas has a legend of its own (Legend.tsx). The
 * viewBox is fitted to what is left. Throws when `text` is not an SVG.
 */
export function mountDiagram(host: HTMLElement, text: string, components: Component[], relationships: Relationship[]): MountedDiagram {
  const svg = svgElement(text, 'Component diagram');
  for (const part of svg.querySelectorAll('g.title, g.legend')) part.remove();
  // Our own CSS for edge selection, added after cleaning (the cleaner drops every <style> of the file).
  const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  style.textContent = LINK_CSS;
  svg.prepend(style);
  host.replaceChildren(svg);

  const content = svg.querySelector<SVGGraphicsElement>(':scope > g') ?? svg;
  const drawn = content.getBBox();
  const frame = drawn.width > 0 && drawn.height > 0
    ? { x: drawn.x - MARGIN, y: drawn.y - MARGIN, w: drawn.width + 2 * MARGIN, h: drawn.height + 2 * MARGIN }
    : { x: 0, y: 0, w: svg.viewBox.baseVal.width || 1, h: svg.viewBox.baseVal.height || 1 };
  svg.setAttribute('viewBox', `${frame.x} ${frame.y} ${frame.w} ${frame.h}`);

  const percent = (e: DOMRect) => ({
    x: ((e.x - frame.x) / frame.w) * 100,
    y: ((e.y - frame.y) / frame.h) * 100,
    w: (e.width / frame.w) * 100,
    h: (e.height / frame.h) * 100,
  });
  const boxes = [...svg.querySelectorAll<SVGGraphicsElement>('g.entity')].flatMap((entity) => {
    const component = componentOf(entity, components);
    return component ? [{ id: component.id, name: component.name, ...percent(entity.getBBox()) }] : [];
  });
  return { size: { w: frame.w, h: frame.h }, boxes, ...markLinks(svg, components, relationships, percent) };
}

/**
 * Tags each link with the dependency it draws (data-rel) and widens its hit line; returns where the labels are and
 * which dependencies have no line. PlantUML names on a link the two entities it joins (data-entity-1 needs data-entity-2).
 */
function markLinks(svg: SVGSVGElement, components: Component[], relationships: Relationship[], percent: (e: DOMRect) => Edge['label']): Pick<MountedDiagram, 'edges' | 'folded' | 'letters' | 'signs'> {
  const componentAt = new Map([...svg.querySelectorAll('g.entity')].map((entity) => [entity.id, componentOf(entity, components)?.id]));
  const links = [...svg.querySelectorAll<SVGGElement>('g.link')].map((g) => {
    const texts = [...g.querySelectorAll<SVGTextElement>('text')];
    const end = (n: 1 | 2) => componentAt.get(g.getAttribute(`data-entity-${n}`) ?? '');
    return { g, texts, from: end(1), to: end(2), label: texts.map((t) => t.textContent).join(' ') };
  });
  const ids = matchLinks(links, relationships);
  const edges = links.flatMap(({ g, texts, label }, i) => {
    const id = ids[i];
    if (!id) return [];
    g.setAttribute('data-rel', id);
    widen(g);
    return [{ id, label: texts.length ? percent(union(texts.map((t) => t.getBBox()))) : null, drawnAs: drawnAs(label, id) }];
  });
  return { edges, folded: foldedInto(ids, components.map((c) => c.id), relationships), letters: hasModeLetters(links.map((l) => l.label)),
    signs: { ball: links.some(({ g }) => g.querySelector('ellipse')), arrow: links.some(({ g }) => !g.querySelector('ellipse')) } };
}

/** A wide transparent copy of the line of a link, so that it is easy to hit. */
function widen(link: SVGGElement): void {
  const hit = link.querySelector('path')?.cloneNode() as SVGPathElement | undefined;
  if (!hit) return;
  hit.removeAttribute('id');
  hit.setAttribute('data-hit', '');
  hit.setAttribute('style', 'stroke:transparent;stroke-width:12;');
  hit.setAttribute('pointer-events', 'stroke');
  link.append(hit);
}

const union = (boxes: DOMRect[]) => {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return new DOMRect(x, y, Math.max(...boxes.map((b) => b.x + b.width)) - x, Math.max(...boxes.map((b) => b.y + b.height)) - y);
};

/** src/steps/8-render/generate.ts names the i-th component of the model `n<i+1>`. */
function componentOf(entity: Element, components: Component[]): Component | undefined {
  const alias = /(?:^|\.)n(\d+)$/.exec(entity.getAttribute('data-qualified-name') ?? '');
  return alias ? components[Number(alias[1]) - 1] : undefined;
}
