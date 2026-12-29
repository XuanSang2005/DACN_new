import { useState } from 'react';
import { Button } from '../../ui';
import { gapNames, type LeftOut as Found, recordGaps } from './left-out';
import { isComplete } from './metric-order';
import { MetricOrderFields } from './MetricOrderFields';

interface LeftOutProps {
  raw: unknown;
  found: Found;
  /** Takes the input with its gaps written out, and which they are. */
  onRecord: (input: unknown, names: string[]) => void;
}

/** A refused input that only leaves fields out: one click writes them as not given. The order of the metrics is chosen here. */
export function LeftOut({ raw, found: { gaps, order: given }, onRecord }: LeftOutProps) {
  const [order, setOrder] = useState(given);
  const names = gapNames(gaps);
  const ready = order === null || isComplete(order);
  return (
    <div className="grid gap-2.5 border-b border-line px-3.5 py-3">
      {names.length > 0 && <p className="m-0"><b className="font-semibold">Only left out:</b> {names.join('; ')}. If you do not know them yet, record them as not given.</p>}
      {order && (
        <>
          <p className="m-0"><b className="font-semibold">Order of the metrics.</b> It has no “not given”, so choose it: which counts most when designs are compared later?</p>
          <MetricOrderFields order={order} onOrder={setOrder} />
        </>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Button variant="accent" disabled={!ready} onClick={() => onRecord(recordGaps(raw, order), names)}>{names.length > 0 ? 'Record as not given and check again' : 'Use this order and check again'}</Button>
        {!ready && <span className="text-meta text-ink-2">Choose the order first.</span>}
      </div>
    </div>
  );
}
