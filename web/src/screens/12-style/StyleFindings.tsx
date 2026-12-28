import type { Finding, Severity } from '../../api/types';
import { andList } from '../../pipeline/format';
import { FindingList, Sheet } from '../../ui';
import { charName } from './names';
import { splitUnrated, UNKNOWN_CHARACTERISTIC } from './unrated';

const GROUPS: { severity: Severity; title: string; open: boolean }[] = [
  { severity: 'blocking', title: 'Blocking', open: true },
  { severity: 'warning', title: 'Warnings', open: false },
  { severity: 'info', title: 'Info', open: false },
];

/** The findings of the last computation by severity; the qualities the style knowledge cannot rate come first, each once. */
export function StyleFindings({ findings }: { findings: Finding[] }) {
  const { qualities, rest } = splitUnrated(findings);
  const count = (s: Severity) => rest.filter((f) => f.severity === s).length + (s === 'warning' ? qualities.length : 0);

  return (
    <Sheet strip={['Findings', `${count('blocking')} blocking · ${count('warning')} warning`]}>
      {qualities.length > 0 && (
        <div className="grid gap-1 border-b border-line-2 bg-wait-soft px-3.5 py-2.5 text-meta">
          <b title={UNKNOWN_CHARACTERISTIC} className="text-ink">Not rated by the style knowledge ({qualities.length})</b>
          <span className="text-ink-2">These characteristics keep their weight but score 0.5 for every style, so they do not tell the styles apart.</span>
          <ul className="m-0 grid list-disc gap-0.5 pl-4 text-ink-2">
            {qualities.map((q) => <li key={q.name}><b className="text-ink">{charName(q.name)}</b> for {andList(q.scopes.map((s) => (s === 'system' ? 'the system style' : s)))}</li>)}
          </ul>
        </div>
      )}
      {findings.length === 0 && <p className="m-0 px-3.5 py-3 text-ink-2">No findings.</p>}
      {GROUPS.map(({ severity, title, open }) => {
        const list = rest.filter((f) => f.severity === severity);
        if (list.length === 0) return null;
        return (
          <details key={severity} open={open} className="border-b border-line-2 last:border-b-0">
            <summary className="cursor-pointer px-3.5 py-2 text-meta font-semibold">{severity === 'warning' && qualities.length > 0 ? 'Other warnings' : title} ({list.length})</summary>
            <FindingList findings={list} />
          </details>
        );
      })}
    </Sheet>
  );
}
