import type { OpenIssue } from '../api/types';
import { plural } from '../pipeline/format';
import { Ids } from '../ui';

interface OpenIssuesProps {
  issues: OpenIssue[];
  /** Component names by id. */
  names: Map<string, string>;
  /** Unfolded: the reviewer has not decided yet. */
  open: boolean;
}

/** The issues the restructure loop left open, in words, with the components each is about. */
export function OpenIssues({ issues, names, open }: OpenIssuesProps) {
  if (issues.length === 0) return null;
  return (
    <details open={open} className="border-t border-line-2 pt-2">
      <summary className="cursor-pointer text-meta font-semibold">{plural(issues.length, 'open issue')}</summary>
      <ul className="m-0 mt-1.5 grid list-none gap-2.5 p-0">
        {issues.map((i) => (
          <li key={i.id} className="grid grid-cols-[34px_minmax(0,1fr)] gap-x-2 text-meta">
            <span className="font-mono text-tag font-semibold leading-[1.5] text-wait">{i.id}</span>
            <span className="grid min-w-0 gap-1">
              <span><b className="font-semibold">{i.kind ? `${i.kind[0]!.toUpperCase()}${i.kind.slice(1)}.` : ''}</b> {i.text || 'Its record is no longer stored with the run.'}</span>
              {i.componentIds.length > 0 && <Ids ids={i.componentIds} names={names} />}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
