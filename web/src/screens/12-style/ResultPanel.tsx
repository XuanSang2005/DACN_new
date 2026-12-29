import type { ReactNode } from 'react';
import type { Finding, StyleRecommendation } from '../../api/types';
import { andList } from '../../pipeline/format';
import { cx, FindingList, Sheet, TAG } from '../../ui';
import { BundleList } from './BundleList';
import { L1Table } from './L1Table';
import { leadVerdict } from './lead';
import { assumptionText, charName, sharePct, styleName } from './names';

interface Props {
  rec: StyleRecommendation;
  findings: Finding[];
  groups: string[][];
  names: Map<string, string>;
  /** Which styles were considered, said above the ranking. */
  range?: ReactNode;
}

const HEADING = cx('m-0 border-t-[1.5px] border-ink px-3.5 pb-1 pt-2.5', TAG);

/**
 * The result: its verdict (why, when nothing is recommended), the L1 ranking and the top bundles. Without enough evidence
 * both stay as information, and nothing marks their first rows.
 */
export function ResultPanel({ rec, findings, groups, names, range }: Props) {
  const ranked = rec.state !== 'INCOMPATIBLE';
  const blocking = findings.filter((f) => f.severity === 'blocking');
  const lead = rec.bundles[0];
  const verdict = ranked ? leadVerdict(rec) : null;
  const thin = verdict?.kind === 'thin';
  const badge = !verdict ? 'border-bad bg-bad text-white' : verdict.kind === 'clear' ? 'border-accent bg-accent text-white' : 'border-wait bg-sheet text-wait';

  return (
    <Sheet strip={['Result', rec.system.name || rec.system.id]}>
      <div className="grid gap-2 px-3.5 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <span title={rec.state} className={cx('rounded-[2px] border-[1.5px] px-2.5 py-1 font-mono text-body font-semibold tracking-[0.04em]', badge)}>
            {verdict ? verdict.headline.toUpperCase() : 'INCOMPATIBLE'}
          </span>
          <span className="text-ink-2">
            {thin ? <ThinEvidence rec={rec} />
              : ranked ? lead ? <>Ranked first: <b className="text-ink">{styleName(lead.l1)}</b> as the system style; top 3: {rec.top3.map(styleName).join(', ')}.</> : 'No bundle was built.'
              : 'No style can be recommended on this profile. The blocking findings say why.'}
            {verdict && !thin && verdict.kind !== 'clear' && (
              <span className="block text-meta">
                {verdict.kind === 'none' ? 'The first bundles score almost the same' : 'The lead over the next bundle is small'}
                {verdict.lowEvidence ? ', and little evidence rates these styles' : ''}: treat the ranking as a shortlist and decide {rec.cards.length > 0 ? 'with the review cards' : 'on what you know of the system'}.
              </span>
            )}
          </span>
        </div>
        {!ranked && blocking.length > 0 && <FindingList findings={blocking} />}
        {rec.assumptions.length > 0 && (
          <details>
            <summary className="cursor-pointer text-meta font-semibold">Assumptions ({rec.assumptions.length})</summary>
            <ul className="m-0 mt-1 grid list-disc gap-0.5 pl-4 text-meta text-ink-2">{rec.assumptions.map((a, i) => <li key={i} title={a}>{assumptionText(a)}</li>)}</ul>
          </details>
        )}
      </div>
      {ranked && <h2 className={HEADING}>SYSTEM STYLE (L1) · RANKING{thin && ', FOR INFORMATION'}</h2>}
      {range}
      {ranked && (
        <>
          <L1Table rows={rec.l1} top3={thin ? [] : rec.top3} />
          <h2 className={HEADING}>TOP BUNDLES · STYLE PER QUANTUM (L2){thin && ', FOR INFORMATION'}</h2>
          <BundleList bundles={rec.bundles} unstyled={rec.insufficientQuanta} groups={groups} names={names} />
        </>
      )}
    </Sheet>
  );
}

const AS_INFORMATION = 'Read the ranking below as information, not as a recommendation.';

/** How much of what matters here sources rate the first style on, and what nothing rates it on: why it is not recommended. */
function ThinEvidence({ rec: { evidence, l1 } }: { rec: StyleRecommendation }) {
  if (!evidence) return <>{AS_INFORMATION}</>;
  // With several quanta the L1 table can start with another style than the first bundle has.
  const place = l1[0]?.style === evidence.style ? 'which ranks first' : 'the system style of the first bundle';
  return (
    <span className="block max-w-[92ch]">
      Sources rate <b className="text-ink">{styleName(evidence.style)}</b>, {place}, on only <b className="text-ink">{sharePct(evidence.ratedShare)}</b> of what
      matters here, by weight; a recommendation needs at least {sharePct(evidence.minShare)}. Nothing rates it
      on <b className="text-ink">{andList(evidence.unrated.map(charName))}</b>. {AS_INFORMATION}
    </span>
  );
}
