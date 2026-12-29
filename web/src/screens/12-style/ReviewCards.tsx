import type { StyleRecommendation } from '../../api/types';
import { plural } from '../../pipeline/format';
import { useRun } from '../../run/context';
import { useSavedDraft } from '../../run/saved-draft';
import { Button, cx, FindingList, Sheet, Spinner } from '../../ui';
import { AnswerForm } from './AnswerForm';
import { cardKey, emptyDraft, missing, prefill, sortCards, toAnswers, touched, type AnswerDraft } from './answers';
import { CardFacts } from './CardFacts';
import { quantumMembers, styleName } from './names';
import type { useStyle } from './useStyle';

interface Props {
  rec: StyleRecommendation;
  /** What the result was computed from (revision and time): the unsent answers belong to it. */
  computed: string;
  saved: unknown[];
  groups: string[][];
  names: Map<string, string>;
  style: ReturnType<typeof useStyle>;
}

/** Findings that are about the answers (written by POST .../style/answers). */
const isReviewFinding = (ruleId: string) => ruleId.startsWith('STEP12-REVIEW-') || ruleId === 'STEP12-SCHEMA' || ruleId === 'STEP12-REQUIRED-CARDS-OPEN';

/** L2-V: the review cards, required ones first, each with its answer form; one save sends the whole list. */
export function ReviewCards({ rec, computed, saved, groups, names, style }: Props) {
  const cards = sortCards(rec.cards);
  const { caseName, run } = useRun();
  const [drafts, setDrafts, forget] = useSavedDraft<Record<string, AnswerDraft>>(`${caseName}/${run}/style-cards`, computed, () => prefill(rec.cards, saved));
  const draftOf = (key: string, card: (typeof cards)[number]) => drafts[key] ?? emptyDraft(card);
  const unfinished = cards.filter((c) => { const d = draftOf(cardKey(c), c); return touched(d) && missing(d).length > 0; });
  const open = cards.filter((c) => c.required && !c.answered).length;
  const error = style.error?.action === 'answers' ? style.error : null;
  // Without enough evidence the way on is without a style, so the cards wait folded.
  const thin = rec.state === 'NOT_ENOUGH_EVIDENCE';
  const findings = (style.status?.findings ?? []).filter((f) => isReviewFinding(f.ruleId));
  const busy = style.busy === 'answers' || style.running;

  if (cards.length === 0) {
    const why = rec.state === 'INCOMPATIBLE' ? 'the result is INCOMPATIBLE, so no L2 style was chosen to check.'
      : rec.bundles.every((b) => b.quanta.length <= 1) ? "with one quantum the system style is the quantum's style." : 'no quantum has an L2 choice to check.';
    return <Sheet strip={['Review cards (L2-V)', 'none']}><p className="m-0 px-3.5 py-3 text-ink-2">No review cards: {why}</p></Sheet>;
  }

  return (
    <Sheet strip={['Review cards (L2-V)', `${plural(cards.length, 'card')} · ${open} required open`]}>
      {thin && <p className="m-0 border-b border-line-2 px-3.5 py-2.5 text-meta text-ink-2">The evidence is too thin to recommend a style. Answer these cards only if you mean to approve a bundle all the same.</p>}
      <ol className="m-0 grid list-none gap-px bg-line-2 p-0">
        {cards.map((card) => {
          const key = cardKey(card);
          return (
            <li key={card.id} className="bg-sheet">
              <details open={!thin && card.required && !card.answered}>
                <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-2.5 gap-y-1 px-3.5 py-2">
                  {card.required && <span className="rounded-[2px] border border-wait px-1.5 font-mono text-tag uppercase text-wait">required</span>}
                  <b>{styleName(card.l1)} × {card.quantumId}</b>
                  <span className="text-meta text-ink-2">{quantumMembers(card.quantumId, groups, names)}</span>
                  <span className="text-meta">→ proposed <b>{styleName(card.proposed)}</b></span>
                  <span className={cx('ml-auto font-mono text-tag', card.answered ? 'text-accent' : 'text-muted')}>{card.answered ? 'answered' : 'not answered'}</span>
                </summary>
                <div className="grid gap-4 px-3.5 pb-3.5 xl:grid-cols-2">
                  <CardFacts card={card} />
                  <AnswerForm card={card} draft={draftOf(key, card)} onChange={(d) => setDrafts((all) => ({ ...all, [key]: d }))} />
                </div>
              </details>
            </li>
          );
        })}
      </ol>
      <div className="grid gap-2 border-t-[1.5px] border-ink px-3.5 py-3">
        {findings.length > 0 && <FindingList findings={findings} />}
        {error && <p role="alert" className="m-0 text-meta text-bad">{error.message}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="accent" disabled={busy || unfinished.length > 0} onClick={() => void style.saveAnswers(toAnswers(rec.cards, drafts)).then((ok) => ok && forget())}>
            {style.busy === 'answers' ? <><Spinner /> Saving…</> : 'Save answers'}
          </Button>
          <span className="text-meta text-ink-2">
            {unfinished.length > 0 ? `Finish ${unfinished.map((c) => c.id).join(', ')} first.`
              : 'Sends every completed card; the list replaces the saved one and the recommendation is computed again.'}
          </span>
        </div>
      </div>
    </Sheet>
  );
}
