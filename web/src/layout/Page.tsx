import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { cx, Empty, Spinner } from '../ui';

// The two regions every screen is laid out in: a middle that scrolls and a bar pinned under it.

interface ScrollProps {
  children: ReactNode;
  className?: string;
  /** Stretch the content to the height of the screen (a drawing that fills what is left). */
  fill?: boolean;
  /** When it changes the middle goes back to its top: the next step of a stage starts at its title. */
  resetKey?: string;
}

/**
 * The middle of a screen; the only part that scrolls. `relative`: what is placed absolutely inside it (the hidden
 * radio of a choice) scrolls with it instead of making the page itself taller than the window.
 */
export function Scroll({ children, className, fill, resetKey }: ScrollProps) {
  const middle = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (middle.current) middle.current.scrollTop = 0;
  }, [resetKey]);
  return (
    <main ref={middle} className="relative min-h-0 flex-1 overflow-auto px-4 pb-4 pt-[18px] sm:px-7">
      <div className={cx('mx-auto grid w-full max-w-[1480px] grid-cols-[minmax(0,1fr)] gap-3.5', fill && 'min-h-full', className)}>{children}</div>
    </main>
  );
}

/** Pinned under the scrolling middle: the action of the screen, or its record switch. */
export const BottomBar = ({ children }: { children: ReactNode }) => (
  <section aria-label="Screen actions" className="flex min-h-[46px] flex-none flex-wrap items-center gap-x-5 gap-y-2 border-t-[1.5px] border-ink bg-sheet px-4 py-1.5 sm:px-7">
    {children}
  </section>
);

export const Loading = () => <Empty><Spinner /> Loading artefacts…</Empty>;
