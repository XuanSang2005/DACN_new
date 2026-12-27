import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { StoreUnavailable } from '../store/pg-pool.js';
import { openRunStore } from '../store/pg-run-store.js';
import { openUserStore } from '../store/pg-user-store.js';
import { createApp, isLocalAppUrl } from './app.js';
import { githubFromEnv } from './github.js';
import { createJobRunner } from './jobs.js';
import { closeDeadRuns } from './run-process.js';

// pnpm ui   : builds web/ into dist/web, then serves it and the API on http://127.0.0.1:8787
// pnpm api  : the same server without the build (with `pnpm web` for the Vite dev server, which proxies /api here)

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PORT = Number(process.env.UI_PORT ?? process.env.PORT ?? 8787);
// HOST=0.0.0.0 in a container (Railway); locally the server stays on the loopback address.
const HOST = process.env.HOST?.trim() || '127.0.0.1';

process.chdir(ROOT);
// Runs and accounts are kept in PostgreSQL (DATABASE_URL in .env; `pnpm db init` creates the database).
const open = <T,>(store: Promise<T>): Promise<T> => store.catch((error: unknown) => {
  if (!(error instanceof StoreUnavailable)) throw error;
  console.error(error.message);
  process.exit(1);
});
const store = await open(openRunStore());
const users = await open(openUserStore());
const closed = await closeDeadRuns(store);
if (closed.length > 0) console.log(`Closed as stopped, their process is gone: ${closed.join(', ')}`);
// .env has been read by openRunStore. GitHub sign-in only when GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are set.
const github = githubFromEnv();
const appUrl = process.env.APP_URL?.trim() || undefined;
if (process.env.LOCAL_DEMO_AUTH === '1') {
  console.warn(isLocalAppUrl(appUrl)
    ? 'LOCAL_DEMO_AUTH=1: /api/auth/demo signs anyone in without a password. Local demo only.'
    : `LOCAL_DEMO_AUTH=1 ignored: APP_URL (${appUrl}) is not a local address.`);
}
const app = createApp(ROOT, createJobRunner(ROOT, store), store, users, {
  github,
  appUrl,
  localDemoAuth: process.env.LOCAL_DEMO_AUTH === '1',
});
if (existsSync('dist/web/index.html')) {
  app.use('/*', serveStatic({ root: 'dist/web' }));
  app.get('/*', serveStatic({ root: 'dist/web', path: 'index.html' }));
}

// The API starts LLM runs with the key in .env (or the container's environment).
serve({ fetch: app.fetch, port: PORT, hostname: HOST }, (info) => {
  console.log(`DACN UI: http://${HOST}:${info.port} (sign-in: email and password${github ? ', GitHub' : ''})`);
});
