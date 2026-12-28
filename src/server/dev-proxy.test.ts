import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createServer } from 'vite';
import { expect, it } from 'vitest';
import { csrfGuard } from './guard.js';

// `pnpm web`: the page comes from the Vite dev server, which passes /api on to the API server with the proxy of
// web/vite.config.ts. A change is refused when it does not come from the server's own host (guard.ts), so the proxy has to
// leave the Host of the browser's request alone.

it('a change sent from the page of the dev server passes the cross-site check, and one from another site does not', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dev-proxy-'));
  const app = new Hono();
  app.use('/api/*', csrfGuard());
  app.post('/api/ping', (c) => c.json({ ok: true }));
  const api = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((resolve) => (api.listening ? resolve(null) : api.once('listening', resolve)));

  const before = process.env.API_PORT;
  process.env.API_PORT = String((api.address() as AddressInfo).port);
  const { default: config } = await import('../../web/vite.config.js');
  const dev = await createServer({ configFile: false, root, cacheDir: join(root, '.vite'), logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { port: 0, host: '127.0.0.1', proxy: config.server!.proxy! } });
  try {
    await dev.listen();
    const at = `http://127.0.0.1:${(dev.httpServer!.address() as AddressInfo).port}`;
    const post = (origin: string) => fetch(`${at}/api/ping`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: '{}' });
    expect((await post(at)).status).toBe(200);
    expect((await post('http://evil.example')).status).toBe(403);
  } finally {
    await dev.close();
    api.close();
    if (before === undefined) delete process.env.API_PORT;
    else process.env.API_PORT = before;
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);
