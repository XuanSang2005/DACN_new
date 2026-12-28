import { useEffect, useRef, type ReactNode } from 'react';
import { cx, TAG, useFade } from '../../ui';

// The sheet over the drawing's top-right corner with what was picked: one dependency (EdgePanel), or
// the dependencies on a component that have no line (FoldedPanel).

interface PanelProps {
  /** Names the panel for assistive technology. */
  label: string;
  /** The mono line at its top. */
  tag: string;
  onClose: () => void;
  children: ReactNode;
}

/** Fades the last line out while more is below it. */
const FADE = '[mask-image:linear-gradient(to_bottom,black_calc(100%-32px),transparent)]';

export function Panel({ label, tag, onClose, children }: PanelProps) {
  const sheet = useRef<HTMLElement>(null);
  const body = useFade<HTMLDivElement>(label);
  // The entry of the list that opened this is gone with the list: the focus goes on here instead of being lost.
  useEffect(() => {
    if (document.activeElement === document.body) sheet.current?.focus();
  }, []);
  return (
    // Presses and keys in the panel belong to it, not to the drawing's pan and zoom.
    <section ref={sheet} tabIndex={-1} aria-label={label} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onClose(); }}
      className="absolute right-2 top-2 z-10 flex max-h-[calc(100%-16px)] w-[min(340px,calc(100%-16px))] cursor-default flex-col gap-1.5 rounded-[3px] border-[1.5px] border-ink bg-sheet px-3.5 pb-3 pt-2.5 shadow-sheet">
      <div className="flex flex-none items-baseline justify-between gap-2">
        <span className={TAG}>{tag}</span>
        <button type="button" aria-label="Close" onClick={onClose} className="-mr-1.5 border-0 bg-transparent px-1.5 font-mono text-meta text-ink-2 hover:text-ink">✕</button>
      </div>
      {/* Taller than the frame: it scrolls under the close button. */}
      <div ref={body.ref} onScroll={body.update} className={cx('grid min-h-0 gap-1.5 overflow-auto', body.more && FADE)}>{children}</div>
    </section>
  );
}
