import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { cx } from './cx';
import { usePanZoom } from './usePanZoom';
import { fitScale, startOffset, startScale, type Size } from './zoom';

// A frame a large drawing is panned and zoomed in. The drawing is laid out at its own size and
// scaled; it opens whole when that is readable, else as wide as the frame (zoom.ts), always above
// the zoom controls, which keep a band of their own at the bottom. A drag does not select the text it
// passes; that of an overlay can be copied. Children are placed in drawing units; the scale is also on
// the CSS variable --zoom, so a child can keep a constant screen size with `scale(calc(1 / var(--zoom)))`.

interface ZoomFrameProps {
  /** Size of the drawing in CSS pixels at scale 1; null while it loads. */
  size: Size | null;
  /** When this changes the view goes back to the start (another drawing, another revision). */
  resetKey: string;
  /** Names the drawing for assistive technology, e.g. "Component diagram". */
  label: string;
  /** A press that is not a drag, at a point in the window. */
  onClick?: (x: number, y: number) => void;
  /** Sizes the frame (a height, flex-1, ...). */
  className?: string;
  /** Drawn over the frame, not scaled: a spinner, a panel. */
  overlay?: ReactNode;
  children: ReactNode;
}

/** Room kept free around the drawing inside the frame, in pixels: each side, the top, and the controls at the bottom. */
const PAD = { side: 16, top: 12, bottom: 50 };
const FOCUS_PAD = { left: PAD.side, right: PAD.side, top: PAD.top, bottom: PAD.bottom };
/** From the centre of the frame to the centre of the room the drawing is placed in. */
const LIFT = (PAD.top - PAD.bottom) / 2;

export function ZoomFrame({ size, resetKey, label, onClick, className, overlay, children }: ZoomFrameProps) {
  const area = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Size | null>(null);
  const roomFor = (s: Size) => ({ w: s.w - 2 * PAD.side, h: s.h - PAD.top - PAD.bottom });
  const fit = () => {
    if (room && size) view.view(fitScale(roomFor(room), size), { x: 0, y: LIFT });
  };
  const home = () => {
    if (!room || !size) return;
    const scale = startScale(roomFor(room), size);
    const offset = startOffset(roomFor(room), size, scale);
    view.view(scale, { x: offset.x, y: offset.y + LIFT });
  };
  const view = usePanZoom(area, onClick ?? (() => undefined), home, fit);

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setRoom({ w: el.clientWidth, h: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // A new drawing (or the first measurement of the frame) opens at the start view.
  const measured = room !== null;
  useEffect(home, [resetKey, size?.w, size?.h, measured]);

  // Laid out (at no size) before the drawing is measured, so a child can mount and measure it.
  const placed = { width: size?.w ?? 0, height: size?.h ?? 0, transform: `translate(-50%, -50%) ${view.transform}`, '--zoom': view.zoom } as CSSProperties;
  return (
    <div ref={area} {...view.handlers} tabIndex={0} role="group"
      aria-label={`${label}. Drag or use the arrow keys to pan, + and - to zoom, 0 to fit.`}
      className={cx('relative cursor-grab touch-none select-none overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent active:cursor-grabbing', className)}>
      <div className="absolute left-1/2 top-1/2 origin-center" style={placed} onFocus={(e) => view.onFocus(e, FOCUS_PAD)}>{children}</div>
      <div className="select-text">{overlay}</div>
      <ZoomControls zoom={view.zoom} onIn={view.zoomIn} onOut={view.zoomOut} onFit={() => fit()} />
    </div>
  );
}

function ZoomControls({ zoom, onIn, onOut, onFit }: { zoom: number; onIn: () => void; onOut: () => void; onFit: () => void }) {
  const button = 'border-0 bg-transparent hover:bg-wash';
  return (
    // Presses and keys on the controls must not start a drag, pan or reset the view.
    <div onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}
      className="absolute bottom-2 left-2 flex cursor-default items-center border border-ink bg-sheet font-mono text-meta">
      <button type="button" aria-label="Zoom out" onClick={onOut} className={cx(button, 'size-[30px]')}>−</button>
      <span className="min-w-[46px] text-center">{Math.round(zoom * 100)}%</span>
      <button type="button" aria-label="Zoom in" onClick={onIn} className={cx(button, 'size-[30px]')}>+</button>
      <button type="button" onClick={onFit} title="Show the whole drawing" className={cx(button, 'h-[30px] border-l border-ink px-2.5 font-sans')}>Fit</button>
    </div>
  );
}
