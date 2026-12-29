import { Button, cx } from '../../ui';
import { FieldError } from './Field';
import { addRow, changeRow, type InputForm, removeRow } from './form';
import { fieldId } from './problems';
import { RequirementRow } from './RequirementRow';
import { Section } from './Section';
import { LIST, type List } from './shape';
import { useFocusNext } from './useFocusNext';

interface RequirementSectionProps {
  list: List;
  form: InputForm;
  errors: ReadonlyMap<string, string>;
  onForm: (change: (form: InputForm) => InputForm) => void;
}

const INTRO: Record<List, string> = {
  functional_requirements: 'What the system must do, one thing each. The id is given for you; change it when your documents use another.',
  non_functional_requirements: 'The qualities it must have: how fast, how safe, how available. Leave the list empty when none are known yet.',
  constraints: 'What no design may break, such as a law, a platform or a budget. A constraint is always a must; a wish belongs to the requirements.',
};

/** The requirements of one kind. The focus goes to a row that was added, and stays beside one that was removed. */
export function RequirementSection({ list, form, errors, onForm }: RequirementSectionProps) {
  const rows = form[list];
  const focusNext = useFocusNext();
  const addId = fieldId.add(list);
  const add = () => {
    focusNext(fieldId.row(form.nextKey, 'text'));
    onForm((f) => addRow(f, list));
  };
  const remove = (index: number) => {
    const beside = rows[index + 1] ?? rows[index - 1];
    focusNext(beside ? fieldId.row(beside.key, 'id') : addId);
    onForm((f) => removeRow(f, list, rows[index]!.key));
  };
  return (
    <Section title={LIST[list].name} state={rows.length === 0 ? 'none given' : String(rows.length)} intro={INTRO[list]}>
      {rows.length > 0 && (
        <ul className="m-0 grid list-none gap-px bg-rule p-0">
          {rows.map((row, i) => (
            <RequirementRow key={row.key} list={list} row={row} index={i} errors={errors} onRow={(change) => onForm((f) => changeRow(f, list, row.key, change))} onRemove={() => remove(i)} />
          ))}
        </ul>
      )}
      <div className={cx('grid justify-items-start gap-1.5 px-3.5 py-2.5', rows.length > 0 && 'border-t border-rule')}>
        <Button size="sm" id={addId} aria-describedby={errors.has(addId) ? `${addId}-error` : undefined} onClick={add}>+ Add {LIST[list].one}</Button>
        <FieldError id={addId} error={errors.get(addId)} />
      </div>
    </Section>
  );
}
