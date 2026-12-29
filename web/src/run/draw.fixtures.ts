import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RunDetail } from '../api/types';
import { RunProvider } from './context';

// Draws a part of a run's screen once, without a browser, for the tests of what only a screen puts together: nothing is
// loaded and nothing is clicked.

const nothing = async () => undefined;

export const onRun = (run: RunDetail, children: ReactNode) => renderToStaticMarkup(createElement(RunProvider, {
  caseName: 'clinic', run: run.run, detail: run, reload: nothing, go: () => undefined, redirect: () => undefined, onTrouble: () => undefined, children,
}));

/** The words of a drawing, as they are read. */
export const textOf = (html: string) =>
  html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
