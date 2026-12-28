import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import type { CaseBrief } from '../../api/types';
import { BottomBar, Scroll } from '../../layout/Page';
import { countRequirements } from '../../records/input';
import { InputPreview } from '../../records/InputPreview';
import { Button, cx, Empty, PageHead } from '../../ui';
import { blockedBy } from './blocked';
import { CASE_NAME, RESERVED_NAMES } from './case-name';
import { invalidText as describeInvalid } from './given';
import { InputCheck } from './InputCheck';
import { SourcePicker } from './SourcePicker';
import { useCandidate } from './useCandidate';

// Where a run starts (#/<case>/new): structured Solution Architect requirements come in, step 0 checks them in
// code, and the clarify phase is started. An input the user gives is saved once as
// cases/<name>/input.json before its first run.

interface NewRunScreenProps {
  cases: CaseBrief[];
  /** The case in the address; the input shown until the user gives another. */
  caseName: string | null;
  /** Why a run cannot start now (another one is running); null when it can. */
  busy: string | null;
  onStarted: (caseName: string, run: string) => void;
  /** Reports how many requirements the candidate has, for the track. */
  onTotal: (total: number | null) => void;
  /** Reloads the case list after a case was added. */
  refresh: () => Promise<void>;
}

export function NewRunScreen({ cases, caseName, busy, onStarted, onTotal, refresh }: NewRunScreenProps) {
  const candidate = useCandidate(caseName);
  const { source, invalid, name, input, check, error } = candidate;
  const [starting, setStarting] = useState(false);
  // Off: same case and same answers replay the cached LLM responses, so the model does not change.
  const [fresh, setFresh] = useState(false);
  /** Why the last start failed; about the input it was for, so another one clears it. */
  const [startError, setStartError] = useState<string | null>(null);
  useEffect(() => setStartError(null), [source, invalid]);

  useEffect(() => {
    onTotal(input && !invalid ? countRequirements(input) : null);
    return () => onTotal(null);
  }, [input, invalid, onTotal]);

  const given = source?.kind === 'given';
  const taken = given && cases.some((c) => c.name === name);
  const nameError = !given ? null
    : taken ? `Case ${name} already exists; its input.json is never overwritten. Choose another name.`
    : RESERVED_NAMES.includes(name) ? `${name} is the address of a page of the studio. Choose another name.`
    : CASE_NAME.test(name) ? null : 'Invalid name.';

  const start = async () => {
    if (!source) return;
    setStarting(true);
    setStartError(null);
    try {
      const target = source.kind === 'case' ? source.name : name;
      if (source.kind === 'given') {
        const added = await api.addCase(name, source.raw);
        if (added.error) {
          candidate.setCheck({ ok: false, findings: added.findings });
          setStartError(added.error);
          return;
        }
        // Saved: from now on it is that case, so a start that fails below can be tried again from it.
        candidate.pick(target);
        await refresh();
      }
      const { run } = await api.startRun(target, !fresh);
      onStarted(target, run);
    } catch (e) {
      setStartError((e as Error).message);
      void refresh();
    } finally {
      setStarting(false);
    }
  };

  const origin = source?.kind === 'case' ? `cases/${source.name}/input.json` : source?.origin ?? '';
  const blocked = blockedBy({ chosen: source !== null, invalid: invalid !== null, check, failed: error !== null, nameError, busy });
  const invalidText = invalid && describeInvalid(invalid);
  const alert = startError ?? error;
  const refused = invalid === null && check?.ok === false;
  /** Over in a moment, and the check sheet says it: the bar only keeps the button closed. */
  const checking = source !== null && !invalid && !error && check === null;
  const verdict = <InputCheck chosen={source !== null && invalid === null} check={invalid ? null : check} />;
  const preview = input && <InputPreview input={input} origin={origin} />;

  return (
    <>
      <Scroll className="lg:grid-cols-[minmax(0,5fr)_minmax(0,8fr)] lg:items-start lg:gap-x-6">
        <div className="min-w-0 lg:col-span-2">
          <PageHead tag="Step 0 · Input · report 3.2" title="New run: bring in the requirements" />
        </div>
        <div className="grid min-w-0 gap-3.5">
          <SourcePicker cases={cases} candidate={candidate} nameError={nameError} />
          {!refused && verdict}
        </div>
        {/* What has to be fixed stands at the top, beside the text it is about; the preview follows it. */}
        {invalidText ? <Empty><span className="text-bad">{invalidText}</span></Empty>
          : refused ? <div className="grid min-w-0 gap-3.5">{verdict}{preview}</div>
          : preview || <Empty>{error ?? 'The input preview appears here.'}</Empty>}
      </Scroll>

      <BottomBar>
        <Button variant="accent" size="lg" disabled={blocked !== null || starting} title={blocked ?? undefined} onClick={start}>
          {starting ? 'Starting…' : 'Run analysis & clarification'} <span aria-hidden>→</span>
        </Button>
        {(alert || (blocked && !checking)) && <span role="alert" className={cx('font-semibold', alert || refused || invalid ? 'text-bad' : 'text-wait')}>{alert ?? blocked}</span>}
        <label className="flex items-center gap-1.5 text-ink-2">
          <input type="checkbox" checked={fresh} onChange={(e) => setFresh(e.target.checked)} className="accent-accent" />Ask the model again (ignore saved answers)
        </label>
        <span className="font-mono text-meta text-muted">steps 0–1 · {fresh ? 'new model calls' : 'reuses saved model answers for the same input'}, then waits for the Solution Architect</span>
      </BottomBar>
    </>
  );
}
