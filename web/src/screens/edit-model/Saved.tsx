import type { Finding } from '../../api/types';
import { Button, FindingList, Sheet } from '../../ui';

/** After a revision was saved with remarks (a label that was changed, a component left empty): they are read before the way leads on to its review. */
export const Saved = ({ revision, findings, onGo }: { revision: number; findings: Finding[]; onGo: () => void }) => (
  <Sheet strip={['Noted while your changes were applied', String(findings.length)]}>
    <FindingList findings={findings} />
    <div className="border-t border-line-2 px-3.5 py-3"><Button autoFocus variant="accent" onClick={onGo}>See revision {revision} →</Button></div>
  </Sheet>
);
