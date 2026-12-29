import { useEffect, useRef, useState } from 'react';
import { api, ApiError, problemOf } from '../../api/client';
import type { EditsResult } from '../../api/types';
import { useRun } from '../../run/context';
import { toRequest } from './draft';
import { refusals, type Refusal } from './lines';
import { PLACE } from './useOpenForm';
import type { ModelEditor } from './useModelEditor';

export interface Save {
  save: () => Promise<void>;
  busy: boolean;
  /** Why nothing was saved. */
  error: string | null;
  /** What the server had against single changes, as long as the draft still has them as they were sent. */
  refused: Refusal[];
}

/**
 * Sends the draft: it becomes a revision as a whole, or nothing is saved and the changes that do not fit are named. `here`: the
 * editor is still on screen when the answer comes, which takes some seconds.
 */
export function useSave(editor: ModelEditor, onSaved: (result: EditsResult, here: boolean) => void): Save {
  const { caseName, run, reload } = useRun();
  const [state, setState] = useState<{ busy: boolean; error: string | null; refused: Refusal[] }>({ busy: false, error: null, refused: [] });
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const save = async () => {
    const sent = editor.steps;
    setState({ busy: true, error: null, refused: [] });
    try {
      const result = await api.revise(caseName, run, toRequest({ ...editor.draft, edits: sent }));
      if (result.revision !== undefined) return onSaved(result, here.current);
      const { at, rest } = refusals(result.findings, sent);
      setState({ busy: false, refused: at, error: [...new Set([result.error ?? 'The changes do not fit the model.', ...rest])].join(' ') });
      if (at.length > 0) editor.focusOn(PLACE.draft);
    } catch (cause) {
      setState({ busy: false, refused: [], error: problemOf(cause) });
      // The run is running or has another revision by now: show how it stands.
      if (cause instanceof ApiError && cause.status === 409) await reload();
    }
  };
  return { ...state, save, refused: state.refused.filter((r) => editor.steps.some((s) => s.n === r.n && s.edit === r.edit)) };
}
