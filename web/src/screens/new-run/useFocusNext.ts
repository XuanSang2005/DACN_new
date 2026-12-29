import { useCallback, useEffect, useRef } from 'react';

/** Goes to a field that is on the screen already. */
export const goTo = (id: string) => document.getElementById(id)?.focus();

/**
 * Goes to a field once the change that brings it has been drawn: call it with the id of the field, then make the change. So the
 * focus follows a row that was added, and stays near one that was taken out.
 */
export function useFocusNext(): (id: string) => void {
  const next = useRef<string | null>(null);
  useEffect(() => {
    if (next.current === null) return;
    goTo(next.current);
    next.current = null;
  });
  return useCallback((id: string) => {
    next.current = id;
  }, []);
}
