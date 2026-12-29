import { useEffect, useState } from 'react';
import type { ModelRecords } from '../../api/types';
import { operationsOf } from './apply';

// Which form of the editor is open, one at a time, and where the focus goes when what had it is gone from the page. Both go
// by name: the id of the record a form changes, or `+…` for one it adds. The button that opens a form carries its name in
// data-focus, so a keyboard user is back at the button once the form is closed.

/** The forms that add a record, one per component: what was typed for one is not offered for another. */
export const ADD = {
  component: '+component',
  responsibility: (componentId: string) => `+responsibility ${componentId}`,
  operation: (componentId: string) => `+operation ${componentId}`,
  dependency: (componentId: string) => `+dependency ${componentId}`,
} as const;
/** The places the focus can go to that open no form: the component on screen, the list of changes, the button that saves them. */
export const PLACE = { panel: 'panel', draft: 'draft', save: 'save' } as const;

/** The components on whose panel a form stands; none when the record it is about is gone, or it adds a component. */
export function panelsOf({ components, relationships }: ModelRecords, name: string): string[] {
  const link = relationships.find((r) => r.id === name);
  const has = (c: ModelRecords['components'][number]) => (name.startsWith('+') ? name.endsWith(` ${c.id}`)
    : c.id === name || c.id === link?.from || c.id === link?.to || operationsOf(c).includes(name) || c.responsibilities.some((r) => r.id === name));
  return components.filter(has).map((c) => c.id);
}

/** What carries the name and is drawn: the button that adds a component is there twice, for a phone and for a wide window. */
const target = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(`[data-focus="${CSS.escape(name)}"]`)].find((el) => el.offsetParent !== null);

/** Sends the focus to a place, or to the component on screen when that is gone: a record that moved to another component. */
export function useFocusOn(): (name: string) => void {
  /** A new object for every request, so that the same place can be asked for twice. */
  const [focus, setFocus] = useState<{ name: string } | null>(null);
  useEffect(() => {
    if (focus) (target(focus.name) ?? target(PLACE.panel))?.focus();
  }, [focus]);
  return (name) => setFocus({ name });
}

/** Where what is typed into the forms is kept: in the draft, so neither another component, another screen nor a reload loses it. */
export interface Typed {
  typed: (name: string) => object | undefined;
  /** `undefined`: nothing of it is left to keep. */
  type: (name: string, values: object | undefined) => void;
}

/** The fields of a form: as they were typed, else as the record is. */
export function useFormValues<T extends object>({ typed, type }: Typed, name: string, start: T): [values: T, change: (some: Partial<T>) => void] {
  const values = (typed(name) as T | undefined) ?? start;
  return [values, (some) => {
    const next = { ...values, ...some };
    type(name, JSON.stringify(next) === JSON.stringify(start) ? undefined : next);
  }];
}
