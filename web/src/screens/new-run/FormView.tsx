import { type ReactNode, useEffect } from 'react';
import { BottomBar, Scroll } from '../../layout/Page';
import { plural } from '../../pipeline/format';
import { Button } from '../../ui';
import { slug } from './case-name';
import { downloadJson } from './download';
import type { FormDraft } from './form-draft';
import { FormFields } from './FormFields';
import { FormSide } from './FormSide';
import { fieldId, problemsOf, thingsToDo } from './problems';
import { goTo } from './useFocusNext';
import type { InputFormState } from './useInputForm';
import { writeInput } from './write-input';

interface FormViewProps {
  head: ReactNode;
  draft: FormDraft;
  state: InputFormState;
  /** Hands the text of the input over to the check of step 0, as a pasted one. */
  onUse: (text: string, origin: string) => void;
}

/** The new-run screen while the form is open. Nothing can start from here: the input is checked and previewed first. */
export function FormView({ head, draft, state, onUse }: FormViewProps) {
  const { form, marked, origin } = draft;
  const problems = problemsOf(form);
  // It opens at its first field, or at its top when there is something to read first: what it has no place for.
  const start = draft.left.length > 0 ? fieldId.top : fieldId.title;
  useEffect(() => goTo(start), [start]);
  // What is only blank is not marked before the user asks for the check; what was typed and cannot stay is, at once.
  const said = problems.filter((p) => marked || p.wrong);
  const errors = new Map(said.map((p) => [p.field, p.todo]));
  const check = () => {
    const first = problems[0];
    if (first) {
      state.mark();
      goTo(first.field);
      return;
    }
    const text = JSON.stringify(writeInput(form), null, 2);
    state.made(text);
    onUse(text, origin);
  };
  return (
    <>
      <Scroll className="lg:grid-cols-[minmax(0,5fr)_minmax(0,8fr)] lg:items-start lg:gap-x-6">
        {head}
        <FormSide draft={draft} problems={problems} onClose={state.close} onDiscard={state.discard} />
        <FormFields form={form} errors={errors} onForm={state.change} />
      </Scroll>
      <BottomBar>
        <Button variant="accent" size="lg" onClick={check}>Check and preview <span aria-hidden>→</span></Button>
        <Button size="lg" onClick={() => downloadJson(`${slug(form.title) || 'requirements'}.json`, writeInput(form))}>Download as JSON</Button>
        <span role="status" className="font-semibold text-bad">{said.length > 0 ? `${plural(thingsToDo(said).length, 'thing')} to complete or correct.` : ''}</span>
      </BottomBar>
    </>
  );
}
