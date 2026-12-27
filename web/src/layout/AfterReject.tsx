import { StartAgain } from './StartAgain';

/** The way on after a rejection: a new run that opens with this run's answers filled in, to be changed. */
export const AfterReject = () => (
  <div className="grid justify-items-start gap-2 border-t border-line-2 pt-2">
    <p className="m-0 text-ink-2">
      Another model needs other answers. A new run opens with this run’s filled in, for you to change or add to.
    </p>
    <StartAgain>Start a new run with these answers</StartAgain>
  </div>
);
