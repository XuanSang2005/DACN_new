import type { Dispatch, SetStateAction } from 'react';
import type { QuantumProposal, RankedCharacteristic } from '../../api/types';
import type { QuantumSubstepKey } from '../../pipeline/stages';
import { CharacteristicRanking } from './CharacteristicRanking';
import { EdgeModes } from './EdgeModes';
import { KeepApartEditor } from './KeepApartEditor';
import { LabelsEditor } from './LabelsEditor';
import { OutsideNotes } from './OutsideNotes';
import { RequirementsList } from './RequirementsList';
import type { ReviewDraft } from './review-form';
import { StoresList } from './StoresList';

interface Props {
  step: QuantumSubstepKey;
  /** The round's prefill, or the reviewed state of a recorded round. */
  proposal: QuantumProposal;
  ranking: RankedCharacteristic[];
  draft: ReviewDraft;
  changed: { edges: Set<string>; labels: Set<string> };
  names: Map<string, string>;
  readOnly: boolean;
  setDraft: Dispatch<SetStateAction<ReviewDraft>>;
}

/** One review step of a round (stations 1–4 of stage 4.5); every step edits the same draft. */
export function RoundSection({ step, proposal, ranking, draft, changed, names, readOnly, setDraft }: Props) {
  if (step === 'ranking') {
    return (
      <>
        <CharacteristicRanking ranking={ranking} components={proposal.components} names={names} />
        <RequirementsList requirements={proposal.requirements} names={names} />
      </>
    );
  }
  if (step === 'modes') {
    return (
      <EdgeModes edges={proposal.edges} modes={draft.modes} changed={changed.edges} names={names} readOnly={readOnly}
        onChange={(id, mode) => setDraft((d) => ({ ...d, modes: { ...d.modes, [id]: mode } }))} />
    );
  }
  if (step === 'labels') {
    return (
      <LabelsEditor labels={proposal.labels} drafts={draft.labels} changed={changed.labels} components={proposal.components} readOnly={readOnly}
        onChange={(id, label) => setDraft((d) => ({ ...d, labels: { ...d.labels, [id]: label } }))} />
    );
  }
  if (step === 'data') {
    return (
      <>
        <div className="grid items-start gap-3.5 xl:grid-cols-[minmax(0,1fr)_420px]">
          <StoresList stores={proposal.stores} keepShared={draft.keepShared} names={names} readOnly={readOnly}
            onChange={(id, keep) => setDraft((d) => ({ ...d, keepShared: { ...d.keepShared, [id]: keep } }))} />
          {/* Short beside a long store list: it stays in view while the list scrolls. */}
          <div className="min-w-0 xl:sticky xl:top-0">
            <KeepApartEditor pairs={draft.keepApart} components={proposal.components} readOnly={readOnly}
              onChange={(keepApart) => setDraft((d) => ({ ...d, keepApart }))} />
          </div>
        </div>
        <OutsideNotes externalSystems={proposal.externalSystems} notes={proposal.notes} />
      </>
    );
  }
  return null;
}
