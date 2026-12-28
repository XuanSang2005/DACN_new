import { useEffect, useRef, useState } from 'react';
import type { Component, Relationship } from '../../api/types';
import { Spinner, ZoomFrame } from '../../ui';
import { mountDiagram, type MountedDiagram } from './diagram-svg';
import { EdgePanel } from './EdgePanel';
import { FoldedPanel } from './FoldedPanel';
import { EdgeLabel, HitArea } from './HitAreas';
import { Legend } from './Legend';

// The drawing of the model: the run's SVG with a button over each component and over each
// dependency's label. A component an open question touches carries the number of such
// questions; clicking it focuses it. Clicking a dependency (its line or label) shows its record.
// The dependencies without a line are counted in the legend under the drawing and listed from there.

interface CanvasProps {
  /** URL of the run's diagram.svg. */
  src: string;
  components: Component[];
  /** The model's dependencies; without them the lines are not clickable. */
  relationships?: Relationship[];
  /** Open questions per component id. */
  counts: Map<string, number>;
  /** The focused component, outlined. */
  focus: string | null;
  onFocus: (id: string | null) => void;
}

const NO_RELATIONSHIPS: Relationship[] = [];

export function Canvas({ src, components, relationships = NO_RELATIONSHIPS, counts, focus, onFocus }: CanvasProps) {
  const host = useRef<HTMLDivElement>(null);
  const [diagram, setDiagram] = useState<MountedDiagram | null>(null);
  /** The drawing's size, given to the frame one animation frame after the drawing is known (see below). */
  const [size, setSize] = useState<MountedDiagram['size'] | null>(null);
  const [failed, setFailed] = useState(false);
  // The sheet over the drawing: one dependency, or those without a line into one component.
  const [edge, setEdge] = useState<string | null>(null);
  const [into, setInto] = useState<string | null>(null);
  const names = new Map(components.map((c) => [c.id, c.name]));

  // The run's records arrive anew on every poll; the SVG is fetched and measured again only when
  // the drawing or the records it is matched against change.
  const records = useRef({ components, relationships });
  records.current = { components, relationships };
  const recordsKey = `${components.map((c) => c.id).join(',')}|${relationships.map((r) => `${r.id}:${r.from}>${r.to}`).join(',')}`;

  useEffect(() => {
    let live = true;
    setFailed(false);
    fetch(src)
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error(String(res.status)))))
      .then((text) => live && host.current && setDiagram(mountDiagram(host.current, text, records.current.components, records.current.relationships)))
      .catch(() => {
        if (!live) return;
        setDiagram(null);
        setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [src, recordsKey]);

  // Once the drawing is known the legend gains lines, which makes the frame lower. The frame places
  // the drawing when it gets its size, so it gets it after that change has been measured.
  useEffect(() => {
    const frame = requestAnimationFrame(() => setSize(diagram?.size ?? null));
    return () => cancelAnimationFrame(frame);
  }, [diagram]);

  useEffect(() => {
    const root = host.current;
    if (!root || !diagram) return;
    for (const g of root.querySelectorAll('g.link[data-selected]')) g.removeAttribute('data-selected');
    if (edge) root.querySelector(`g.link[data-rel="${CSS.escape(edge)}"]`)?.setAttribute('data-selected', '');
  }, [edge, diagram]);

  /** One sheet at a time; none without an argument. */
  const show = (next: { edge?: string; into?: string } = {}) => {
    setEdge(next.edge ?? null);
    setInto(next.into ?? null);
  };
  const close = () => show();
  const pickComponent = (id: string) => onFocus(id === focus ? null : id);
  const pickEdge = (id: string) => show(id === edge ? {} : { edge: id });
  // A press that is not a drag: the component or dependency under it, or nothing.
  const click = (x: number, y: number) => {
    for (const n of document.elementsFromPoint(x, y)) {
      if (n instanceof HTMLElement && n.dataset.component !== undefined) return pickComponent(n.dataset.component);
      const rel = n.closest('[data-rel]')?.getAttribute('data-rel');
      if (rel) return pickEdge(rel);
    }
    onFocus(null);
    close();
  };
  const shown = edge ? relationships.find((r) => r.id === edge) : undefined;
  const folded = into ? diagram?.folded.find((f) => f.to === into) : undefined;

  return (
    <div className="flex flex-1 flex-col">
      {failed ? <img src={src} alt="Component diagram" className="max-h-full max-w-full" /> : (
        <ZoomFrame size={size} resetKey={src} label="Component diagram" onClick={click} className="min-h-[276px] flex-1 border border-line bg-sheet/70"
          overlay={<>
            {!diagram && <span className="absolute inset-0 grid place-items-center text-ink-2"><span className="inline-flex items-center gap-2"><Spinner />Loading diagram…</span></span>}
            {shown && <EdgePanel relationship={shown} drawnAs={diagram?.edges.find((e) => e.id === shown.id)?.drawnAs ?? null} names={names} onClose={close} />}
            {folded && <FoldedPanel to={folded.to} dependencies={relationships.filter((r) => folded.ids.includes(r.id))} names={names} onPick={pickEdge} onClose={close} />}
          </>}>
          <div ref={host} className="size-full" />
          {diagram?.boxes.map((b) => <HitArea key={b.id} box={b} open={counts.get(b.id) ?? 0} focused={focus === b.id} onPick={pickComponent} />)}
          {diagram?.edges.map((e) => e.label && <EdgeLabel key={e.id} id={e.id} box={e.label} name={edgeName(relationships, names, e.id)} selected={edge === e.id} onPick={pickEdge} />)}
        </ZoomFrame>
      )}
      <Legend signs={diagram?.signs ?? { ball: false, arrow: false }} letters={diagram?.letters ?? false} folded={diagram?.folded ?? []} total={relationships.length} names={names}
        picked={into} onPick={(id) => show(id === into ? {} : { into: id })} />
    </div>
  );
}

const edgeName = (relationships: Relationship[], names: Map<string, string>, id: string) => {
  const r = relationships.find((x) => x.id === id);
  return r ? `Dependency ${id}: ${names.get(r.from) ?? r.from} needs ${names.get(r.to) ?? r.to} for ${r.capability}` : `Dependency ${id}`;
};
