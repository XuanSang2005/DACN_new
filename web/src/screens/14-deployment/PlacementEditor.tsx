import { useState } from 'react';
import { type DeploymentModel, NODE_KINDS, type NodeKind } from '../../api/types';
import { label } from '../../pipeline/format';
import { Button, cx, INPUT, Sheet, shortName, Spinner, TAG } from '../../ui';
import { firstToPlace, nodeOf, placementAction } from './placement';
import type { DeploymentApi } from './useDeployment';

const NEW = '__new__';
/** Selects, inputs and buttons of the editor share one height (Button md). */
const FIELD = cx(INPUT, 'h-[38px] py-0');

/**
 * The reviewer's placement: keep an artifact on its node (which confirms an assumed placement), move it to another node or a
 * new one, or set a node's kind. Append-only edits.
 */
export function PlacementEditor({ model, edits, deployment }: { model: DeploymentModel; edits: number; deployment: DeploymentApi }) {
  const [artifactId, setArtifactId] = useState(() => firstToPlace(model));
  const [target, setTarget] = useState(() => nodeOf(model, artifactId) ?? model.nodes[0]?.id ?? NEW);
  const [newName, setNewName] = useState('');
  const [newKind, setNewKind] = useState<NodeKind>('unknown');
  const [nodeId, setNodeId] = useState(model.nodes[0]?.id ?? '');
  const [kind, setKind] = useState<NodeKind>(model.nodes[0]?.kind ?? 'unknown');
  const [comment, setComment] = useState('');
  const busy = deployment.busy !== null || deployment.running;
  const current = nodeOf(model, artifactId);
  const action = placementAction(model, artifactId, target);
  const note = comment.trim() ? { comment: comment.trim() } : {};

  const pick = (id: string) => {
    setArtifactId(id);
    setTarget(nodeOf(model, id) ?? target);
  };
  const place = async () => {
    const ok = await deployment.place(target === NEW ? { artifactId, newNode: { name: newName.trim(), kind: newKind }, ...note } : { artifactId, nodeId: target, ...note });
    if (ok) { setNewName(''); setComment(''); }
  };
  const setNodeKind = async () => {
    if (await deployment.place({ nodeId, kind, ...note })) setComment('');
  };

  return (
    <Sheet strip={['Placement editor', `${edits} edit(s)`]}>
      <div className="grid gap-2.5 px-3.5 py-3">
        <label className="grid gap-0.5"><span className={TAG}>ARTIFACT</span>
          <select aria-label="Artifact to place" title={nameOf(model.artifacts, artifactId)} className={FIELD} value={artifactId} onChange={(e) => pick(e.target.value)}>
            {model.artifacts.map((a) => <option key={a.id} value={a.id} title={a.name}>{a.id} {shortName(a.name)}</option>)}
          </select>
        </label>
        <label className="grid gap-0.5"><span className={TAG}>ON NODE{current ? ` (now on ${current})` : ''}</span>
          <select aria-label="Target node" title={nameOf(model.nodes, target)} className={FIELD} value={target} onChange={(e) => setTarget(e.target.value)}>
            {model.nodes.map((n) => <option key={n.id} value={n.id} title={n.name}>{n.id} {shortName(n.name, 40)}</option>)}
            <option value={NEW}>+ a new node…</option>
          </select>
        </label>
        {target === NEW && (
          <div className="grid grid-cols-[minmax(0,1fr)_150px] gap-2">
            <input aria-label="New node name" className={FIELD} placeholder="Name of the new node" maxLength={120} value={newName} onChange={(e) => setNewName(e.target.value)} />
            <select aria-label="New node kind" className={FIELD} value={newKind} onChange={(e) => setNewKind(e.target.value as NodeKind)}>
              {NODE_KINDS.map((k) => <option key={k} value={k}>{label(k)}</option>)}
            </select>
          </div>
        )}
        <Button variant="outline" disabled={busy || !artifactId || action === null || (target === NEW && !newName.trim())} onClick={() => void place()}>
          {deployment.busy === 'placement' ? <Spinner /> : null}{action === 'keep' ? 'Keep here' : 'Move artifact'}
        </Button>
        <div className="grid grid-cols-[minmax(0,1fr)_150px_auto] items-end gap-2 border-t border-line-2 pt-2.5">
          <label className="grid gap-0.5"><span className={TAG}>SET NODE KIND</span>
            <select aria-label="Node to change" title={nameOf(model.nodes, nodeId)} className={FIELD} value={nodeId}
              onChange={(e) => { setNodeId(e.target.value); setKind(model.nodes.find((n) => n.id === e.target.value)?.kind ?? 'unknown'); }}>
              {model.nodes.map((n) => <option key={n.id} value={n.id} title={n.name}>{n.id} {shortName(n.name, 20)}</option>)}
            </select>
          </label>
          <select aria-label="Node kind" className={FIELD} value={kind} onChange={(e) => setKind(e.target.value as NodeKind)}>
            {NODE_KINDS.map((k) => <option key={k} value={k}>{label(k)}</option>)}
          </select>
          <Button disabled={busy || !nodeId || model.nodes.find((n) => n.id === nodeId)?.kind === kind} onClick={() => void setNodeKind()}>Set</Button>
        </div>
        <input aria-label="Placement comment" className={FIELD} placeholder="Why (optional, kept with the edit)" maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
        {deployment.error?.action === 'placement' && <p role="alert" className="m-0 text-meta text-bad">{deployment.error.message}</p>}
      </div>
    </Sheet>
  );
}

/** The full name of the picked record, for the select's title (its option shows a short one). */
const nameOf = (records: { id: string; name: string }[], id: string) => records.find((r) => r.id === id)?.name;
