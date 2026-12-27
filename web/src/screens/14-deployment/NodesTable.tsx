import type { DeploymentModel } from '../../api/types';
import { label } from '../../pipeline/format';
import { ScrollX } from '../../layout/ScrollX';
import { BasisMark, cx, Sheet } from '../../ui';

interface Props {
  model: DeploymentModel;
  /** Names of the components and the data items by id. */
  names: Map<string, string>;
  selected: string | null;
  onSelect: (id: string | null) => void;
}

/** Nodes with the artifacts deployed on them (UML Deployment), each artifact with what it manifests. */
export function NodesTable({ model, names, selected, onSelect }: Props) {
  const artifacts = new Map(model.artifacts.map((a) => [a.id, a]));
  const pick = (id: string) => onSelect(selected === id ? null : id);
  const row = (id: string) => cx('cursor-pointer border-b border-line-2 hover:bg-wash', selected === id && 'bg-accent-soft');
  return (
    <Sheet strip={['Nodes and artifacts', <>{model.nodes.length} nodes · {model.artifacts.length} artifacts<span className="hidden sm:inline"> · {model.environment.name}{model.environment.basis === 'explicit' ? '' : ` (${model.environment.basis})`}</span></>]}>
      <ScrollX>
        <table className="w-full min-w-[560px] border-collapse text-meta">
          <thead>
            <tr className="text-left font-mono text-tag text-muted">
              {['ID', 'NAME', 'KIND', 'WHY', 'FACTS'].map((h) => <th key={h} className="border-b border-line-2 px-2 py-1.5 font-normal first:pl-3.5">{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {model.nodes.map((n) => {
              const deployed = model.deployments.filter((d) => d.nodeId === n.id);
              return [
                <tr key={n.id} className={row(n.id)} onClick={() => pick(n.id)}>
                  <td className="px-2 py-1.5 pl-3.5 font-mono font-semibold">{n.id}</td>
                  <td className="px-2 py-1.5 font-semibold">
                    <span className="inline-flex items-center gap-1.5"><BasisMark basis={n.basis} />{n.name}</span>
                    {n.repeatedFor && <span className="block font-normal text-ink-2">one for each {n.repeatedFor}</span>}
                  </td>
                  <td className={cx('px-2 py-1.5 font-mono text-tag', n.kind === 'unknown' && 'text-wait')}>node.{n.kind}</td>
                  <td className="px-2 py-1.5 text-ink-2">{n.reason}</td>
                  <td className="px-2 py-1.5 font-mono text-tag">{n.factIds.join(', ') || '–'}</td>
                </tr>,
                ...deployed.map((d) => {
                  const a = artifacts.get(d.artifactId);
                  if (!a) return null;
                  const what = a.manifests.length ? a.manifests.map((c) => `${c} ${names.get(c) ?? ''}`.trim()).join('; ') : a.dataIds.map((id) => names.get(id) ?? id).join(', ');
                  return (
                    <tr key={`${n.id}-${a.id}`} className={row(a.id)} onClick={() => pick(a.id)}>
                      <td className="px-2 py-1 pl-7 font-mono">{a.id}</td>
                      {/* The components of a quantum are in the next column but one; its name joins the same names. */}
                      <td className="px-2 py-1"><span className="inline-flex items-center gap-1.5"><BasisMark basis={d.basis} />{a.kind === 'deployable_unit' ? `Quantum ${a.quantumId}` : a.name}</span></td>
                      <td className="px-2 py-1 font-mono text-tag text-ink-2">{label(a.kind)}{a.quantumId && a.kind !== 'deployable_unit' ? ` · ${a.quantumId}` : ''}</td>
                      <td className="px-2 py-1 text-ink-2">{what}</td>
                      <td className="px-2 py-1 font-mono text-tag">{a.factIds.join(', ') || '–'}</td>
                    </tr>
                  );
                }),
              ];
            })}
          </tbody>
        </table>
      </ScrollX>
    </Sheet>
  );
}
