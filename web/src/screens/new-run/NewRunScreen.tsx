import { useEffect } from 'react';
import type { CaseBrief } from '../../api/types';
import { Scroll } from '../../layout/Page';
import { countRequirements } from '../../records/input';
import { InputPreview } from '../../records/InputPreview';
import { Empty, PageHead } from '../../ui';
import { blockedBy } from './blocked';
import { CASE_NAME, RESERVED_NAMES } from './case-name';
import { ahead, holds } from './form-draft';
import { FormView } from './FormView';
import { invalidText as describeInvalid } from './given';
import { InputCheck } from './InputCheck';
import { LISTS } from './shape';
import { SourcePicker } from './SourcePicker';
import { StartBar } from './StartBar';
import { useCandidate } from './useCandidate';
import { useInputForm } from './useInputForm';
import { useStart } from './useStart';

// Where a run starts (#/<case>/new): structured Solution Architect requirements come in, step 0 checks them in
// code, and the clarify phase is started. While the form is open it has the screen to itself (FormView.tsx); what it
// makes goes the way of a pasted input.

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
  const form = useInputForm();
  const { source, invalid, name, raw, input, check, error } = candidate;
  const unsent = ahead(form.draft, source);
  // A form whose input is now a case has done its work; one that holds something else, or more, stays.
  const run = useStart({ candidate, onStarted, refresh, onSaved: () => holds(form.draft, source) && !unsent && form.discard() });
  const filling = form.draft?.open ? form.draft : null;

  const total = filling ? LISTS.reduce((n, list) => n + filling.form[list].length, 0) : input && !invalid ? countRequirements(input) : null;
  useEffect(() => {
    onTotal(total);
    return () => onTotal(null);
  }, [total, onTotal]);

  const head = (
    <div className="min-w-0 lg:col-span-2">
      <PageHead tag="Step 0 · Input · report 3.2" title="New run: bring in the requirements" />
    </div>
  );
  if (filling) {
    return <FormView head={head} draft={filling} state={form} onUse={candidate.give} />;
  }

  const given = source?.kind === 'given';
  const taken = given && cases.some((c) => c.name === name);
  const nameError = !given ? null
    : taken ? `Case ${name} already exists; its input.json is never overwritten. Choose another name.`
    : RESERVED_NAMES.includes(name) ? `${name} is the address of a page of the studio. Choose another name.`
    : CASE_NAME.test(name) ? null : 'Invalid name.';

  const origin = source?.kind === 'case' ? `cases/${source.name}/input.json` : source?.origin ?? '';
  const blocked = blockedBy({ chosen: source !== null, invalid: invalid !== null, ahead: unsent, check, failed: error !== null, nameError, busy });
  const invalidText = invalid && describeInvalid(invalid);
  const refused = invalid === null && check?.ok === false;
  const verdict = (
    <InputCheck chosen={source !== null && invalid === null} raw={given ? source.raw : raw} check={invalid ? null : check}
      onRecord={given ? candidate.record : null} recorded={invalid ? [] : candidate.recorded} />
  );
  const preview = input && <InputPreview input={input} origin={origin} />;

  return (
    <>
      <Scroll className="lg:grid-cols-[minmax(0,5fr)_minmax(0,8fr)] lg:items-start lg:gap-x-6">
        {head}
        <div className="grid min-w-0 gap-3.5">
          <SourcePicker cases={cases} candidate={candidate} form={form} nameError={nameError} />
          {!refused && verdict}
        </div>
        {/* What has to be fixed stands at the top, beside the text it is about; the preview follows it. */}
        {invalidText ? <Empty><span className="text-bad">{invalidText}</span></Empty>
          : refused ? <div className="grid min-w-0 gap-3.5">{verdict}{preview}</div>
          : preview || <Empty>{error ?? 'The input preview appears here.'}</Empty>}
      </Scroll>
      <StartBar run={run} blocked={blocked} alert={run.error ?? error} bad={refused || unsent || invalid !== null} checking={source !== null && !invalid && !unsent && !error && check === null} />
    </>
  );
}
