import { Check as CheckMark, cx, FindingList, Sheet, Spinner } from '../../ui';
import { inWords } from './in-words';
import { leftOut } from './left-out';
import { LeftOut } from './LeftOut';
import type { Check } from './useCandidate';
import { plural } from '../../pipeline/format';

const PASSED = [
  'Matches the structured Solution Architect requirements schema',
  'No duplicate IDs or actors',
  'Valid metric and constraint priorities',
];
const LINE = 'm-0 px-3.5 py-3 text-ink-2';

interface InputCheckProps {
  /** False before any input is chosen. */
  chosen: boolean;
  /** The input that is checked, to say what is wrong with it in its own words. */
  raw: unknown;
  /** Step 0's verdict; null while it is being checked. */
  check: Check | null;
  /** Takes the input with what it leaves out written as not given; null for a case, which is never changed. */
  onRecord: ((input: unknown, names: string[]) => void) | null;
  /** What was written as not given that way (left-out.ts gapNames). */
  recorded: string[];
}

/** What step 0 (code only, no LLM) says about the candidate input, and the click that settles fields it only leaves out. */
export function InputCheck({ chosen, raw, check, onRecord, recorded }: InputCheckProps) {
  const found = onRecord && check ? leftOut(raw, check.findings) : null;
  const findings = check && <FindingList findings={check.findings.map((f) => ({ ...f, message: inWords(f, raw), where: f.path }))} />;
  return (
    <Sheet strip={['Checked in code', check ? plural(check.findings.length, 'finding') : '…']}>
      {!chosen ? <p className={LINE}>Choose an input to check.</p>
        : !check ? <p className={cx(LINE, 'flex items-center gap-2')}><Spinner />Checking…</p>
        : check.findings.length === 0 ? (
          <ul className="m-0 grid list-none gap-[7px] px-3.5 pb-3 pt-2.5">
            {PASSED.map((text) => <li key={text} className="flex items-center gap-2.5"><CheckMark on label="passed" />{text}</li>)}
          </ul>
        ) : (
          <>
            <p className={cx('m-0 px-3.5 py-2 font-semibold', check.ok ? 'text-ink' : 'text-bad')}>
              {check.ok ? 'Can run, but some findings need a look.' : `Cannot run until the blocking findings are fixed${onRecord && !found ? ', in the JSON or in the form' : ''}.`}
            </p>
            {found && onRecord ? (
              <>
                <LeftOut raw={raw} found={found} onRecord={onRecord} />
                <details><summary className="cursor-pointer px-3.5 py-2 text-meta font-semibold">Or write them into the JSON yourself</summary>{findings}</details>
              </>
            ) : findings}
          </>
        )}
      {recorded.length > 0 && <p className="m-0 border-t border-line-2 px-3.5 py-2.5 text-ink-2"><b className="font-semibold text-ink">Recorded as not given, as you asked:</b> {recorded.join('; ')}.</p>}
    </Sheet>
  );
}
