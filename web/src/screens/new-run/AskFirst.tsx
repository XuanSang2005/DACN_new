import { useState, type ButtonHTMLAttributes } from 'react';
import { Button } from '../../ui';

interface AskFirstProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> {
  /** What the button says once it was pressed; null when there is nothing to lose, and one press does it. */
  question: string | null;
  onConfirm: () => void;
}

/** A small button for what cannot be taken back: the first press asks, the second does it. Leaving the button is a no. */
export function AskFirst({ question, onConfirm, children, ...rest }: AskFirstProps) {
  const [asked, setAsked] = useState(false);
  const press = () => {
    if (question !== null && !asked) return setAsked(true);
    setAsked(false);
    onConfirm();
  };
  return (
    <Button size="sm" variant="quiet" {...rest} {...(asked ? { 'aria-label': undefined } : {})} onClick={press} onBlur={() => setAsked(false)}>
      <span aria-live="polite">{asked ? <span className="text-bad">{question}</span> : children}</span>
    </Button>
  );
}
