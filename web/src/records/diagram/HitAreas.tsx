import type { MouseEvent } from 'react';
import { cx } from '../../ui';
import type { Box, Edge } from './diagram-svg';

// Buttons laid over the drawing, in percent of it. A mouse press reaches them through the canvas's
// click (it must not turn into a drag first), so their own click handles only the clicks a
// keyboard or a screen reader makes (detail 0): Enter and Space on a focused button.

const place = (b: Omit<Box, 'id' | 'name'>) => ({ left: `${b.x}%`, top: `${b.y}%`, width: `${b.w}%`, height: `${b.h}%` });
const keyboardOnly = (pick: () => void) => (e: MouseEvent) => {
  if (e.detail === 0) pick();
};
const FOCUS = 'focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-accent';

/** A component: found by clicks through data-component, and badged with its open questions. */
export function HitArea({ box, open, focused, onPick }: { box: Box; open: number; focused: boolean; onPick: (id: string) => void }) {
  const outline = focused ? 'outline outline-2 outline-offset-2 outline-accent' : 'hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-rule';
  const questions = open > 0 ? `, ${open} open question${open === 1 ? '' : 's'}` : '';
  return (
    <button type="button" data-component={box.id} title={box.name} aria-pressed={focused} onClick={keyboardOnly(() => onPick(box.id))}
      aria-label={`${box.id} ${box.name}${questions}`}
      className={cx('absolute cursor-pointer rounded-[3px] border-0 bg-transparent p-0', outline, FOCUS)} style={place(box)}>
      {open > 0 && (
        // In the top-right corner of the box, over its component sign: outside the box it would cover the lines that end there and
        // their numbers. Kept at one screen size down to a zoom of 75 %; below that it shrinks with the box, off the name.
        <span aria-hidden className="pointer-events-none absolute right-0 top-0 size-0 origin-top-left" style={{ transform: 'scale(min(1.35, calc(1 / var(--zoom, 1))))' }}>
          <span className="absolute -left-[21px] top-[3px] grid size-[18px] place-items-center rounded-full border-[1.5px] border-white bg-wait font-mono text-[11px] font-semibold leading-none text-white">
            {open}
          </span>
        </span>
      )}
    </button>
  );
}

/** A dependency's label ("17 (?)"): found by clicks through data-rel. */
export function EdgeLabel({ id, box, name, selected, onPick }: { id: string; box: NonNullable<Edge['label']>; name: string; selected: boolean; onPick: (id: string) => void }) {
  return (
    <button type="button" data-rel={id} aria-label={name} aria-pressed={selected} title={name} onClick={keyboardOnly(() => onPick(id))}
      className={cx('absolute cursor-pointer rounded-[2px] border-0 bg-transparent p-0 hover:bg-accent/10', selected && 'bg-accent/15', FOCUS)}
      style={{ ...place(box), margin: '-2px', padding: '2px', boxSizing: 'content-box' }} />
  );
}
