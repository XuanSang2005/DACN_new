import { useId } from 'react';
import type { OptionLabel, QuantumComponent, RoundView } from '../../api/types';
import { useRun } from '../../run/context';
import { Button, cx, INPUT, QuantaAssign, Segments, Sheet, TAG, toGroups } from '../../ui';
import { ActionNote } from './ActionNote';
import { GuardCheck } from './GuardCheck';
import { RestsOnLabels } from './RestsOnLabels';
import { useSelectionDraft } from './review-drafts';
import { guardPasses, guardVerdict, sameGroups } from './selection';
import { pickBase, startSelection } from './selection-draft';
import type { QuantumActions } from './useQuantum';

interface Props {
  /** Where the unsaved draft is kept (selectionDraftKey); the parent mounts the editor again when it changes. */
  draftKey: string;
  round: RoundView;
  components: QuantumComponent[];
  names: Map<string, string>;
  /** Who recorded the round, to start the actor field with. */
  actor: string;
  q: QuantumActions;
}

/**
 * Pick option A/B/C (or the leader) as a base, edit it, check it with the guard, then confirm it. The base, the
 * quanta, the actor and the rationale are one draft, kept while the reviewer is on another step (review-drafts.ts).
 */
export function SelectionEditor({ draftKey, round, components, names, actor, q }: Props) {
  const { caseName, run } = useRun();
  const ids = components.map((c) => c.id);
  const options = round.count?.options ?? [];
  const [draft, setDraft, forget] = useSelectionDraft(`${caseName}/${run}`, draftKey, () => startSelection(round, ids, actor));
  const field = useId();
  const groups = toGroups(draft.quanta, ids);
  const guard = round.guard && sameGroups(round.guard.groups, groups) ? round.guard : null;
  const canConfirm = guardPasses(guard, groups) && draft.actor.trim() !== '' && draft.rationale.trim() !== '' && !q.locked;
  const confirm = async () => {
    if (await q.select(groups, draft.actor.trim(), draft.rationale.trim())) forget();
  };

  return (
    <Sheet strip={['Selection', guard ? guardVerdict(guard).short : 'not checked']}>
      <div className="grid gap-2.5 px-3.5 py-3 text-meta">
        <div className="flex flex-wrap items-center gap-2">
          <span className={TAG}>START FROM</span>
          <Segments label="Start from" value={draft.base ?? 'leader'} onPick={(label) => setDraft((d) => pickBase(d, round, ids, label))}
            options={[...options.map((o) => ({ id: o.option as OptionLabel | 'leader', text: `${o.option} · k=${o.k}` })), { id: 'leader', text: 'Leader' }]} />
        </div>
        {options.length === 0 && <p className="m-0 text-muted">Ask the LLM for quantum counts to get options A/B/C, or edit the leader’s partition.</p>}
        <RestsOnLabels round={round} names={names} />
        <QuantaAssign components={components} draft={draft.quanta} onChange={(quanta) => setDraft((d) => ({ ...d, quanta }))} idPrefix={`sel-${round.round}`} />
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={q.locked || groups.length === 0} onClick={() => void q.guard(groups, draft.base)} title="The guard: hard rules and the quantum-count limits">Check the partition</Button>
          {round.guard && !guard && <span className="text-wait">The quanta changed since the last check; check again before confirming.</span>}
        </div>
        <ActionNote q={q} action="guard" />
        {guard && <GuardCheck guard={guard} />}
        <div className="grid items-start gap-2 sm:grid-cols-[180px_minmax(0,1fr)]">
          <label htmlFor={`${field}-actor`} className="grid content-start gap-1">
            <span className={TAG}>ACTOR</span>
            <input id={`${field}-actor`} aria-label="Actor who confirms the selection" className={INPUT} value={draft.actor} maxLength={100} onChange={(e) => setDraft((d) => ({ ...d, actor: e.target.value }))} />
          </label>
          <label htmlFor={`${field}-rationale`} className="grid content-start gap-1">
            <span className={TAG}>RATIONALE</span>
            <textarea id={`${field}-rationale`} aria-label="Rationale for the selection" className={cx(INPUT, 'min-h-[56px]')} value={draft.rationale} maxLength={1000} onChange={(e) => setDraft((d) => ({ ...d, rationale: e.target.value }))} placeholder="Why these quanta" />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="accent" disabled={!canConfirm} onClick={() => void confirm()}>Confirm</Button>
          {!guardPasses(guard, groups) && <span className="text-muted">Confirm opens after a passing check on these quanta.</span>}
        </div>
        <ActionNote q={q} action="select" />
      </div>
    </Sheet>
  );
}
