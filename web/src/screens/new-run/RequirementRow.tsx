import { useState } from 'react';
import { Button, Chevron, cx, TAG } from '../../ui';
import { AskFirst } from './AskFirst';
import { Field, FieldError, LINE, TextField } from './Field';
import type { Row } from './form';
import { fieldId } from './problems';
import { DETAIL_NAME, DETAILS, LIST, type List, PRIORITIES, type Priority, recordName } from './shape';
import { TextList } from './TextList';

interface RequirementRowProps {
  list: List;
  row: Row;
  /** Its place in the list, from 0. */
  index: number;
  errors: ReadonlyMap<string, string>;
  onRow: (change: Partial<Row>) => void;
  onRemove: () => void;
}

/** One requirement or constraint: what it says first, the fields few need behind "More details". */
export function RequirementRow({ list, row, index, errors, onRow, onRemove }: RequirementRowProps) {
  const { text, example } = LIST[list];
  const id = (field: string) => fieldId.row(row.key, field);
  const idError = errors.get(id('id'));
  const name = recordName(row.id, list, index);
  const hasMore = row.group.trim() !== '' || DETAILS.some((d) => (row.details[d] ?? '').trim() !== '');
  const [more, setMore] = useState(hasMore);
  const written = hasMore || [row.title, row.text, ...row.criteria].some((t) => t.trim() !== '');

  return (
    <li className="grid gap-2.5 bg-sheet px-3.5 py-3">
      <div className="grid grid-flow-row-dense grid-cols-2 gap-2.5 sm:grid-cols-[130px_140px_minmax(0,1fr)]">
        <TextField id={id('id')} label="Id" mono value={row.id} error={idError} errorApart onValue={(value) => onRow({ id: value })} />
        {list === 'constraints' ? (
          <div className="grid content-start gap-1"><span className={cx(TAG, 'uppercase')}>Priority</span><span className="flex h-[38px] items-center">must, always</span></div>
        ) : (
          <Field id={id('priority')} label="Priority">
            <select id={id('priority')} value={row.priority} className={LINE} onChange={(e) => onRow({ priority: e.target.value as Priority | '' })}>
              <option value="">not given</option>
              {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </Field>
        )}
        {idError && <div className="col-span-full -mt-1.5"><FieldError id={id('id')} error={idError} /></div>}
        <TextField id={id('title')} className="max-sm:col-span-2" label="Title" hint="optional" value={row.title} onValue={(title) => onRow({ title })} />
      </div>
      <TextField id={id('text')} label={text} lines={2} placeholder={`e.g. ${example}`} value={row.text} error={errors.get(id('text'))} onValue={(value) => onRow({ text: value })} />
      <TextList id={id('criteria')} label="Acceptance criteria" hint="when it counts as done" entry="criterion" items={row.criteria} errors={errors} onItems={(criteria) => onRow({ criteria })}
        actions={
          <>
            <Button size="sm" variant="quiet" aria-expanded={more} aria-label={`More details of ${name}`} onClick={() => setMore(!more)}>More details <Chevron up={more} /></Button>
            <AskFirst className="ml-auto" aria-label={`Remove ${name}`} question={written ? `Remove ${name} and what it says?` : null} onConfirm={onRemove}>Remove</AskFirst>
          </>
        } />
      {more && (
        <div className="grid gap-2.5 border-t border-line-2 pt-2.5 sm:grid-cols-2">
          <TextField id={id('group')} className="sm:col-span-2" label="Group" hint="optional, the part of the business it belongs to" value={row.group} onValue={(group) => onRow({ group })} />
          {DETAILS.map((d) => (
            <TextField key={d} id={id(d)} label={DETAIL_NAME[d]} hint="optional" lines={2} value={row.details[d] ?? ''} onValue={(value) => onRow({ details: { ...row.details, [d]: value } })} />
          ))}
        </div>
      )}
    </li>
  );
}
