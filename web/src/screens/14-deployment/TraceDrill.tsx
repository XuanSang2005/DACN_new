import type { DeploymentStatus } from '../../api/types';
import { useRun } from '../../run/context';
import { BasisMark, Req, Sheet } from '../../ui';

/**
 * Traceability drill-down: a node or artifact → its artifacts → the components they manifest → the requirements and
 * acceptance criteria mapped to those components, each link with its explicit / inferred / unknown label. Facts the
 * node or artifact reflects are listed with their source requirement.
 */
export function TraceDrill({ status, names, selected }: { status: DeploymentStatus; names: Map<string, string>; selected: string }) {
  const { requirement } = useRun();
  const model = status.model!;
  const node = model.nodes.find((n) => n.id === selected);
  const artifacts = node
    ? model.deployments.filter((d) => d.nodeId === node.id).map((d) => ({ d, a: model.artifacts.find((a) => a.id === d.artifactId)! })).filter((x) => x.a)
    : model.artifacts.filter((a) => a.id === selected).map((a) => ({ a, d: model.deployments.find((d) => d.artifactId === a.id) }));
  const facts = new Map(status.facts.map((f) => [f.id, f]));
  const factIds = [...new Set([...(node?.factIds ?? []), ...artifacts.flatMap(({ a }) => a.factIds)])];

  return (
    <Sheet strip={['Traceability', node ? `node ${node.id}` : `artifact ${selected}`]}>
      <div className="grid gap-2.5 px-3.5 py-3 text-meta">
        {node && <p className="m-0"><b>{node.id} {node.name}</b> <span className="font-mono text-tag text-muted">node.{node.kind}</span><br /><span className="text-ink-2">{node.reason}</span></p>}
        {artifacts.length === 0 && <p className="m-0 text-ink-2">Nothing is deployed here.</p>}
        {artifacts.map(({ a, d }) => (
          <div key={a.id} className="grid gap-1 border-l-2 border-line pl-2.5">
            <span className="inline-flex items-center gap-1.5 font-semibold">{d && <BasisMark basis={d.basis} />}{a.id} {a.name}
              <span className="font-mono text-tag font-normal text-muted">{a.kind}{a.quantumId ? ` · ${a.quantumId}` : ''}{d ? ` · on ${d.nodeId}` : ' · not deployed'}</span>
            </span>
            {d && <span className="text-ink-2">{d.reason}</span>}
            {a.dataIds.length > 0 && <span className="text-ink-2">Data: {a.dataIds.map((id) => names.get(id) ?? id).join(', ')}</span>}
            {a.manifests.map((c) => (
              <div key={c} className="grid gap-0.5 pl-2.5">
                <span><span className="font-mono">{c}</span> {names.get(c) ?? ''} <span className="font-mono text-tag text-muted">packaged in {a.id}</span></span>
                {(status.trace[c] ?? []).length === 0 && <span className="pl-2.5 text-wait">No requirement is mapped to this component.</span>}
                {(status.trace[c] ?? []).map((t, i) => (
                  <span key={i} className="flex items-start gap-1.5 pl-2.5">
                    <BasisMark basis={t.label} /><Req id={t.requirementId} index={t.criterionIndex} requirement={requirement} />
                    <span className="text-ink-2">{t.text}</span><span className="font-mono text-tag text-muted">{t.status.replace(/_/g, ' ')}</span>
                  </span>
                ))}
              </div>
            ))}
          </div>
        ))}
        {factIds.length > 0 && (
          <div className="grid gap-1 border-t border-line-2 pt-2">
            <span className="font-mono text-tag text-muted">FACTS REFLECTED</span>
            {factIds.map((id) => {
              const f = facts.get(id);
              return f ? (
                <span key={id} className="flex items-start gap-1.5"><BasisMark basis={f.basis} /><span className="font-mono">{id}</span>
                  {f.requirementId ? <Req id={f.requirementId} requirement={requirement} /> : <span className="text-bad">no source</span>}<span className="text-ink-2">{f.statement}</span></span>
              ) : null;
            })}
          </div>
        )}
      </div>
    </Sheet>
  );
}
