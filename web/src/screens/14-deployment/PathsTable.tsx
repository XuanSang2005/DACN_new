import type { DeploymentFact, DeploymentModel } from '../../api/types';
import { ScrollX } from '../../layout/ScrollX';
import { useRun } from '../../run/context';
import { cx, Req, Sheet } from '../../ui';

/**
 * Communication paths: the 4.7 connectors each carries (reflexion), store access, external systems and clients, and the
 * protocol where a requirement names one. Only a path to a store can lack a connector: 4.7 joins quanta, not clients or external systems.
 */
export function PathsTable({ model, facts }: { model: DeploymentModel; facts: DeploymentFact[] }) {
  const { requirement } = useRun();
  const isFact = new Set(facts.map((f) => f.id));
  const name = new Map(model.nodes.map((n) => [n.id, n.name]));
  return (
    <Sheet strip={['Communication paths', `${model.paths.length} paths`]}>
      {model.paths.length === 0 ? (
        <p className="m-0 px-3.5 py-3 text-ink-2">No path: every connector of stage 4.7 stays inside one node. Move an artifact to another node to see one appear.</p>
      ) : (
        <ScrollX>
          <table className="w-full min-w-[560px] border-collapse text-meta">
            <thead>
              <tr className="text-left font-mono text-tag text-muted">
                {['ID', 'BETWEEN', 'CARRIES', 'PROTOCOL', 'BOUNDARY'].map((h) => <th key={h} className="border-b border-line-2 px-2 py-1.5 font-normal first:pl-3.5">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {model.paths.map((p) => (
                <tr key={p.id} className="border-b border-line-2">
                  <td className="px-2 py-1.5 pl-3.5 font-mono font-semibold">{p.id}</td>
                  <td className="px-2 py-1.5">{p.fromNodeId} {name.get(p.fromNodeId)} – {p.toNodeId} {name.get(p.toNodeId)}</td>
                  <td className="px-2 py-1.5 font-mono text-tag">
                    {p.connectorIds.length ? <span>4.7 {p.connectorIds.join(', ')}</span> : p.storeIds.length > 0 && <span className="text-wait">no 4.7 connector</span>}
                    {p.storeIds.length > 0 && <span className="block text-ink-2">stores {p.storeIds.join(', ')}</span>}
                    {p.relationshipIds.length > 0 && <span className="block text-ink-2">relationships {p.relationshipIds.join(', ')}</span>}
                    {p.factIds.length > 0 && <span className="block text-ink-2">client facts {p.factIds.join(', ')}</span>}
                  </td>
                  <td className={cx('px-2 py-1.5 font-mono text-tag', p.protocol === 'unknown' && 'text-ink-2')}>
                    {p.protocol.replaceAll('|', ', ')}
                    {!!p.protocolSources?.length && (
                      <span className="mt-0.5 flex flex-wrap items-center gap-1 text-ink-2">
                        named in {p.protocolSources.map((id) => (isFact.has(id) ? <span key={id}>fact {id}</span> : <Req key={id} id={id} requirement={requirement} />))}
                      </span>
                    )}
                  </td>
                  <td className={cx('px-2 py-1.5 font-mono text-tag', p.crossesBoundary && 'text-wait')}>{p.crossesBoundary ? 'leaves environment' : 'inside'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollX>
      )}
    </Sheet>
  );
}
