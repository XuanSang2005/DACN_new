import { describe, expect, it } from 'vitest';
import type { RestructureOutput } from '../../api/types';
import { gapOutcomes, type Pass } from './outcome';

/** A pass by what it did with each issue it was given: `declined: reason`, `asked: question`, `changed`, or nothing. */
function pass(did: Record<string, string>): RestructureOutput {
  const ids = Object.keys(did);
  const kind = (id: string) => (did[id]!.startsWith('declined') ? 'decline' : did[id]!.startsWith('asked') ? 'ask_ba' : 'add_responsibility');
  const said = (id: string) => did[id]!.split(': ')[1] ?? 'r';
  return {
    issues: ids.map((id) => ({ id, source: 'concern', text: 't' })),
    changes: ids.filter((id) => did[id] !== '').map((id, i) => ({ id: `CHG${i + 1}`, kind: kind(id), subjectIds: [id], reason: kind(id) === 'ask_ba' ? 'Not stated.' : said(id), issueIds: [id] })),
    questions: ids.filter((id) => kind(id) === 'ask_ba').map((id) => ({ issueId: id, issueText: 't', question: said(id) })),
  } as unknown as RestructureOutput;
}
/** The passes in order, each named by its number as the pipeline's are. */
const named = (outputs: (RestructureOutput | null)[]): Pass[] => outputs.map((output, i) => output && { name: `pass ${i + 1}`, output });
const texts = (outputs: (RestructureOutput | null)[], left: string[], ...ids: string[]) => ids.map((id) => gapOutcomes(named(outputs), left)(id).text);

describe('gapOutcomes', () => {
  const first = pass({ CN1: 'declined: Not needed.', S3: 'asked: Who decides?', CN2: 'changed', S4: '' });

  it('on the revision a pass worked on: what that pass did with each gap', () => {
    expect(texts([first], [], 'CN1', 'S3', 'CN2', 'S4')).toEqual(['Declined in pass 1: Not needed.', 'Asked the Solution Architect in pass 1: Who decides?', 'Answered by a change in pass 1', 'Still open']);
    expect(['CN1', 'S3', 'CN2', 'S4'].map((id) => gapOutcomes(named([first]), [])(id).state)).toEqual(['declined', 'asked', 'changed', 'open']);
  });

  it('on a later revision, which lists the gaps of the earlier ones too: a decision holds, a change or silence does not', () => {
    const second = pass({ CN2: 'changed', S4: 'declined: Rare.' });
    expect(texts([first, second], [], 'CN1', 'S3', 'CN2', 'S4')).toEqual([
      'Declined in pass 1: Not needed.', 'Asked the Solution Architect in pass 1: Who decides?', 'Answered by a change in pass 2', 'Declined in pass 2: Rare.',
    ]);
  });

  it('on the last revision, where no pass ran: open is what the loop left open, also when an earlier pass had declined it', () => {
    expect(texts([first, null], ['CN2', 'S3'], 'CN1', 'S3', 'CN2')).toEqual(['Declined in pass 1: Not needed.', 'Still open', 'Still open']);
    // Nothing is known yet of a gap the first analysis found: the loop is still running.
    expect(texts([null], [], 'CN1')).toEqual(['Still open']);
    expect(texts([first, null], [], 'CN2', 'S4', 'CN9')).toEqual(['Still open', 'Still open', 'Still open']);
  });

  it('a gap raised again after a decision: the later pass has the last word', () => {
    const again = pass({ CN1: 'asked: Is it needed?' });
    expect(texts([first, again, null], [], 'CN1')).toEqual(['Asked the Solution Architect in pass 2: Is it needed?']);
    expect(texts([first, pass({ CN1: '' }), null], ['CN1'], 'CN1')).toEqual(['Still open']);
  });

  it('names the revision when a person made the change, by hand or with a comment', () => {
    const byPerson: Pass = { name: 'revision 2', output: pass({ CN2: 'changed', S4: 'declined: Rare.' }) };
    const on = (passes: Pass[], id: string) => gapOutcomes(passes, [])(id).text;
    expect([on([...named([first]), byPerson], 'CN2'), on([...named([first]), byPerson, null], 'S4'), on([...named([first]), byPerson, null], 'CN1')])
      .toEqual(['Answered by a change in revision 2', 'Declined in revision 2: Rare.', 'Declined in pass 1: Not needed.']);
  });

  it('gives the reason when the question was not stored', () => {
    expect(texts([{ ...first, questions: undefined }], [], 'S3')).toEqual(['Asked the Solution Architect in pass 1: Not stated.']);
  });
});
