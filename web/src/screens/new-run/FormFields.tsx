import { type Condition, CONDITION_NAME, CONDITIONS, PROJECT_FIELDS, PROJECT_NAME, type ProjectField } from '../../records/input';
import { TextField } from './Field';
import type { InputForm } from './form';
import { MetricOrderFields } from './MetricOrderFields';
import { fieldId } from './problems';
import { RequirementSection } from './RequirementSection';
import { Section } from './Section';
import { LISTS } from './shape';
import { TextList } from './TextList';

// Short enough to stay on the line of the label in two columns, so the fields of a row start at one height.
const CONDITION_HINT: Record<Condition, string> = {
  critical_scenarios: 'must not fail', expected_load: 'on a normal day', peak_load: 'at the busiest time',
  data_volume: 'how much is stored', growth: 'how fast it grows', resource_budget: 'to run it on',
};
const PROJECT_HINT: Record<ProjectField, string> = {
  scope_exclusions: 'what the system does not do', external_systems: 'it talks to', data_context: 'where it comes from',
};
const BODY = 'grid gap-3 px-3.5 py-3';
/** How many fields of a section hold a text. */
const count = <K extends string>(texts: Partial<Record<K, string>>, fields: readonly K[]) =>
  `${fields.filter((f) => (texts[f] ?? '').trim() !== '').length} of ${fields.length} given`;

interface FormFieldsProps {
  form: InputForm;
  /** What to say at a field, by its id. */
  errors: ReadonlyMap<string, string>;
  onForm: (change: (form: InputForm) => InputForm) => void;
}

/** The input field by field, in the order of the document it makes. */
export function FormFields({ form, errors, onForm }: FormFieldsProps) {
  const set = (change: Partial<InputForm>) => onForm((f) => ({ ...f, ...change }));
  const field = (id: string) => ({ id, error: errors.get(id) });
  return (
    <div role="form" aria-label="Requirements, field by field" className="grid min-w-0 gap-3.5">
      <Section title="The system" intro="What is designed, and for whom. Everything below refers to it.">
        <div className={BODY}>
          <TextField {...field(fieldId.title)} label="Title" placeholder="e.g. Library that lends books" value={form.title} onValue={(title) => set({ title })} />
          <TextField {...field(fieldId.context)} label="Context" hint="what it is for, what is in scope" lines={3} value={form.context} onValue={(context) => set({ context })} />
          <TextList id={fieldId.actors} open label="Actors" hint="who or what uses it; Enter goes to the next" entry="actor" placeholder="e.g. Member" items={form.actors} errors={errors} onItems={(actors) => set({ actors })} />
        </div>
      </Section>
      {LISTS.map((list) => <RequirementSection key={list} list={list} form={form} errors={errors} onForm={onForm} />)}
      <Section title="Order of the four metrics" state={`${form.metrics.filter((m) => m !== '').length} of 4 chosen`} intro="Which counts most when designs are compared later. There is no default for it, so each of the four needs a place.">
        <div className={BODY}><MetricOrderFields order={form.metrics} error={form.metrics.map((_, i) => errors.get(fieldId.metric(i))).find((e) => e !== undefined)} onOrder={(metrics) => set({ metrics })} /></div>
      </Section>
      <Section title="Operating conditions" state={count(form.conditions, CONDITIONS)} intro="Leave blank what is not known: it is recorded as not given, never guessed.">
        <div className={`${BODY} sm:grid-cols-2`}>
          {CONDITIONS.map((c) => (
            <TextField key={c} id={`input-${c}`} label={CONDITION_NAME[c]} hint={CONDITION_HINT[c]} lines={2} value={form.conditions[c] ?? ''} onValue={(value) => onForm((f) => ({ ...f, conditions: { ...f.conditions, [c]: value } }))} />
          ))}
        </div>
      </Section>
      <Section title="Project details" state={count(form.project, PROJECT_FIELDS)} intro="Optional. They help to draw the boundary of the system.">
        <div className={`${BODY} sm:grid-cols-2`}>
          {PROJECT_FIELDS.map((p, i) => (
            <TextField key={p} id={`input-${p}`} className={i === 0 ? 'sm:col-span-2' : ''} label={PROJECT_NAME[p]} hint={PROJECT_HINT[p]} lines={2} value={form.project[p] ?? ''} onValue={(value) => onForm((f) => ({ ...f, project: { ...f.project, [p]: value } }))} />
          ))}
        </div>
      </Section>
    </div>
  );
}
